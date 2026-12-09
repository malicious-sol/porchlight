package app.porchlight.tv.data

import android.content.ContentValues
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import app.porchlight.core.Kind
import app.porchlight.core.Sports
import app.porchlight.core.Sync
import app.porchlight.core.Titles
import app.porchlight.tv.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withContext

enum class CardKind { LIVE, MOVIE, EPISODE, SHOW, SPORT }

/** Everything a card, a row or a details page shows. Stream links are not in here. */
data class Card(
    val id: String,
    val kind: CardKind,
    val name: String,
    val poster: String = "",
    val backdrop: String = "",
    val year: Int = 0,
    val progress: Float = 0f,
    val showId: String = "",
    val showName: String = "",
    val season: Int = 0,
    val episode: Int = 0,
    val count: Int = 0,
    val group: String = "",
    val rating: Double = 0.0,
    val genres: List<String> = emptyList(),
    val overview: String = "",
    /** Name to look up on TMDB when the details are still missing; empty otherwise. */
    val lookup: String = "",
    /** Sports replays: the day the game was played, as days since 1970 (0 if unknown). */
    val day: Long = 0,
) {
    /** Episodes show their show's name; sports replays their name without the date (kept in showName). */
    val title: String get() = if (kind == CardKind.EPISODE || kind == CardKind.SPORT) showName.ifEmpty { name } else Titles.cleanName(name)
    val code: String get() = "S$season E$episode"
    val subtitle: String
        get() = when (kind) {
            CardKind.EPISODE -> code
            CardKind.SHOW -> if (year > 0) "$year" else "$count episode${if (count == 1) "" else "s"}"
            CardKind.MOVIE -> if (year > 0) "$year" else ""
            CardKind.LIVE -> group
            CardKind.SPORT -> listOfNotNull(
                group.ifEmpty { null },
                day.takeIf { it > 0 }?.let { if (Sports.upcoming(it)) "Coming ${Sports.dayLabel(it)}" else Sports.dayLabel(it) },
            ).joinToString(" · ")
        }
    val facts: String
        get() = listOfNotNull(
            year.takeIf { it > 0 }?.toString(),
            genres.takeIf { it.isNotEmpty() }?.take(3)?.joinToString(" / "),
            rating.takeIf { it > 0 }?.let { "★ $it" },
            if (kind == CardKind.SHOW) "$count episode${if (count == 1) "" else "s"}" else null,
        ).joinToString("  ·  ")
}

data class Page(val total: Int, val cards: List<Card>)
data class Filter(val group: String = "", val genre: Int = 0, val favourites: Boolean = false, val query: String = "")
/** live: on the Sports screen, a Live TV category (its channels are shown instead of replays). */
data class Category(val label: String, val count: Int, val filter: Filter, val heading: String = "", val live: Boolean = false)
data class ShowDetails(val show: Card, val episodes: List<Card>, val fav: Boolean)
data class PlayInfo(val id: String, val kind: Kind, val title: String, val subtitle: String, val url: String, val positionMs: Long, val nextId: String?)
data class Home(val hero: List<Card>, val rows: List<Pair<String, List<Card>>>, val continueWatching: List<Card>)
data class Summary(val live: Int, val movies: Int, val shows: Int, val loadedAt: Long, val notes: List<String>, val sports: Int = 0)
data class Profile(val id: String, val name: String)

enum class Sort(val label: String) { ADDED("Recently added"), YEAR("Newest first"), AZ("A to Z") }

/** All reads and writes of the library, favourites and progress. Every call runs off the main thread. */
class Repo(private val store: Db) {
    private val db: SQLiteDatabase get() = store.db
    private val _version = MutableStateFlow(0L)
    /** Bumped when the library, favourites, progress or TMDB details change, so screens reload. */
    val version: StateFlow<Long> = _version
    fun bump() { _version.value = _version.value + 1 }

    /** Called after a favourite or a Continue watching removal, so sync can share it soon. */
    var onUserChange: () -> Unit = {}

    private var genreNames: Map<String, Map<Int, String>>? = null
    fun genresChanged() { genreNames = null }
    private fun genreNames(kind: String): Map<Int, String> {
        val all = genreNames ?: run {
            val m = HashMap<String, HashMap<Int, String>>()
            db.rawQuery("SELECT kind, id, name FROM genres", null).use { c ->
                while (c.moveToNext()) m.getOrPut(c.getString(0)) { HashMap() }[c.getInt(1)] = c.getString(2)
            }
            m.also { genreNames = it }
        }
        return all[kind].orEmpty()
    }

