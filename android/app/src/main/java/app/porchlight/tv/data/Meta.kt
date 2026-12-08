package app.porchlight.tv.data

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import app.porchlight.core.Tmdb
import app.porchlight.tv.BuildConfig
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

/**
 * Posters, backdrops, genres, ratings and plots from TMDB, with the user's own key. Each title is
 * looked up once in the background (titles on screen first) and kept in the database. A port of
 * MetaStore in the desktop app's src/meta.js.
 */
class Meta(private val store: Db, private val http: Http, private val repo: Repo, private val scope: CoroutineScope) {
    enum class State { OFF, READY, BAD_KEY }
    data class Status(val state: State, val pending: Int)

    private val _status = MutableStateFlow(Status(State.OFF, 0))
    val status: StateFlow<Status> = _status

    private data class Want(val kind: String, val name: String, val key: String)

    private val lock = Any()
    private var key = ""
    private val front = ArrayDeque<Want>()
    private val back = ArrayDeque<Want>()
    private val queued = HashSet<String>()
    private val inFlight = HashSet<String>()
    private var known: HashMap<String, Long>? = null     // key -> 0 when found, else when TMDB had nothing
    private var running = 0
    private var listsJob: Job? = null
    private var listsTried = 0L
    private val spacing = Mutex()
    private var last = 0L
    private var bumpJob: Job? = null

    fun setKey(k: String) {
        synchronized(lock) {
            key = k.trim()
            if (key.isEmpty()) { front.clear(); back.clear(); queued.clear() }
        }
        publish(if (key.isEmpty()) State.OFF else State.READY)
        pump()
    }

    private fun publish(state: State = _status.value.state) {
        _status.value = Status(state, synchronized(lock) { queued.size })
    }

    private fun knownMap(): HashMap<String, Long> = known ?: HashMap<String, Long>().also { m ->
        store.db.rawQuery("SELECT key, tmdb, at FROM meta", null).use { c ->
            while (c.moveToNext()) m[c.getString(0)] = if (c.getLong(1) > 0) 0L else c.getLong(2)
        }
        known = m
    }

    private fun isKnown(k: String): Boolean {
        val at = knownMap()[k] ?: return false
        return at == 0L || System.currentTimeMillis() - at < MISS_RETRY
    }

    /** Titles to look up: (kind "movie" or "tv", name). Titles on screen go to the front. */
    fun want(list: List<Pair<String, String>>, onScreen: Boolean) {
        if (list.isEmpty()) return
        scope.launch(Dispatchers.IO) {
            synchronized(lock) {
                if (key.isEmpty()) return@launch
                val batch = ArrayList<Want>()
                val keys = HashSet<String>()
                for ((kind, name) in list) {
                    val k = Tmdb.key(kind, name)
                    if (isKnown(k) || !keys.add(k)) continue
                    if (!onScreen && k in queued) continue
                    queued += k
                    batch += Want(kind, name, k)
                }
                if (onScreen) {
                    val rest = front.filter { it.key !in keys }
                    front.clear(); front.addAll(batch); front.addAll(rest)
                } else back.addAll(batch)
            }
            publish()
            pump()
        }
    }

    /** Every movie and show still missing details: newest movies first, taking turns with shows. */
    fun lookUpAll() {
        if (synchronized(lock) { key.isEmpty() }) return
        scope.launch(Dispatchers.IO) {
            val db = store.db
            val movies = db.rawQuery(
                "SELECT i.name, i.grp FROM items i WHERE i.kind = 1 ORDER BY COALESCE(NULLIF(i.y_name,0), NULLIF(i.y_group,0), 0) DESC, i.ord", null
            ).mapRows { "movie" to app.porchlight.core.Titles.movieSearchName(it.str(0), it.str(1)) }
            val shows = db.rawQuery("SELECT name FROM shows ORDER BY ord", null).mapRows { "tv" to it.str(0) }
            val list = ArrayList<Pair<String, String>>(movies.size + shows.size)
            for (n in 0 until maxOf(movies.size, shows.size)) {
                if (n < movies.size) list += movies[n]
                if (n < shows.size) list += shows[n]
            }
            want(list, onScreen = false)
        }
    }

