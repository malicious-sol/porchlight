package app.porchlight.core

import java.text.Collator
import java.util.Calendar
import java.util.Locale

// Names, years and sorting, as in the desktop app's src/lib.js.
object Titles {
    private val NOT_WORD = Regex("""[^\p{L}\p{N}]+""")
    private val YEAR = Regex("""\b(19\d\d|20\d\d)\b""")
    private val YEAR_IN_BRACKETS = Regex("""\((19|20)\d\d\)""")
    private val TRAILING_YEAR = Regex("""\s*\((19|20)\d\d\)\s*$""")
    private val LEADING_PUNCTUATION = Regex("""^[^\p{L}\p{N}]+""")
    private val ARTICLE = Regex("""^(the|a|an)\s+""", RegexOption.IGNORE_CASE)
    private val API_LIST = Regex("""^(https?://[^/]+/api/list/[^/?#]+/[^/?#]+)(?:/m3u8)?/?(?:\?.*)?$""", RegexOption.IGNORE_CASE)

    // Not java.time: that only exists from Android 8, and Fire OS 6 is Android 7.1.
    private val THIS_YEAR = Calendar.getInstance().get(Calendar.YEAR)

    fun norm(s: String) = s.lowercase().replace(NOT_WORD, "")

    /** The last plausible year in a name: "Blade Runner 2049" has none. */
    fun yearOf(name: String?, latest: Int = THIS_YEAR + 1): Int =
        YEAR.findAll(name.orEmpty()).map { it.value.toInt() }.filter { it <= latest }.lastOrNull() ?: 0

    /** The year is shown on its own, so "Starfall (2026)" reads "Starfall". */
    fun cleanName(name: String) = name.replace(TRAILING_YEAR, "").ifEmpty { name }

    /** Sort key for A to Z: ignores a leading "The", "A" or "An" and leading punctuation. */
    fun sortKey(name: String) = name.replace(LEADING_PUNCTUATION, "").replace(ARTICLE, "").lowercase()

    /**
     * Providers that file movies under "Movies 2024" leave the year out of the title, so it is
     * added back for the TMDB search: it tells remakes apart.
     */
    fun movieSearchName(name: String, group: String): String {
        if (YEAR_IN_BRACKETS.containsMatchIn(name)) return name
        val year = yearOf(group)
        return if (year > 0) "$name ($year)" else name
    }

    /** Links shaped like https://host/api/list/USER/PASS publish movies and shows as separate playlists. */
    fun apiListBase(url: String): String? = API_LIST.find(url.trim())?.groupValues?.get(1)

    data class Group(val name: String, val count: Int)

    private val collator: Collator = Collator.getInstance(Locale.ENGLISH).apply { strength = Collator.PRIMARY }

    /** Categories for movies and shows: named ones A to Z, then year ones newest first, then "Other". */
    fun sortGroups(groups: List<Group>): List<Group> {
        fun rank(g: Group) = if (g.name == "Other") 2 else if (yearOf(g.name) > 0) 1 else 0
        return groups.sortedWith { a, b ->
            val r = rank(a) - rank(b)
            if (r != 0) return@sortedWith r
            val y = yearOf(b.name) - yearOf(a.name)
            if (y != 0) y else collator.compare(a.name, b.name)
        }
    }

    /** Initials for a card with no picture. */
    fun initials(name: String) = cleanName(name).split(Regex("""\s+""")).filter { it.isNotEmpty() }.take(2)
        .joinToString("") { it.take(1) }.uppercase()
}