    // ---------- cards ----------
    private val movieCols = "i.id, i.name, i.logo, i.grp, i.y_name, i.y_group, m.tmdb, m.poster, m.backdrop, m.year, m.genres, m.rating, m.overview, p.pos, p.dur"
    private val showCols = "s.id, s.name, s.logo, s.grp, s.y_name, s.y_group, m.tmdb, m.poster, m.backdrop, m.year, m.genres, m.rating, m.overview, s.count"
    private val movieFrom = "items i LEFT JOIN meta m ON m.key = i.meta_key LEFT JOIN progress p ON p.id = i.id"
    private val showFrom = "shows s LEFT JOIN meta m ON m.key = s.meta_key"
    private val movieYear = "COALESCE(NULLIF(i.y_name,0), NULLIF(i.y_group,0), NULLIF(m.year,0), 0)"
    private val showYear = "COALESCE(NULLIF(s.y_name,0), NULLIF(m.year,0), NULLIF(s.y_group,0), 0)"

    private fun genres(kind: String, text: String): List<String> {
        if (text.isEmpty()) return emptyList()
        val names = genreNames(kind)
        return text.split(',').mapNotNull { it.toIntOrNull()?.let(names::get) }.distinct()
    }

    private fun movieCard(c: Cursor): Card {
        val name = c.str(1)
        val group = c.str(3)
        val hasMeta = !c.isNull(6)
        val dur = c.long(14)
        return Card(
            id = c.str(0), kind = CardKind.MOVIE, name = name,
            poster = c.str(2).ifEmpty { image("w342", c.str(7)) },
            backdrop = image("w780", c.str(8)),
            year = c.int(4).takeIf { it > 0 } ?: c.int(5).takeIf { it > 0 } ?: c.int(9),
            group = group, rating = c.dbl(11), genres = genres("movie", c.str(10)), overview = c.str(12),
            progress = if (dur > 0) (c.long(13).toFloat() / dur).coerceIn(0f, 1f) else 0f,
            lookup = if (hasMeta) "" else Titles.movieSearchName(name, group),
        )
    }

    private fun showCard(c: Cursor): Card {
        val hasMeta = !c.isNull(6)
        return Card(
            id = c.str(0), kind = CardKind.SHOW, name = c.str(1),
            poster = c.str(2).ifEmpty { image("w342", c.str(7)) },
            backdrop = image("w780", c.str(8)),
            year = c.int(4).takeIf { it > 0 } ?: c.int(9).takeIf { it > 0 } ?: c.int(5),
            group = c.str(3), rating = c.dbl(11), genres = genres("tv", c.str(10)), overview = c.str(12),
            count = c.int(13), lookup = if (hasMeta) "" else c.str(1),
        )
    }

    private val episodeCols = "i.id, i.name, i.show, i.show_id, i.season, i.episode, s.logo, m.poster, m.backdrop, p.pos, p.dur, i.grp"
    private val episodeFrom = "items i LEFT JOIN shows s ON s.id = i.show_id LEFT JOIN meta m ON m.key = s.meta_key LEFT JOIN progress p ON p.id = i.id"
    private fun episodeCard(c: Cursor): Card {
        val dur = c.long(10)
        return Card(
            id = c.str(0), kind = CardKind.EPISODE, name = c.str(1), showName = c.str(2), showId = c.str(3),
            season = c.int(4), episode = c.int(5), poster = c.str(6).ifEmpty { image("w342", c.str(7)) },
            backdrop = image("w780", c.str(8)), group = c.str(11),
            progress = if (dur > 0) (c.long(9).toFloat() / dur).coerceIn(0f, 1f) else 0f,
        )
    }

    private fun liveCard(c: Cursor) = Card(id = c.str(0), kind = CardKind.LIVE, name = c.str(1), poster = c.str(2), group = c.str(3))

    // Sports replays keep their title in show, their league in grp and the day played in y_name (see LibraryLoader.bind).
    private val sportCols = "i.id, i.name, i.show, i.logo, i.grp, i.y_name, p.pos, p.dur"
    private val sportFrom = "items i LEFT JOIN progress p ON p.id = i.id"
    private fun sportCard(c: Cursor): Card {
        val dur = c.long(7)
        return Card(
            id = c.str(0), kind = CardKind.SPORT, name = c.str(1), showName = c.str(2), poster = c.str(3), group = c.str(4), day = c.long(5),
            progress = if (dur > 0) (c.long(6).toFloat() / dur).coerceIn(0f, 1f) else 0f,
        )
    }

    /**
     * Latest games first, then those with no date in the provider's order, then games still to
     * come, soonest first (as on the computer).
     */
    private fun sportsByDay(): String {
        val soon = System.currentTimeMillis().floorDiv(86_400_000L) + 1
        val rank = "(CASE WHEN i.y_name = 0 THEN 1 WHEN i.y_name > $soon THEN 2 ELSE 0 END)"
        return "$rank, (CASE WHEN i.y_name = 0 THEN 0 WHEN i.y_name > $soon THEN i.y_name ELSE -i.y_name END), i.ord"
    }

