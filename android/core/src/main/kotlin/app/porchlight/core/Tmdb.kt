package app.porchlight.core

import java.text.Normalizer
import kotlin.math.abs

// Matching playlist names to TMDB titles, as in the desktop app's src/meta.js.
object Tmdb {
    data class Terms(val query: String, val year: Int)

    /** One search result, with only the fields Porchlight keeps. */
    data class Result(
        val id: Long,
        val titles: List<String>,
        val year: Int,
        val poster: String = "",
        val backdrop: String = "",
        val genres: List<Int> = emptyList(),
        val rating: Double = 0.0,
        val overview: String = "",
    )

    private val NOT_WORD = Regex("""[^\p{L}\p{N}]+""")
    private val YEAR_IN_BRACKETS = Regex("""\((19\d\d|20\d\d)\)""")
    private val ANY_YEAR_IN_BRACKETS = Regex("""\((19|20)\d\d\)""")
    private val SQUARE = Regex("""\[[^\]]*]""")
    private val COUNTRY_PREFIX = Regex("""^\s*[A-Z]{2,3}\s*[:|-]\s+""")
    private val QUALITY = Regex("""\b(4K|UHD|FHD|HD|SD|HDR|HEVC|1080p|720p|2160p)\b""", RegexOption.IGNORE_CASE)
    private val SPACES = Regex("""\s+""")

    fun norm(s: String): String = Normalizer.normalize(s.lowercase(), Normalizer.Form.NFKD).replace(NOT_WORD, "")

    /**
     * What to search for, from names like "The Designer (2026)" or "EN - Some Film [4K]".
     * Only a year in brackets counts, so "Blade Runner 2049" keeps its number.
     */
    fun searchTerms(name: String): Terms {
        val year = YEAR_IN_BRACKETS.find(name)?.groupValues?.get(1)?.toInt() ?: 0
        val query = name
            .replace(SQUARE, " ")
            .replace(ANY_YEAR_IN_BRACKETS, " ")
            .replace(COUNTRY_PREFIX, " ")
            .replace(QUALITY, " ")
            .replace(SPACES, " ").trim()
        return Terms(query, year)
    }

    /** "movie" or "tv", then the search words and year: one cache entry per title. */
    fun key(kind: String, name: String): String {
        val t = searchTerms(name)
        return "$kind:${norm(t.query)}:${t.year}"
    }

    /**
     * The best search result, or null. An exact title wins; otherwise TMDB's own first result is
     * trusted when its year agrees (within a year, for late releases) or there is no year.
     */
    fun pick(results: List<Result>, terms: Terms): Result? {
        val list = results.filter { it.id > 0 }
        if (list.isEmpty()) return null
        val want = norm(terms.query)
        fun yearOk(r: Result) = terms.year == 0 || r.year == 0 || abs(r.year - terms.year) <= 1
        return list.firstOrNull { r -> r.titles.any { norm(it) == want } && yearOk(r) }
            ?: list.first().takeIf { yearOk(it) }
    }
}
