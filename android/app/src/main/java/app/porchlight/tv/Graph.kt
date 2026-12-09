package app.porchlight.tv

import android.app.Application
import app.porchlight.core.M3u
import app.porchlight.core.Sync
import app.porchlight.tv.data.Config
import app.porchlight.tv.data.ConfigStore
import app.porchlight.tv.data.Db
import app.porchlight.tv.data.Http
import app.porchlight.tv.data.LibraryLoader
import app.porchlight.tv.data.Meta
import app.porchlight.tv.data.Profile
import app.porchlight.tv.data.Repo
import app.porchlight.tv.data.SyncEngine
import app.porchlight.tv.data.Updater
import app.porchlight.tv.setup.PhoneSetup
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.request.crossfade
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import java.io.File

class PorchlightApp : Application(), SingletonImageLoader.Factory {
    lateinit var graph: Graph
        private set

    override fun onCreate() {
        super.onCreate()
        graph = Graph(this)
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader =
        ImageLoader.Builder(context).crossfade(true).build()
}

/** What the phone form or the Settings screen sends. Null or blank keeps the current value. */
data class SettingsInput(
    val url: String? = null,
    val extra: List<String>? = null,
    val userAgent: String? = null,
    val tmdbKey: String? = null,
)

/** The profiles on this TV and the one in use. */
data class People(val list: List<Profile>, val current: String) {
    val name: String get() = list.firstOrNull { it.id == current }?.name ?: ""
}

/** The app's long-lived parts, made once at start-up. */
class Graph(private val app: Application) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val configs = ConfigStore(app)
    val http = Http(configs)
    private val db = Db(app)
    val repo = Repo(db)
    val loader = LibraryLoader(db, http, repo, app.cacheDir)
    val meta = Meta(db, http, repo, scope)
    val updater = Updater(app, http)
    val sync = SyncEngine(app.filesDir, db, repo, http)

    private val _people = MutableStateFlow<People?>(null)
    /** Null until read at start-up. */
    val people: StateFlow<People?> = _people
    private val _chosen = MutableStateFlow(false)
    /** True once someone answered "Who's watching?", which is only asked when there are 2+ profiles. */
    val chosen: StateFlow<Boolean> = _chosen
    private var foreground = false

    /** A short message for the TV after the phone form was sent, or a setting failed. */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice
    fun clearNotice() { _notice.value = null }

    /** Debug builds only: the end-to-end test sends settings with a known code. */
    var fixedSetupCode: String? = null

    init {
        repo.onUserChange = { scope.launch { syncSoon() } }   // called on a background thread
        scope.launch { refreshPeople() }
        scope.launch {
            // Sync a few seconds after start, then every 5 minutes while Porchlight is on screen.
            delay(3_000)
            while (true) {
                if (foreground) sync.syncNow()
                delay(5 * 60_000L)
            }
        }
        val config = configs.config.value
        if (config != null && config.tmdbKey.isNotEmpty()) {
            meta.setKey(config.tmdbKey)
            meta.lookUpAll()
        }
        scope.launch {
            // A library more than a day old is refreshed in the background; the old one stays on screen.
            val c = configs.config.value ?: return@launch
            val loadedAt = repo.summary().loadedAt
            if (System.currentTimeMillis() - loadedAt > 24 * 3_600_000L) {
                runCatching { loader.refresh(c) }.onSuccess { meta.lookUpAll() }
            }
        }
        if (!BuildConfig.DEBUG) scope.launch {
            delay(15_000)
            updater.check()
        }
    }

    private var working = false
    private var syncQueued = false

    /** Shares changes with the other devices in a few seconds (several changes go together). */
    fun syncSoon(ms: Long = 4_000) {
        if (syncQueued) return
        syncQueued = true
        scope.launch {
            delay(ms)
            syncQueued = false
            sync.syncNow()
        }
    }

    private var sportsTriedAt = 0L

    /**
     * Sports was opened: replays are added every day, so fetch them again when the last fetch is
     * more than an hour old (no more than one try every 5 minutes, so a failing list isn't asked
     * for again and again). Only Apollo-style /api/list/ links have a sports list.
     */
    fun refreshSportsIfStale() {
        val c = configs.config.value ?: return
        val now = System.currentTimeMillis()
        if (now - sportsTriedAt < 5 * 60_000L) return
        scope.launch {
            if (now - repo.sportsAt() < 3_600_000L) return@launch
            sportsTriedAt = now
            runCatching { loader.refreshSports(c) }
        }
    }

    fun onScreen(on: Boolean) {
        foreground = on
        // Back from the TV's home screen (or standby): catch up with what was watched elsewhere.
        if (on && System.currentTimeMillis() - sync.status.value.at > 60_000) syncSoon(1_000)
    }

    // ---------- profiles ----------
    private suspend fun refreshPeople() {
        val (list, current) = repo.profiles()
        _people.value = People(list, current)
        sync.refresh()
    }

    private fun cleanName(name: String) = name.replace(Regex("""\s+"""), " ").trim().take(30)

    suspend fun switchProfile(id: String) {
        sync.exclusive { repo.switchProfile(id) }
        _chosen.value = true
        refreshPeople()
        syncSoon(500)
    }

    /** Returns an error line, or null. */
    suspend fun addProfile(name: String): String? {
        val n = cleanName(name).ifEmpty { return "Type a name first." }
        if (repo.profiles().first.size >= MAX_PROFILES) return "This TV already has $MAX_PROFILES profiles."
        repo.addProfile(n)
        refreshPeople()
        return null
    }