    // ---------- lists ----------
    private fun where(kind: Kind?, f: Filter, alias: String, args: MutableList<String>): String {
        val w = ArrayList<String>()
        if (kind != null) { w += "$alias.kind = ?"; args += kind.code.toString() }
        if (f.group.isNotEmpty()) { w += "$alias.grp = ?"; args += f.group }
        if (f.genre != 0) { w += "m.genres LIKE ?"; args += "%,${f.genre},%" }
        if (f.favourites) w += "$alias.id IN (SELECT id FROM favourites)"
        for (word in f.query.lowercase().split(Regex("""\s+""")).filter { it.isNotEmpty() }) {
            w += "$alias.name LIKE ? ESCAPE '\\'"
            args += "%" + word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        }
        return if (w.isEmpty()) "" else "WHERE " + w.joinToString(" AND ")
    }

    suspend fun list(kind: CardKind, filter: Filter, sort: Sort, offset: Int, limit: Int): Page = io {
        val args = ArrayList<String>()
        when (kind) {
            CardKind.SHOW -> {
                val w = where(null, filter, "s", args)
                val order = when (sort) { Sort.ADDED -> "s.ord"; Sort.YEAR -> "$showYear DESC, s.ord"; Sort.AZ -> "s.sort_key, s.ord" }
                val total = count("SELECT COUNT(*) FROM $showFrom $w", args)
                Page(total, db.rawQuery("SELECT $showCols FROM $showFrom $w ORDER BY $order LIMIT $limit OFFSET $offset", args.toTypedArray()).mapRows(::showCard))
            }
            CardKind.SPORT -> {
                val w = where(Kind.SPORT, filter, "i", args)
                val order = when (sort) { Sort.ADDED -> "i.ord"; Sort.YEAR -> sportsByDay(); Sort.AZ -> "i.sort_key, i.ord" }
                val total = count("SELECT COUNT(*) FROM items i $w", args)
                Page(total, db.rawQuery("SELECT $sportCols FROM $sportFrom $w ORDER BY $order LIMIT $limit OFFSET $offset", args.toTypedArray()).mapRows(::sportCard))
            }
            CardKind.LIVE -> {
                val w = where(Kind.LIVE, filter, "i", args)
                val total = count("SELECT COUNT(*) FROM items i $w", args)
                Page(total, db.rawQuery("SELECT i.id, i.name, i.logo, i.grp FROM items i $w ORDER BY i.ord LIMIT $limit OFFSET $offset", args.toTypedArray()).mapRows(::liveCard))
            }
            else -> {
                val w = where(Kind.MOVIE, filter, "i", args)
                val order = when (sort) { Sort.ADDED -> "i.ord"; Sort.YEAR -> "$movieYear DESC, i.ord"; Sort.AZ -> "i.sort_key, i.ord" }
                val total = count("SELECT COUNT(*) FROM items i LEFT JOIN meta m ON m.key = i.meta_key $w", args)
                Page(total, db.rawQuery("SELECT $movieCols FROM $movieFrom $w ORDER BY $order LIMIT $limit OFFSET $offset", args.toTypedArray()).mapRows(::movieCard))
            }
        }
    }

    private fun count(sql: String, args: List<String>) = db.rawQuery(sql, args.toTypedArray()).use { if (it.moveToFirst()) it.getInt(0) else 0 }

    /** The category column for Live TV, Movies and Shows: everything, favourites, genres, then the provider's groups. */
    suspend fun categories(kind: CardKind): List<Category> = io {
        val out = ArrayList<Category>()
        out += Category("All", -1, Filter())
        out += Category("Favourites", -1, Filter(favourites = true))
        if (kind != CardKind.LIVE) {
            val tmdbKind = if (kind == CardKind.SHOW) "tv" else "movie"
            val sql = if (kind == CardKind.SHOW) "SELECT m.genres FROM shows s JOIN meta m ON m.key = s.meta_key"
            else "SELECT m.genres FROM items i JOIN meta m ON m.key = i.meta_key WHERE i.kind = 1"
            val counts = HashMap<Int, Int>()
            db.rawQuery(sql, null).use { c ->
                while (c.moveToNext()) for (g in c.str(0).split(',').mapNotNull { it.toIntOrNull() }.toSet()) counts[g] = (counts[g] ?: 0) + 1
            }
            val names = genreNames(tmdbKind)
            val genres = counts.filterKeys { it in names }.map { (id, n) -> Category(names.getValue(id), n, Filter(genre = id)) }.sortedBy { it.label }
            genres.forEachIndexed { i, g -> out += if (i == 0) g.copy(heading = "Genres") else g }
        }
        val groups = if (kind == CardKind.SHOW) {
            db.rawQuery("SELECT grp, COUNT(*) FROM shows GROUP BY grp", null).mapRows { Titles.Group(it.str(0), it.getInt(1)) }
        } else {
            db.rawQuery("SELECT grp, COUNT(*) FROM items WHERE kind = ? GROUP BY grp ORDER BY MIN(ord)", arrayOf((if (kind == CardKind.LIVE) 0 else 1).toString()))
                .mapRows { Titles.Group(it.str(0), it.getInt(1)) }
        }
        val total = groups.sumOf { it.count }
        // Some providers file every show under its own name, which makes no useful category.
        val useful = kind == CardKind.LIVE || !(groups.size > 20 && groups.size > total / 2)
        if (useful) {
            val sorted = if (kind == CardKind.LIVE) groups else Titles.sortGroups(groups)
            val byYear = sorted.isNotEmpty() && sorted.all { Titles.yearOf(it.name) > 0 || it.name == "Other" }
            val heading = if (kind == CardKind.LIVE) "Categories" else if (byYear) "Years" else "Categories"
            sorted.forEachIndexed { i, g -> out += Category(g.name, g.count, Filter(group = g.name), if (i == 0) heading else "") }
        }
        out
    }

