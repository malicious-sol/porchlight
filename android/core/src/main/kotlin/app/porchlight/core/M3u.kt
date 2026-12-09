package app.porchlight.core

// M3U playlists: names, groups, logos, and whether a line is a live channel, a movie or an episode
// (sports replays only come from their own list, which is read with forced = SPORT).
// A port of parseM3U, classify and parseEpisode in the desktop app's src/lib.js.

enum class Kind(val code: Int, val label: String) {
    LIVE(0, "live"), MOVIE(1, "movie"), SERIES(2, "series"),
    /** A sports replay from the provider's events list (see Sports). */
    SPORT(3, "sport");

    companion object {
        fun of(code: Int) = entries.first { it.code == code }
    }
}

data class Episode(val show: String, val season: Int, val episode: Int)

data class Entry(
    val kind: Kind,
    val name: String,
    val url: String,
    val logo: String = "",
    val group: String = "Other",
    val tvgId: String = "",
    val show: String = "",
    val season: Int = 0,
    val episode: Int = 0,
)

object M3u {
    private val EPISODE = Regex("""^(.*?)[\s._-]*(?<![a-z0-9])S(\d{1,2})[\s._-]*E(\d{1,4})\b(.*)$""", RegexOption.IGNORE_CASE)
    private val EPISODE_X = Regex("""^(.*?)[\s._-]+(\d{1,2})x(\d{2,3})\b(.*)$""", RegexOption.IGNORE_CASE)
    private val TRAILING = Regex("""[\s._:|-]+$""")
    private val FILE = Regex("""\.(mp4|mkv|avi|m4v|mov)$""")
    private val WEB = Regex("""^https?://""", RegexOption.IGNORE_CASE)
    private val ATTR = Regex("""([\w-]+)="([^"]*)"""")

    fun parseEpisode(name: String): Episode? {
        val m = EPISODE.find(name) ?: EPISODE_X.find(name) ?: return null
        return Episode(m.groupValues[1].replace(TRAILING, "").trim(), m.groupValues[2].toInt(), m.groupValues[3].toInt())
    }

    fun classify(name: String, url: String, forced: Kind? = null): Kind {
        if (forced != null) return forced
        val path = url.substringBefore('?').lowercase()
        if ("/series/" in path) return Kind.SERIES
        if ("/movie/" in path || "/movies/" in path) return Kind.MOVIE
        if (parseEpisode(name) != null) return Kind.SERIES
        if (FILE.containsMatchIn(path)) return Kind.MOVIE
        return Kind.LIVE
    }

    fun isWebLink(s: String) = WEB.containsMatchIn(s)

    /** Reads a playlist one line at a time, so even very large lists never sit in memory whole. */
    class Parser(private val forced: Kind? = null, private val onEntry: (Entry) -> Unit) {
        private var attrs: Map<String, String>? = null
        private var name = ""
        private var extGroup = ""
        var count = 0
            private set

        fun line(raw: String) {
            val line = raw.trim()
            if (line.isEmpty()) return
            when {
                line.startsWith("#EXTM3U") -> Unit
                line.startsWith("#EXTINF") -> {
                    val found = HashMap<String, String>()
                    val rest = ATTR.replace(line) { m -> found[m.groupValues[1].lowercase()] = m.groupValues[2]; "" }
                    val comma = rest.indexOf(',')
                    name = (if (comma >= 0) rest.substring(comma + 1) else "").trim()
                        .ifEmpty { found["tvg-name"].orEmpty().ifEmpty { "Untitled" } }
                    attrs = found
                }
                line.startsWith("#EXTGRP:") -> extGroup = line.substring(8).trim()
                line.startsWith("#") -> Unit
                else -> {
                    val a = attrs
                    if (a != null && isWebLink(line)) {
                        val kind = classify(name, line, forced)
                        val logo = a["tvg-logo"].orEmpty().let { if (isWebLink(it)) it else "" }
                        val group = a["group-title"].orEmpty().ifEmpty { extGroup.ifEmpty { "Other" } }
                        var e = Entry(kind, name, line, logo, group, a["tvg-id"].orEmpty())
                        if (kind == Kind.SERIES) {
                            val ep = parseEpisode(name)
                            e = e.copy(
                                show = ep?.show?.ifEmpty { null } ?: name,
                                season = ep?.season ?: 1,
                                episode = ep?.episode ?: 0,
                            )
                        }
                        count++
                        onEntry(e)
                    }
                    attrs = null
                    extGroup = ""
                }
            }
        }
    }

    /** Parses a whole playlist held in memory (tests and small lists). */
    fun parse(text: String, forced: Kind? = null): List<Entry> {
        val out = ArrayList<Entry>()
        val p = Parser(forced) { out.add(it) }
        text.lineSequence().forEach(p::line)
        return out
    }
}