    private fun next(): Want? = synchronized(lock) {
        while (front.isNotEmpty()) { val w = front.removeFirst(); if (w.key in queued && w.key !in inFlight) return w }
        while (back.isNotEmpty()) { val w = back.removeFirst(); if (w.key in queued && w.key !in inFlight) return w }
        null
    }

    private fun pump() {
        if (_status.value.state != State.READY) return
        val now = System.currentTimeMillis()
        if (listsJob == null && now - listsTried > 10 * 60_000L) {
            listsTried = now
            listsJob = scope.launch(Dispatchers.IO) {
                runCatching { refreshLists() }
                listsJob = null
            }
        }
        while (true) {
            val w = synchronized(lock) {
                if (running >= CONCURRENCY) return
                next()?.also { running++; inFlight += it.key }
            } ?: return
            scope.launch(Dispatchers.IO) {
                try {
                    val r = lookup(w)
                    save(w.key, r)
                    synchronized(lock) { queued -= w.key }
                    bumpSoon()
                } catch (e: Retry) {
                    synchronized(lock) { back.addLast(w) }
                    last = maxOf(last, System.currentTimeMillis() + e.pauseMs)
                } catch (e: BadKey) {
                    synchronized(lock) { front.clear(); back.clear(); queued.clear() }
                    publish(State.BAD_KEY)
                } catch (e: Exception) {
                    synchronized(lock) { queued -= w.key }
                } finally {
                    synchronized(lock) { running--; inFlight -= w.key }
                    publish()
                    pump()
                }
            }
        }
    }

    private class Retry(val pauseMs: Long) : Exception()
    private class BadKey : Exception()

    private suspend fun request(pathAndQuery: String, k: String = synchronized(lock) { key }): Pair<Int, String> {
        spacing.withLock {
            val wait = last + SPACING - System.currentTimeMillis()
            if (wait > 0) delay(wait)
            last = maxOf(System.currentTimeMillis(), last + SPACING)
        }
        // The long "read access token" goes in a header; the short v3 key goes in the link.
        val v4 = k.length > 40
        val url = BuildConfig.TMDB_API + pathAndQuery +
            if (v4) "" else (if ('?' in pathAndQuery) "&" else "?") + "api_key=" + URLEncoder.encode(k, "UTF-8")
        return try {
            http.web.getText(url, if (v4) mapOf("Authorization" to "Bearer $k", "Accept" to "application/json") else mapOf("Accept" to "application/json"))
        } catch (e: Exception) {
            throw Retry(30_000)
        }
    }

    private suspend fun api(pathAndQuery: String): JSONObject {
        val (code, body) = request(pathAndQuery)
        if (code == 401) throw BadKey()
        if (code == 429 || code >= 500) throw Retry(2_000)
        if (code != 200) throw IllegalStateException("TMDB answered $code")
        return JSONObject(body)
    }

    /** Checks a key before it is saved. */
    suspend fun test(k: String): Boolean = runCatching { request("/genre/movie/list", k.trim()).first == 200 }.getOrDefault(false)