    /**
     * The Sports column: everything, favourites, the leagues, then the Live TV categories that are
     * about sport (marked live).
     */
    suspend fun sportsCategories(): List<Category> = io {
        val out = ArrayList<Category>()
        out += Category("All", -1, Filter())
        out += Category("Favourites", -1, Filter(favourites = true))
        val leagues = db.rawQuery("SELECT grp, COUNT(*) FROM items WHERE kind = ? GROUP BY grp", arrayOf(Kind.SPORT.code.toString()))
            .mapRows { Titles.Group(it.str(0), it.getInt(1)) }
        Titles.sortGroups(leagues).forEachIndexed { i, g -> out += Category(g.name, g.count, Filter(group = g.name), if (i == 0) "Leagues" else "") }
        val live = db.rawQuery("SELECT grp, COUNT(*) FROM items WHERE kind = 0 GROUP BY grp ORDER BY MIN(ord)", null)
            .mapRows { Titles.Group(it.str(0), it.getInt(1)) }.filter { Sports.isSportsCategory(it.name) }
        live.forEachIndexed { i, g -> out += Category(g.name, g.count, Filter(group = g.name), if (i == 0) "Live channels" else "", live = true) }
        out
    }

    /** How many sports replays there are, and why they could not be fetched last time (if so). */
    suspend fun sportsStatus(): Pair<Int, String> = io {
        count("SELECT COUNT(*) FROM items WHERE kind = ${Kind.SPORT.code}", emptyList()) to (store.get("sportsNote") ?: "")
    }

    /** When the sports replays were last fetched (0 if never). */
    suspend fun sportsAt(): Long = io { store.get("sportsAt")?.toLongOrNull() ?: 0L }

    suspend fun search(query: String): List<Pair<String, Page>> = io {
        val f = Filter(query = query)
        listOf(
            "Movies" to list(CardKind.MOVIE, f, Sort.YEAR, 0, 30),
            "Shows" to list(CardKind.SHOW, f, Sort.YEAR, 0, 30),
            "Sports" to list(CardKind.SPORT, f, Sort.YEAR, 0, 30),
            "Live TV" to list(CardKind.LIVE, f, Sort.ADDED, 0, 30),
        ).filter { it.second.total > 0 }
    }

    // ---------- home ----------
    private fun trending(kind: String, limit: Int): List<Card> {
        return if (kind == "movie") {
            db.rawQuery(
                "SELECT $movieCols FROM trending t JOIN meta m ON m.tmdb = t.tmdb AND m.key LIKE 'movie:%' JOIN items i ON i.meta_key = m.key " +
                    "LEFT JOIN progress p ON p.id = i.id WHERE t.kind = 'movie' AND i.kind = 1 GROUP BY m.tmdb ORDER BY MIN(t.rank) LIMIT $limit", null
            ).mapRows(::movieCard)
        } else {
            db.rawQuery(
                "SELECT $showCols FROM trending t JOIN meta m ON m.tmdb = t.tmdb AND m.key LIKE 'tv:%' JOIN shows s ON s.meta_key = m.key " +
                    "WHERE t.kind = 'tv' GROUP BY m.tmdb ORDER BY MIN(t.rank) LIMIT $limit", null
            ).mapRows(::showCard)
        }
    }

    private fun movies(where: String, order: String, limit: Int, vararg args: String) =
        db.rawQuery("SELECT $movieCols FROM $movieFrom WHERE i.kind = 1 $where ORDER BY $order LIMIT $limit", arrayOf(*args)).mapRows(::movieCard)
    private fun shows(where: String, order: String, limit: Int, vararg args: String) =
        db.rawQuery("SELECT $showCols FROM $showFrom $where ORDER BY $order LIMIT $limit", arrayOf(*args)).mapRows(::showCard)