    suspend fun renameProfile(id: String, name: String) {
        val n = cleanName(name).ifEmpty { return }
        repo.renameProfile(id, n)
        refreshPeople()
    }

    suspend fun removeProfile(id: String) {
        repo.removeProfile(id)
        sync.setLink(id, null)
        refreshPeople()
    }

    // ---------- sync ----------
    /**
     * A sync code made on the PC. Same rules as the desktop app: the code of the person this profile
     * already syncs as updates it; a person another profile syncs as switches to that profile; a
     * profile that already syncs as someone else gets a new profile for the code's person. Returns a
     * line for the screen.
     */
    suspend fun linkCode(text: String): String {
        val c = try { Sync.readCode(text) } catch (e: Exception) { return e.message ?: "That sync code is not right." }
        val (list, current) = repo.profiles()
        val currentLink = sync.linkFor(current)
        val other = sync.profileOf(c.person)?.takeIf { id -> list.any { it.id == id } }
        val name = cleanName(c.name)
        val target = when {
            currentLink?.person == c.person -> current
            other != null -> other
            currentLink != null -> {
                if (list.size >= MAX_PROFILES) return "This TV already has $MAX_PROFILES profiles. Remove one in Settings first."
                repo.addProfile(name.ifEmpty { "Profile" })
            }
            else -> {
                if (list.firstOrNull { it.id == current }?.name == "Me" && name.isNotEmpty()) repo.renameProfile(current, name)
                current
            }
        }
        sync.setLink(target, c)
        if (target != current) switchProfile(target) else refreshPeople()
        _chosen.value = true
        val s = sync.syncNow()
        val who = name.ifEmpty { "this profile" }
        return if (s.error.isNotEmpty()) "Sync is set up for $who, but the first sync failed: ${s.error}"
        else "Syncing as $who. Continue watching and favourites now match your other devices."
    }

    suspend fun unlink() {
        sync.setLink(repo.profiles().second, null)
        sync.refresh()
    }

    /**
     * Applies new settings. A new link, extra playlists or user agent reload the library first and
     * are only saved once it loads; a TMDB key is checked with TMDB before it is saved.
     * Returns a line for the screen.
     */
    suspend fun apply(input: SettingsInput): String {
        val old = configs.config.value
        val url = input.url?.trim()?.takeIf { it.isNotEmpty() } ?: old?.url ?: return "Paste your M3U link."
        val extra = input.extra?.map { it.trim() }?.filter { it.isNotEmpty() } ?: old?.extra ?: emptyList()
        for (u in listOf(url) + extra) if (!M3u.isWebLink(u)) return "Links must start with http:// or https://"
        val next = Config(url, extra, input.userAgent?.trim() ?: old?.userAgent ?: "", old?.tmdbKey ?: "")
        val reload = old == null || next.url != old.url || next.extra != old.extra || next.userAgent != old.userAgent
        val lines = ArrayList<String>()
        if (reload) {
            try {
                val s = loader.refresh(next)
                configs.save(next)
                lines += if (s.sports > 0) "Loaded ${s.live} channels, ${s.movies} movies, ${s.shows} shows and ${s.sports} sports replays."
                else "Loaded ${s.live} channels, ${s.movies} movies and ${s.shows} shows."
            } catch (e: Exception) {
                return e.message ?: "Could not load the playlist."
            }
        }
        val key = input.tmdbKey?.trim().orEmpty()
        if (key.isNotEmpty()) {
            if (!meta.test(key)) {
                lines += "TMDB did not accept that key. Copy the \"API Key\" or the \"API Read Access Token\" from your TMDB settings."
            } else {
                configs.save(configs.config.value!!.copy(tmdbKey = key))
                meta.setKey(key)
                lines += "TMDB key saved. Posters and details will fill in over the next few minutes."
            }
        }
        if (reload || key.isNotEmpty()) meta.lookUpAll()
        return lines.joinToString(" ").ifEmpty { "Nothing changed." }
    }

    /** The phone form: answers the phone at once and does the work on the TV. */
    fun fromPhone(f: PhoneSetup.Fields): String {
        if (f.url.isEmpty() && configs.config.value == null) return "Paste your M3U link, then send it again."
        if (working) return "The TV is still busy with the last change. Try again in a minute."
        val settings = listOf(f.url, f.extra, f.userAgent, f.tmdbKey).any { it.isNotEmpty() }
        working = true
        scope.launch {
            _notice.value = "Got it. Working on it…"
            _notice.value = try {
                val lines = ArrayList<String>()
                if (settings || f.syncCode.isEmpty()) lines += apply(SettingsInput(
                    url = f.url.ifEmpty { null },
                    extra = f.extra.split(Regex("""\s+""")).filter { it.isNotEmpty() }.ifEmpty { null },
                    userAgent = f.userAgent.ifEmpty { null },
                    tmdbKey = f.tmdbKey.ifEmpty { null },
                ))
                if (f.syncCode.isNotEmpty()) lines += linkCode(f.syncCode)
                lines.joinToString(" ")
            } finally {
                working = false
            }
        }
        return if (settings) "Sent. Look at your TV: Porchlight is loading your library there." else "Sent. Look at your TV: Porchlight is setting up sync there."
    }

    /** Forget my login: settings, library, favourites, progress and TMDB details. */
    suspend fun forget() {
        configs.save(null)
        meta.forget()
        sync.exclusive {
            sync.clear()
            repo.clearAll()
        }
        _chosen.value = false
        refreshPeople()
        File(app.cacheDir, "image_cache").deleteRecursively()
    }

    companion object {
        const val MAX_PROFILES = 8
    }
}
