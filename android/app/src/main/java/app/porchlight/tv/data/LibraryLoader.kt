package app.porchlight.tv.data

import android.database.sqlite.SQLiteStatement
import app.porchlight.core.Entry
import app.porchlight.core.Kind
import app.porchlight.core.LibraryIds
import app.porchlight.core.M3u
import app.porchlight.core.Titles
import app.porchlight.core.Tmdb
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.job
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File
import java.text.NumberFormat

sealed interface LoadState {
    data object Idle : LoadState
    data class Loading(val message: String) : LoadState
    data class Failed(val message: String) : LoadState
    data class Done(val summary: Summary) : LoadState
}

/**
 * Downloads the playlist (and, for Apollo-style /api/list/ links, the separate movie and TV show
 * lists) and stores it. Same order as the desktop app: extra lists first, so their movie and series
 * labels win when the main list repeats a link. Lists are read a line at a time and written in
 * batches, so a library of 300,000 entries never sits in memory.
 */
class LibraryLoader(private val store: Db, private val http: Http, private val repo: Repo, private val cacheDir: File) {
    private val _state = MutableStateFlow<LoadState>(LoadState.Idle)
    val state: StateFlow<LoadState> = _state
    private val lock = Mutex()
    private val nf = NumberFormat.getIntegerInstance()

    suspend fun refresh(config: Config): Summary = lock.withLock {
        try {
            // One thread throughout: SQLite transactions belong to the thread that began them.
            withContext(Dispatchers.IO) { load(config, coroutineContext.job) }.also { _state.value = LoadState.Done(it) }
        } catch (e: CancellationException) {
            _state.value = LoadState.Idle
            throw e
        } catch (e: Exception) {
            val message = (e as? LoadError)?.message ?: "Could not load the playlist: ${reason(e)}"
            _state.value = LoadState.Failed(message)
            throw LoadError(message)
        }
    }

    class LoadError(message: String) : Exception(message)

    private fun status(text: String) { _state.value = LoadState.Loading(text) }

    private class ShowAcc(val name: String, val logo: String, val group: String, val ord: Int) {
        var count = 0
        var bestLogo = logo
    }

    private var userAgent = DEFAULT_UA