    suspend fun home(): Home = io {
        val cw = continueWatching()
        val rows = ArrayList<Pair<String, List<Card>>>()
        rows += "Favourites" to favourites()
        val trendingMovies = trending("movie", 24)
        val trendingShows = trending("tv", 24)
        rows += "Trending movies" to trendingMovies
        rows += "Trending shows" to trendingShows
        rows += "Newest movies" to movies("", "$movieYear DESC, i.ord", 24)
        rows += "Newest shows" to shows("", "$showYear DESC, s.ord", 24)
        // Genre rows, the same as on the computer: the newest titles with a poster, movies and
        // shows taking turns. TMDB numbers genres differently for movies and shows.
        for ((title, movieGenres, showGenres) in homeGenres) {
            fun like(ids: List<Int>) = ids.joinToString(" OR ", "(", ")") { "m.genres LIKE '%,$it,%'" }
            val m = if (movieGenres.isEmpty()) emptyList() else
                movies("AND ${like(movieGenres)} AND (i.logo != '' OR m.poster != '')", "$movieYear DESC, i.ord", 24)
            val s = if (showGenres.isEmpty()) emptyList() else
                shows("WHERE ${like(showGenres)} AND (s.logo != '' OR m.poster != '')", "$showYear DESC, s.ord", 24)
            rows += title to takeTurns(m, s).take(24)
        }

        // The big picture at the top: what you were watching, then this week's trending titles.
        val hero = ArrayList<Card>()
        val seen = HashSet<String>()
        fun add(c: Card?) { if (c != null && c.backdrop.isNotEmpty() && hero.size < 5 && seen.add(c.showId.ifEmpty { c.id })) hero += c }
        for (c in cw.take(2)) add(heroFor(c))
        for (c in takeTurns(trendingMovies, trendingShows)) add(c)
        Home(hero.map(::withLargeImages), rows.filter { it.second.isNotEmpty() }, cw)
    }

    private val homeGenres = listOf(
        Triple("Comedy", listOf(35), listOf(35)),
        Triple("Reality", emptyList(), listOf(10764)),
        Triple("Crime", listOf(80), listOf(80)),
        Triple("Action and adventure", listOf(28, 12), listOf(10759)),
    )

    private fun <T> takeTurns(a: List<T>, b: List<T>): List<T> {
        val out = ArrayList<T>(a.size + b.size)
        for (n in 0 until maxOf(a.size, b.size)) { if (n < a.size) out += a[n]; if (n < b.size) out += b[n] }
        return out
    }

    private fun withLargeImages(c: Card) = c.copy(backdrop = c.backdrop.replace("/w780/", "/w1280/"))

    /** A continue-watching episode is shown on the hero with its show's details, but plays the episode. */
    private fun heroFor(c: Card): Card? {
        if (c.kind != CardKind.EPISODE) return c
        val show = db.rawQuery("SELECT $showCols FROM $showFrom WHERE s.id = ?", arrayOf(c.showId)).mapRows(::showCard).firstOrNull() ?: return null
        return show.copy(id = c.id, kind = CardKind.EPISODE, showId = c.showId, showName = show.name, season = c.season, episode = c.episode, progress = c.progress)
    }

    private fun favourites(): List<Card> {
        val ids = db.rawQuery("SELECT id FROM favourites ORDER BY at DESC LIMIT 40", null).mapRows { it.str(0) }
        return ids.mapNotNull(::cardById)
    }

    private fun cardById(id: String): Card? {
        db.rawQuery("SELECT kind FROM items WHERE id = ?", arrayOf(id)).use { c ->
            if (c.moveToFirst()) {
                return when (c.getInt(0)) {
                    0 -> db.rawQuery("SELECT i.id, i.name, i.logo, i.grp FROM items i WHERE i.id = ?", arrayOf(id)).mapRows(::liveCard).firstOrNull()
                    1 -> db.rawQuery("SELECT $movieCols FROM $movieFrom WHERE i.id = ?", arrayOf(id)).mapRows(::movieCard).firstOrNull()
                    Kind.SPORT.code -> db.rawQuery("SELECT $sportCols FROM $sportFrom WHERE i.id = ?", arrayOf(id)).mapRows(::sportCard).firstOrNull()
                    else -> db.rawQuery("SELECT $episodeCols FROM $episodeFrom WHERE i.id = ?", arrayOf(id)).mapRows(::episodeCard).firstOrNull()
                }
            }
        }
        return db.rawQuery("SELECT $showCols FROM $showFrom WHERE s.id = ?", arrayOf(id)).mapRows(::showCard).firstOrNull()
    }

    private fun nextEpisodeId(id: String): String? {
        val cur = db.rawQuery("SELECT show_id, season, episode, ord FROM items WHERE id = ? AND kind = 2", arrayOf(id)).use {
            if (it.moveToFirst()) listOf(it.str(0), it.int(1).toString(), it.int(2).toString(), it.long(3).toString()) else null
        } ?: return null
        val (show, s, e, o) = cur
        return db.rawQuery(
            "SELECT id FROM items WHERE show_id = ? AND (season > ? OR (season = ? AND (episode > ? OR (episode = ? AND ord > ?)))) " +
                "ORDER BY season, episode, ord LIMIT 1",
            arrayOf(show, s, s, e, e, o)
        ).use { if (it.moveToFirst()) it.str(0) else null }
    }

    private fun continueWatching(): List<Card> {
        val out = ArrayList<Card>()
        val shows = HashSet<String>()
        val recent = db.rawQuery("SELECT p.id, p.done, i.kind, i.show_id FROM progress p JOIN items i ON i.id = p.id ORDER BY p.at DESC LIMIT 300", null)
            .mapRows { listOf(it.str(0), it.int(1).toString(), it.int(2).toString(), it.str(3)) }
        for ((id, done, kind, showId) in recent) {
            if (kind == "2" && !shows.add(showId)) continue
            val target = if (done == "1") (if (kind == "2") nextEpisodeId(id) else null) else id
            target?.let(::cardById)?.let { out += it }
            if (out.size == 24) break
        }
        return out
    }