    private suspend fun refreshLists() {
        val at = store.get("listsAt")?.toLongOrNull() ?: 0L
        if (System.currentTimeMillis() - at < LISTS_MAX_AGE) return
        val gm = api("/genre/movie/list")
        val gt = api("/genre/tv/list")
        val tm = api("/trending/movie/week")
        val tt = api("/trending/tv/week")
        store.tx {
            delete("genres", null, null)
            delete("trending", null, null)
            for ((kind, o) in listOf("movie" to gm, "tv" to gt)) {
                val arr = o.optJSONArray("genres") ?: JSONArray()
                for (i in 0 until arr.length()) {
                    val g = arr.getJSONObject(i)
                    insert("genres", null, ContentValues().apply { put("kind", kind); put("id", g.getInt("id")); put("name", g.getString("name")) })
                }
            }
            for ((kind, o) in listOf("movie" to tm, "tv" to tt)) {
                val arr = o.optJSONArray("results") ?: JSONArray()
                for (i in 0 until arr.length()) {
                    insert("trending", null, ContentValues().apply { put("kind", kind); put("rank", i); put("tmdb", arr.getJSONObject(i).getLong("id")) })
                }
            }
        }
        store.put("listsAt", System.currentTimeMillis().toString())
        repo.genresChanged()
        repo.bump()
    }

    private fun parse(o: JSONObject): Tmdb.Result {
        val titles = listOf("title", "original_title", "name", "original_name").mapNotNull { o.optString(it).takeIf { s -> s.isNotEmpty() } }
        val date = o.optString("release_date").ifEmpty { o.optString("first_air_date") }
        val genres = o.optJSONArray("genre_ids")?.let { a -> List(a.length()) { a.getInt(it) } } ?: emptyList()
        return Tmdb.Result(
            id = o.optLong("id"), titles = titles, year = date.take(4).toIntOrNull() ?: 0,
            poster = o.optString("poster_path").takeIf { it != "null" }.orEmpty(),
            backdrop = o.optString("backdrop_path").takeIf { it != "null" }.orEmpty(),
            genres = genres, rating = Math.round(o.optDouble("vote_average", 0.0) * 10) / 10.0,
            overview = o.optString("overview").take(600),
        )
    }

    private suspend fun lookup(w: Want): Tmdb.Result? {
        val terms = Tmdb.searchTerms(w.name)
        if (terms.query.isEmpty()) return null
        val base = "/search/${w.kind}?include_adult=false&query=" + URLEncoder.encode(terms.query, "UTF-8")
        val yearParam = if (w.kind == "movie") "year" else "first_air_date_year"
        fun results(o: JSONObject) = o.optJSONArray("results")?.let { a -> List(a.length()) { parse(a.getJSONObject(it)) } } ?: emptyList()
        var best = Tmdb.pick(results(api(if (terms.year > 0) "$base&$yearParam=${terms.year}" else base)), terms)
        if (best == null && terms.year > 0) best = Tmdb.pick(results(api(base)), terms)
        return best
    }

    private fun save(k: String, r: Tmdb.Result?) {
        val now = System.currentTimeMillis()
        store.db.insertWithOnConflict("meta", null, ContentValues().apply {
            put("key", k)
            put("tmdb", r?.id ?: 0L)
            put("poster", r?.poster.orEmpty())
            put("backdrop", r?.backdrop.orEmpty())
            put("genres", r?.genres?.joinToString(",", prefix = ",", postfix = ",").orEmpty())
            put("rating", r?.rating ?: 0.0)
            put("year", r?.year ?: 0)
            put("overview", r?.overview.orEmpty())
            put("at", now)
        }, SQLiteDatabase.CONFLICT_REPLACE)
        synchronized(lock) { knownMap()[k] = if (r != null) 0L else now }
    }

    /** Screens reload at most every two seconds while details stream in. */
    private fun bumpSoon() {
        if (bumpJob?.isActive == true) return
        bumpJob = scope.launch { delay(2_000); repo.bump() }
    }

    fun forget() {
        synchronized(lock) { front.clear(); back.clear(); queued.clear(); known = null; key = "" }
        store.put("listsAt", null)
        publish(State.OFF)
    }

    private companion object {
        const val MISS_RETRY = 30 * 86_400_000L
        const val LISTS_MAX_AGE = 12 * 3_600_000L
        const val CONCURRENCY = 4
        const val SPACING = 40L
    }
}
