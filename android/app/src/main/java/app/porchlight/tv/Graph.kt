package app.porchlight.tv

import android.app.Application
import app.porchlight.core.M3u
import app.porchlight.tv.data.Config
import app.porchlight.tv.data.ConfigStore
import app.porchlight.tv.data.Db
import app.porchlight.tv.data.Http
import app.porchlight.tv.data.LibraryLoader
import app.porchlight.tv.data.Meta
import app.porchlight.tv.data.Repo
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

    /** A short message for the TV after the phone form was sent, or a setting failed. */
    private val _notice = MutableStateFlow<String?>(null)
    val notice: StateFlow<String?> = _notice
    fun clearNotice() { _notice.value = null }

    /** Debug builds only: the end-to-end test sends settings with a known code. */
    var fixedSetupCode: String? = null

    init {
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
                lines += "Loaded ${s.live} channels, ${s.movies} movies and ${s.shows} shows."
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
        working = true
        scope.launch {
            _notice.value = "Got it. Working on it…"
            _notice.value = try {
                apply(SettingsInput(
                    url = f.url.ifEmpty { null },
                    extra = f.extra.split(Regex("""\s+""")).filter { it.isNotEmpty() }.ifEmpty { null },
                    userAgent = f.userAgent.ifEmpty { null },
                    tmdbKey = f.tmdbKey.ifEmpty { null },
                ))
            } finally {
                working = false
            }
        }
        return "Sent. Look at your TV: Porchlight is loading your library there."
    }

    /** Forget my login: settings, library, favourites, progress and TMDB details. */
    suspend fun forget() {
        configs.save(null)
        meta.forget()
        repo.clearAll()
        File(app.cacheDir, "image_cache").deleteRecursively()
    }
}