    // ---------- details ----------
    suspend fun movie(id: String): Pair<Card, Boolean>? = io {
        val card = db.rawQuery("SELECT $movieCols FROM $movieFrom WHERE i.id = ?", arrayOf(id)).mapRows(::movieCard).firstOrNull()
        card?.let { withLargeImages(it).copy(poster = it.poster.replace("/w342/", "/w500/")) to isFavourite(id) }
    }

    suspend fun show(id: String): ShowDetails? = io {
        val show = db.rawQuery("SELECT $showCols FROM $showFrom WHERE s.id = ?", arrayOf(id)).mapRows(::showCard).firstOrNull() ?: return@io null
        val eps = db.rawQuery("SELECT $episodeCols FROM $episodeFrom WHERE i.show_id = ? ORDER BY i.season, i.episode, i.ord", arrayOf(id)).mapRows(::episodeCard)
        ShowDetails(withLargeImages(show).copy(poster = show.poster.replace("/w342/", "/w500/")), eps, isFavourite(id))
    }

    /** The episode a show's Play button starts: the one last watched (or the next one if it was finished), else the first. */
    suspend fun resumeTarget(show: ShowDetails): Card? = io {
        val last = db.rawQuery(
            "SELECT p.id, p.done FROM progress p JOIN items i ON i.id = p.id WHERE i.show_id = ? ORDER BY p.at DESC LIMIT 1", arrayOf(show.show.id)
        ).use { if (it.moveToFirst()) it.str(0) to (it.int(1) == 1) else null }
        val id = when {
            last == null -> null
            last.second -> nextEpisodeId(last.first)
            else -> last.first
        }
        show.episodes.firstOrNull { it.id == id } ?: show.episodes.firstOrNull()
    }

    suspend fun hasProgress(showId: String): Boolean = io {
        db.rawQuery("SELECT 1 FROM progress p JOIN items i ON i.id = p.id WHERE i.show_id = ? LIMIT 1", arrayOf(showId)).use { it.moveToFirst() }
    }

    private fun isFavourite(id: String) = db.rawQuery("SELECT 1 FROM favourites WHERE id = ?", arrayOf(id)).use { it.moveToFirst() }

    suspend fun toggleFavourite(id: String): Boolean = io {
        val on = !isFavourite(id)
        val row = ContentValues().apply { put("id", id); put("at", System.currentTimeMillis()) }
        // A removal is kept (unfav) so other devices learn about it too.
        store.tx {
            if (on) { insertWithOnConflict("favourites", null, row, SQLiteDatabase.CONFLICT_REPLACE); delete("unfav", "id = ?", arrayOf(id)) }
            else { delete("favourites", "id = ?", arrayOf(id)); insertWithOnConflict("unfav", null, row, SQLiteDatabase.CONFLICT_REPLACE) }
        }
        bump()
        onUserChange()
        on
    }

    // ---------- playback ----------
    suspend fun playInfo(id: String): PlayInfo? = io {
        db.rawQuery("SELECT id, kind, name, url, show, season, episode, grp, y_name FROM items WHERE id = ?", arrayOf(id)).use { c ->
            if (!c.moveToFirst()) return@io null
            val kind = Kind.of(c.getInt(1))
            val pos = db.rawQuery("SELECT pos, done FROM progress WHERE id = ?", arrayOf(id)).use { p ->
                if (p.moveToFirst() && p.getInt(1) == 0) p.getLong(0) else 0L
            }
            val title = when (kind) {
                Kind.SERIES -> c.str(4)
                Kind.SPORT -> c.str(4).ifEmpty { c.str(2) }
                else -> Titles.cleanName(c.str(2))
            }
            val subtitle = when (kind) {
                Kind.SERIES -> "S${c.int(5)} E${c.int(6)}  ·  ${c.str(2)}"
                Kind.SPORT -> listOfNotNull(c.str(7).ifEmpty { null }, c.long(8).takeIf { it > 0 }?.let { Sports.dayLabel(it) }).joinToString("  ·  ")
                else -> ""
            }
            PlayInfo(c.str(0), kind, title, subtitle, c.str(3), pos, if (kind == Kind.SERIES) nextEpisodeId(id) else null)
        }
    }

