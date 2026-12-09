package app.porchlight.tv.data

import app.porchlight.core.B64
import app.porchlight.core.Sync
import app.porchlight.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Sync with the desktop app through a private GitHub repository, in the same format (see
 * app.porchlight.core.Sync and the desktop's src/sync.js). Each profile can be linked to one person
 * with a code made on the PC. Only the profile in use syncs. Each device writes only its own file,
 * people/<person>/<device>, encrypted with the person's key.
 *
 * The links (token and key) are kept in sync.bin, encrypted with the Android keystore like the
 * playlist settings. What was seen last time sits in the kv table, so unchanged files are not read
 * again.
 */
class SyncEngine(dir: File, private val store: Db, private val repo: Repo, http: Http) {
    data class Status(val linked: Boolean = false, val name: String = "", val at: Long = 0L, val error: String = "", val busy: Boolean = false)

    class SyncError(message: String) : Exception(message)

    private val file = File(dir, "sync.bin")
    private val client = http.web.newBuilder().callTimeout(20, TimeUnit.SECONDS).build()
    private val mutex = Mutex()
    private val links: MutableMap<String, Sync.Link> = java.util.concurrent.ConcurrentHashMap(load())

    private val _status = MutableStateFlow(Status())
    val status: StateFlow<Status> = _status
    private var lastAt = 0L
    private var lastError = ""

    /** Runs a block while no sync is running, like switching profiles. */
    suspend fun <T> exclusive(block: suspend () -> T): T = mutex.withLock { block() }

    fun linkFor(profile: String): Sync.Link? = links[profile]
    fun profileOf(person: String): String? = links.entries.firstOrNull { it.value.person == person }?.key

    suspend fun setLink(profile: String, link: Sync.Link?) = withContext(Dispatchers.IO) {
        if (link == null) links.remove(profile) else links[profile] = link
        save()
        lastAt = 0L
        lastError = ""
    }

    /** Forget my login: links and memos go (the kv table is cleared with the rest). */
    fun clear() {
        links.clear()
        file.delete()
        lastAt = 0L
        lastError = ""
        _status.value = Status()
    }

    /** Status for the profile in use. Call after a switch. */
    suspend fun refresh() = withContext(Dispatchers.IO) { _status.value = statusNow(false) }

    private fun statusNow(busy: Boolean): Status {
        val link = links[repo.currentProfileNow()] ?: return Status(busy = busy)
        return Status(true, link.name, lastAt, lastError, busy)
    }

    /** One sync of the profile in use. Waits for a running one to end first. */
    suspend fun syncNow(): Status = mutex.withLock {
        withContext(Dispatchers.IO) {
            val link = links[repo.currentProfileNow()] ?: return@withContext statusNow(false).also { _status.value = it }
            _status.value = statusNow(true)
            try {
                val unreadable = once(link)
                lastAt = System.currentTimeMillis()
                lastError = if (unreadable > 0) "Some sync files could not be read. They were made with an old code, and were skipped." else ""
            } catch (e: SyncError) {
                lastError = e.message ?: "Sync failed."
            } catch (e: Exception) {
                lastError = "Sync failed: ${reason(e)}"
            }
            statusNow(false).also { _status.value = it }
        }
    }

    // Same steps as syncOnce in the desktop's src/sync.js.
    private fun once(link: Sync.Link): Int {
        val device = deviceId()
        val memo = loadMemo(link.person)
        val before = repo.exportNow()
        val state = before.copy()
        var changed = false
        var unreadable = 0
        val listing = list(link, if (memo.mine.isNotEmpty()) memo.etag else "")
        if (listing != null) {
            memo.etag = listing.second
            for ((name, sha) in listing.first) {
                if (name == device) { memo.mine = sha; continue }
                if (memo.seen[name] == sha) continue
                val bytes = read(link, sha)
                try {
                    if (Sync.merge(state, Sync.fromFile(Sync.decrypt(link.key, bytes)))) changed = true
                    memo.seen[name] = sha
                } catch (_: Exception) {
                    unreadable++ // written with another key (an old code?): skipped
                }
            }
        }
        Sync.prune(state)
        val fp = Sync.fingerprint(state)
        if (changed || fp != Sync.fingerprint(before)) repo.applyNow(state, before)
        if (fp != memo.fp || memo.mine.isEmpty()) {
            memo.mine = write(link, device, Sync.encrypt(link.key, Sync.toFile(state, device)), memo.mine)
            memo.fp = fp
            memo.etag = "" // our own write changed the listing
        }
        saveMemo(link.person, memo)
        return unreadable
    }

    // ---------- GitHub ----------
    private class Reply(val code: Int, val body: String, val etag: String) {
        fun obj(): JSONObject? = runCatching { JSONObject(body) }.getOrNull()
    }

    private fun call(token: String, method: String, path: String, body: JSONObject? = null, etag: String = ""): Reply {
        val req = Request.Builder().url(BuildConfig.GITHUB_API + path)
            .header("Accept", "application/vnd.github+json")
            .header("Authorization", "Bearer $token")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .apply { if (etag.isNotEmpty()) header("If-None-Match", etag) }
            .method(method, body?.toString()?.toRequestBody("application/json".toMediaType()))
            .build()
        return try {
            client.newCall(req).execute().use { r -> Reply(r.code, r.body?.string().orEmpty(), r.header("ETag").orEmpty()) }
        } catch (e: Exception) {
            throw SyncError("Could not reach GitHub. Check the TV's internet connection.")
        }
    }

    private fun explain(code: Int, write: Boolean = false): String = when (code) {
        401 -> "GitHub turned the code's token down. It may have expired: ask for a new code from the PC that set up sync."
        403, 429 -> if (write) "The sync token can read but not write. On the PC, give the token \"Contents: Read and write\" and make a new code."
        else "GitHub refused for now (too many requests, or the token lacks access). Porchlight will try again later."
        404 -> "The sync repository was not found, or the code's token cannot reach it."
        else -> "GitHub answered $code."
    }

    /** The person's files as (name, sha), with the listing's etag. Null when unchanged since last time. */
    private fun list(link: Sync.Link, etag: String): Pair<List<Pair<String, String>>, String>? {
        val r = call(link.token, "GET", "/repos/${link.repo}/contents/people/${link.person}", etag = etag)
        if (r.code == 304) return null
        if (r.code == 404) {
            // No files yet is fine, as long as the repository itself is there.
            val repoReply = call(link.token, "GET", "/repos/${link.repo}")
            if (repoReply.code != 200) throw SyncError(explain(repoReply.code))
            return emptyList<Pair<String, String>>() to ""
        }
        val arr = runCatching { JSONArray(r.body) }.getOrNull()
        if (r.code != 200 || arr == null) throw SyncError(explain(r.code))
        val files = (0 until arr.length()).map { arr.getJSONObject(it) }
            .filter { it.optString("type") == "file" }
            .map { it.optString("name") to it.optString("sha") }
        return files to r.etag
    }

    private fun read(link: Sync.Link, sha: String): ByteArray {
        val r = call(link.token, "GET", "/repos/${link.repo}/git/blobs/$sha")
        val content = r.obj()?.optString("content")
        if (r.code != 200 || content == null) throw SyncError(explain(r.code))
        return B64.decode(content)
    }

    /** Writes our file. sha: the file's current version, if it exists. Returns the new sha. */
    private fun write(link: Sync.Link, device: String, bytes: ByteArray, sha: String): String {
        val path = "/repos/${link.repo}/contents/people/${link.person}/$device"
        fun put(s: String) = call(link.token, "PUT", path, JSONObject().put("message", "Porchlight sync").put("content", B64.encode(bytes))
            .apply { if (s.isNotEmpty()) put("sha", s) })
        var r = put(sha)
        if (r.code == 409 || r.code == 422) {
            // Our idea of the file's version was out of date: look it up and try once more.
            val now = call(link.token, "GET", path)
            r = put(if (now.code == 200) now.obj()?.optString("sha").orEmpty() else "")
        }
        if (r.code != 200 && r.code != 201) throw SyncError(explain(r.code, write = true))
        return r.obj()?.optJSONObject("content")?.optString("sha").orEmpty()
    }

    // ---------- storage ----------
    private class Memo(var etag: String = "", var mine: String = "", var fp: String = "", val seen: MutableMap<String, String> = HashMap())

    private fun deviceId(): String = store.get("syncDevice") ?: Sync.randomId().also { store.put("syncDevice", it) }

    private fun loadMemo(person: String): Memo = runCatching {
        val o = JSONObject(store.get("sync:$person") ?: return Memo())
        val seen = HashMap<String, String>()
        o.optJSONObject("seen")?.let { s -> s.keys().forEach { k -> seen[k] = s.optString(k) } }
        Memo(o.optString("etag"), o.optString("mine"), o.optString("fp"), seen)
    }.getOrDefault(Memo())

    private fun saveMemo(person: String, m: Memo) {
        val seen = JSONObject()
        m.seen.forEach { (k, v) -> seen.put(k, v) }
        store.put("sync:$person", JSONObject().put("etag", m.etag).put("mine", m.mine).put("fp", m.fp).put("seen", seen).toString())
    }

    private fun load(): MutableMap<String, Sync.Link> = runCatching {
        val out = HashMap<String, Sync.Link>()
        if (!file.exists()) return out
        val o = JSONObject(ConfigStore.decrypt(file.readText())).getJSONObject("links")
        o.keys().forEach { k ->
            val l = o.getJSONObject(k)
            out[k] = Sync.Link(l.getString("repo"), l.getString("token"), l.getString("person"), l.getString("key"), l.optString("name"))
        }
        out
    }.getOrDefault(HashMap())

    private fun save() {
        if (links.isEmpty()) { file.delete(); return }
        val o = JSONObject()
        links.forEach { (k, l) ->
            o.put(k, JSONObject().put("repo", l.repo).put("token", l.token).put("person", l.person).put("key", l.key).put("name", l.name))
        }
        val tmp = File(file.path + ".tmp")
        tmp.writeText(ConfigStore.encrypt(JSONObject().put("links", o).toString()))
        tmp.renameTo(file)
    }
}