    private fun load(config: Config, job: Job): Summary {
        userAgent = ua(config)
        fun checkActive() { if (!job.isActive) throw CancellationException("Stopped") }
        val notes = ArrayList<String>()
        status("Downloading your playlist…")
        val mainFile = File(cacheDir, "main.m3u")
        try {
            download(config.url, mainFile, ua(config))
        } catch (e: Exception) {
            throw LoadError("Could not load the playlist: ${reason(e)}")
        }
        var mainCount = 0
        val check = M3u.Parser { mainCount++ }
        mainFile.forEachLine { check.line(it) }
        if (mainCount == 0) { mainFile.delete(); throw LoadError("That link did not return any channels. Check it and try again.") }

        val db = store.db
        db.execSQL("DROP TABLE IF EXISTS items_new")
        db.execSQL("DROP TABLE IF EXISTS shows_new")
        Db.createLibraryTables(db, "_new")
        val insert = db.compileStatement(
            "INSERT INTO items_new(id, kind, name, url, logo, grp, show, show_id, season, episode, ord, y_name, y_group, sort_key, meta_key) " +
                "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        )
        val ids = LibraryIds()
        val shows = LinkedHashMap<String, ShowAcc>()
        var ord = 0
        var pending = 0
        db.beginTransactionNonExclusive()

        fun add(e: Entry): Boolean {
            val id = ids.idFor(e) ?: return false
            val showId = if (e.kind == Kind.SERIES) LibraryIds.showId(e.show) else ""
            bind(insert, e, id, showId, ord)
            insert.executeInsert()
            if (e.kind == Kind.SERIES) {
                val acc = shows.getOrPut(showId) { ShowAcc(e.show, e.logo, e.group, ord) }
                acc.count++
                if (acc.bestLogo.isEmpty() && e.logo.isNotEmpty()) acc.bestLogo = e.logo
            }
            ord++
            if (++pending >= 2000) {
                db.setTransactionSuccessful(); db.endTransaction(); db.beginTransactionNonExclusive()
                pending = 0
            }
            return true
        }

        try {
            val base = Titles.apiListBase(config.url)
            if (base != null) {
                try {
                    var n = 0
                    stream("$base/m3u8/movies", Kind.MOVIE, job) { if (add(it) && ++n % 2000 == 0) status("Loading movies… ${nf.format(n)}") }
                    notes += "Movies list: ${nf.format(n)}"
                } catch (e: Exception) {
                    notes += "Movies list not available: ${reason(e)}"
                }
                var episodes = 0
                for (page in 1..100) {
                    checkActive()
                    var fresh = 0
                    try {
                        stream("$base/m3u8/tvshows/$page", Kind.SERIES, job) {
                            if (add(it)) {
                                fresh++
                                if (++episodes % 2000 == 0) status("Loading TV shows… page $page, ${nf.format(episodes)} episodes")
                            }
                        }
                    } catch (e: Exception) {
                        if (page == 1) notes += "TV show pages not available: ${reason(e)}"
                        break
                    }
                    if (fresh == 0) break
                }
                if (episodes == 0) {
                    runCatching { stream("$base/m3u8/tvshows", Kind.SERIES, job) { if (add(it)) episodes++ } }
                }
                notes += "TV episodes: ${nf.format(episodes)}"
            }
            for ((n, url) in config.extra.withIndex()) {
                try {
                    status("Loading extra playlist ${n + 1}…")
                    stream(url, null, job) { add(it) }
                } catch (e: Exception) {
                    notes += "Extra playlist ${n + 1} failed: ${reason(e)}"
                }
            }
            status("Saving your channels…")
            val parser = M3u.Parser { add(it) }
            mainFile.forEachLine { parser.line(it) }

            status("Saving your library…")
            val showInsert = db.compileStatement(
                "INSERT INTO shows_new(id, name, logo, grp, count, ord, y_name, y_group, sort_key, meta_key) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            )
            for ((id, s) in shows) {
                showInsert.clearBindings()
                showInsert.bindString(1, id)
                showInsert.bindString(2, s.name)
                showInsert.bindString(3, s.bestLogo)
                showInsert.bindString(4, s.group)
                showInsert.bindLong(5, s.count.toLong())
                showInsert.bindLong(6, s.ord.toLong())
                showInsert.bindLong(7, Titles.yearOf(s.name).toLong())
                showInsert.bindLong(8, Titles.yearOf(s.group).toLong())
                showInsert.bindString(9, Titles.sortKey(s.name))
                showInsert.bindString(10, Tmdb.key("tv", s.name))
                showInsert.executeInsert()
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
            mainFile.delete()
        }

        // Swap the new tables in. Readers keep seeing the old library until this commits.
        val tag = System.currentTimeMillis().toString(36)
        Db.indexLibraryTables(db, "_new", tag)
        store.tx {
            execSQL("DROP TABLE IF EXISTS items")
            execSQL("DROP TABLE IF EXISTS shows")
            execSQL("ALTER TABLE items_new RENAME TO items")
            execSQL("ALTER TABLE shows_new RENAME TO shows")
        }
        store.put("loadedAt", System.currentTimeMillis().toString())
        store.put("notes", notes.joinToString("\n"))
        repo.bump()
        return repo.summaryNow()
    }

    private fun bind(st: SQLiteStatement, e: Entry, id: String, showId: String, ord: Int) {
        st.clearBindings()
        st.bindString(1, id)
        st.bindLong(2, e.kind.code.toLong())
        st.bindString(3, e.name)
        st.bindString(4, e.url)
        st.bindString(5, e.logo)
        st.bindString(6, e.group)
        st.bindString(7, e.show)
        st.bindString(8, showId)
        st.bindLong(9, e.season.toLong())
        st.bindLong(10, e.episode.toLong())
        st.bindLong(11, ord.toLong())
        st.bindLong(12, Titles.yearOf(e.name).toLong())
        st.bindLong(13, Titles.yearOf(e.group).toLong())
        st.bindString(14, Titles.sortKey(e.name))
        st.bindString(15, if (e.kind == Kind.MOVIE) Tmdb.key("movie", Titles.movieSearchName(e.name, e.group)) else "")
    }

    private fun ua(config: Config) = config.userAgent.ifBlank { DEFAULT_UA }

    private fun download(url: String, to: File, userAgent: String) {
        http.provider.newCall(Request.Builder().url(url).header("User-Agent", userAgent).build()).execute().use { r ->
            if (!r.isSuccessful) throw LoadError("Could not load the playlist: the server answered ${r.code}")
            val body = r.body ?: throw LoadError("Could not load the playlist: the server sent nothing")
            to.outputStream().use { out -> body.byteStream().copyTo(out) }
        }
    }

    private fun stream(url: String, kind: Kind?, job: Job, onEntry: (Entry) -> Unit) {
        http.provider.newCall(Request.Builder().url(url).header("User-Agent", userAgent).build()).execute().use { r ->
            if (!r.isSuccessful) throw LoadError("the server answered ${r.code}")
            val source = r.body?.source() ?: return
            val parser = M3u.Parser(kind, onEntry)
            var n = 0
            while (true) {
                val line = source.readUtf8Line() ?: break
                parser.line(line)
                if (++n % 5000 == 0 && !job.isActive) throw CancellationException("Stopped")
            }
        }
    }
}