    /** Same rules as the desktop app: finished past 93%, and nothing is kept for the first 10 seconds. */
    suspend fun saveProgress(id: String, positionMs: Long, durationMs: Long) = io {
        if (durationMs <= 0 || positionMs < 0) return@io
        val done = positionMs.toDouble() / durationMs > 0.93
        if (positionMs < 10_000 && !done) return@io
        db.insertWithOnConflict("progress", null, ContentValues().apply {
            put("id", id); put("pos", positionMs); put("dur", durationMs); put("done", if (done) 1 else 0); put("at", System.currentTimeMillis())
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** Removes a title (or all of a show's episodes) from Continue watching. */
    suspend fun dismiss(card: Card) = io {
        val now = System.currentTimeMillis()
        store.tx {
            if (card.kind == CardKind.EPISODE) {
                execSQL("INSERT OR REPLACE INTO gone(id, at) SELECT id, ? FROM progress WHERE id IN (SELECT id FROM items WHERE show_id = ?)", arrayOf<Any>(now, card.showId))
                execSQL("DELETE FROM progress WHERE id IN (SELECT id FROM items WHERE show_id = ?)", arrayOf(card.showId))
            } else {
                execSQL("INSERT OR REPLACE INTO gone(id, at) SELECT id, ? FROM progress WHERE id = ?", arrayOf<Any>(now, card.id))
                delete("progress", "id = ?", arrayOf(card.id))
            }
        }
        bump()
        onUserChange()
    }

    // ---------- profiles ----------
    // The profile in use keeps its favourites and progress in the usual tables; the others wait in
    // the stash. Switching moves one set out and the other in.

    fun profilesNow(): List<Profile> =
        db.rawQuery("SELECT id, name FROM profiles ORDER BY ord", null).mapRows { Profile(it.str(0), it.str(1)) }.ifEmpty { listOf(Profile("main", "Me")) }

    fun currentProfileNow(): String = store.get("profile")?.takeIf { id -> profilesNow().any { it.id == id } } ?: profilesNow().first().id

    suspend fun profiles(): Pair<List<Profile>, String> = io { profilesNow() to currentProfileNow() }

    /** Before the first change, the implicit "Me" profile becomes a real row. */
    private fun keepProfiles() {
        val n = db.rawQuery("SELECT COUNT(*) FROM profiles", null).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        if (n == 0) db.insert("profiles", null, ContentValues().apply { put("id", "main"); put("name", "Me"); put("ord", 0) })
    }

    suspend fun addProfile(name: String): String = io {
        keepProfiles()
        val id = Sync.randomId()
        val ord = db.rawQuery("SELECT COALESCE(MAX(ord), 0) + 1 FROM profiles", null).use { if (it.moveToFirst()) it.getInt(0) else 1 }
        db.insert("profiles", null, ContentValues().apply { put("id", id); put("name", name); put("ord", ord) })
        bump()
        id
    }

    suspend fun renameProfile(id: String, name: String) = io {
        keepProfiles()
        db.update("profiles", ContentValues().apply { put("name", name) }, "id = ?", arrayOf(id))
        bump()
    }

    suspend fun switchProfile(id: String) = io {
        val from = currentProfileNow()
        if (from == id || profilesNow().none { it.id == id }) return@io
        store.tx {
            execSQL("INSERT INTO stash(profile, kind, id, pos, dur, done, at) SELECT ?, 'p', id, pos, dur, done, at FROM progress", arrayOf(from))
            execSQL("INSERT INTO stash(profile, kind, id, at) SELECT ?, 'f', id, at FROM favourites", arrayOf(from))
            execSQL("INSERT INTO stash(profile, kind, id, at) SELECT ?, 'u', id, at FROM unfav", arrayOf(from))
            execSQL("INSERT INTO stash(profile, kind, id, at) SELECT ?, 'g', id, at FROM gone", arrayOf(from))
            for (t in listOf("progress", "favourites", "unfav", "gone")) delete(t, null, null)
            execSQL("INSERT INTO progress(id, pos, dur, done, at) SELECT id, pos, dur, done, at FROM stash WHERE profile = ? AND kind = 'p'", arrayOf(id))
            execSQL("INSERT INTO favourites(id, at) SELECT id, at FROM stash WHERE profile = ? AND kind = 'f'", arrayOf(id))
            execSQL("INSERT INTO unfav(id, at) SELECT id, at FROM stash WHERE profile = ? AND kind = 'u'", arrayOf(id))
            execSQL("INSERT INTO gone(id, at) SELECT id, at FROM stash WHERE profile = ? AND kind = 'g'", arrayOf(id))
            delete("stash", "profile = ?", arrayOf(id))
        }
        store.put("profile", id)
        bump()
    }

    /** Removes a profile that is not in use, with its history. */
    suspend fun removeProfile(id: String) = io {
        if (id == currentProfileNow()) return@io
        keepProfiles()
        store.tx {
            delete("profiles", "id = ?", arrayOf(id))
            delete("stash", "profile = ?", arrayOf(id))
        }
        bump()
    }

    // ---------- sync (see app.porchlight.core.Sync) ----------

    /** The profile in use, as sync sees it: seconds, not milliseconds. */
    fun exportNow(): Sync.State {
        val s = Sync.State()
        db.rawQuery("SELECT id, pos, dur, done, at FROM progress", null).use { c ->
            while (c.moveToNext()) s.progress[c.str(0)] = Sync.Progress(c.long(1) / 1000.0, c.long(2) / 1000.0, c.int(3) == 1, c.long(4))
        }
        db.rawQuery("SELECT id, at FROM gone", null).use { c -> while (c.moveToNext()) s.gone[c.str(0)] = c.long(1) }
        db.rawQuery("SELECT id, at FROM unfav", null).use { c -> while (c.moveToNext()) s.fav[c.str(0)] = Sync.Fav(false, c.long(1)) }
        db.rawQuery("SELECT id, at FROM favourites", null).use { c ->
            while (c.moveToNext()) { val old = s.fav[c.str(0)]; if (old == null || c.long(1) >= old.at) s.fav[c.str(0)] = Sync.Fav(true, c.long(1)) }
        }
        return s
    }

    /**
     * Writes what sync changed (merged, compared with before) without undoing anything newer that
     * happened meanwhile, like progress saved by the player while sync was talking to GitHub.
     */
    fun applyNow(merged: Sync.State, before: Sync.State) {
        store.tx {
            for ((id, p) in merged.progress) {
                if (before.progress[id] == p) continue
                val cur = rawQuery("SELECT at FROM progress WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) it.getLong(0) else null }
                if (cur != null && cur >= p.at) continue
                insertWithOnConflict("progress", null, ContentValues().apply {
                    put("id", id); put("pos", (p.pos * 1000).toLong()); put("dur", (p.dur * 1000).toLong()); put("done", if (p.done) 1 else 0); put("at", p.at)
                }, SQLiteDatabase.CONFLICT_REPLACE)
            }
            for ((id, at) in merged.gone) {
                if (before.gone[id] != at) insertWithOnConflict("gone", null, ContentValues().apply { put("id", id); put("at", at) }, SQLiteDatabase.CONFLICT_REPLACE)
                delete("progress", "id = ? AND at <= ?", arrayOf(id, at.toString()))
            }
            for (id in before.gone.keys - merged.gone.keys) delete("gone", "id = ?", arrayOf(id))
            for ((id, f) in merged.fav) {
                if (before.fav[id] == f) continue
                val on = rawQuery("SELECT at FROM favourites WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) it.getLong(0) else 0L }
                val off = rawQuery("SELECT at FROM unfav WHERE id = ?", arrayOf(id)).use { if (it.moveToFirst()) it.getLong(0) else 0L }
                if (maxOf(on, off) >= f.at) continue
                val row = ContentValues().apply { put("id", id); put("at", f.at) }
                if (f.on) { insertWithOnConflict("favourites", null, row, SQLiteDatabase.CONFLICT_REPLACE); delete("unfav", "id = ?", arrayOf(id)) }
                else { delete("favourites", "id = ?", arrayOf(id)); insertWithOnConflict("unfav", null, row, SQLiteDatabase.CONFLICT_REPLACE) }
            }
            // Old removals dropped by Sync.prune.
            for (id in before.fav.keys - merged.fav.keys) delete("unfav", "id = ?", arrayOf(id))
        }
        bump()
    }

    // ---------- status ----------
    suspend fun summary(): Summary = io { summaryNow() }

    /** Blocking version, for callers already on a background thread. */
    fun summaryNow(): Summary {
        fun n(sql: String) = db.rawQuery(sql, null).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        return Summary(
            live = n("SELECT COUNT(*) FROM items WHERE kind = 0"),
            movies = n("SELECT COUNT(*) FROM items WHERE kind = 1"),
            shows = n("SELECT COUNT(*) FROM shows"),
            sports = n("SELECT COUNT(*) FROM items WHERE kind = ${Kind.SPORT.code}"),
            loadedAt = store.get("loadedAt")?.toLongOrNull() ?: 0L,
            notes = (store.get("notes")?.split('\n')?.filter { it.isNotEmpty() } ?: emptyList()) + listOfNotNull(store.get("sportsNote")?.ifEmpty { null }),
        )
    }

    /** Movies found on TMDB, all movies, shows found, all shows. */
    suspend fun metaCounts(): List<Int> = io {
        fun n(sql: String) = db.rawQuery(sql, null).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        listOf(
            n("SELECT COUNT(*) FROM items i JOIN meta m ON m.key = i.meta_key WHERE i.kind = 1 AND m.tmdb > 0"),
            n("SELECT COUNT(*) FROM items WHERE kind = 1"),
            n("SELECT COUNT(*) FROM shows s JOIN meta m ON m.key = s.meta_key WHERE m.tmdb > 0"),
            n("SELECT COUNT(*) FROM shows"),
        )
    }

    /** Forget my login: the library, favourites, progress and TMDB details all go. */
    suspend fun clearAll() = io {
        store.tx {
            for (t in listOf("items", "shows", "meta", "genres", "trending", "favourites", "progress", "kv", "unfav", "gone", "profiles", "stash")) delete(t, null, null)
        }
        genresChanged()
        bump()
    }

    private suspend fun <T> io(block: suspend () -> T): T = withContext(Dispatchers.IO) { block() }

    companion object {
        fun image(size: String, path: String) = if (path.isEmpty()) "" else BuildConfig.TMDB_IMAGES + size + path
    }
}
