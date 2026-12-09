package app.porchlight.core

import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** A sports replay as shown: the day it was played (days since 1 Jan 1970, UTC; 0 if unknown), its title without the date, and its league. */
data class SportInfo(val day: Long, val title: String, val league: String)

/**
 * Sports replays, as in the desktop app's describeSports, sortSports and isSportsCategory
 * (src/lib.js). Apollo-style providers publish them as a list of their own (/m3u8/events). Names
 * often carry the day the game was played, in one of several shapes; the day sorts the list and
 * labels the cards, and is taken out of the title. No java.time: it needs Android 8.
 */
object Sports {
    private const val DAY_MS = 86_400_000L
    private val MONTHS = mapOf("jan" to 1, "feb" to 2, "mar" to 3, "apr" to 4, "may" to 5, "jun" to 6, "jul" to 7, "aug" to 8, "sep" to 9, "oct" to 10, "nov" to 11, "dec" to 12)
    private const val MONTH = "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\.?"
    private const val ORD = "(?:st|nd|rd|th)?"
    private fun month(word: String) = MONTHS[word.take(3).lowercase()] ?: 0
    private fun num(m: MatchResult, i: Int) = m.groupValues[i].toIntOrNull() ?: 0

    private class Shape(val re: Regex, val pair: Boolean = false, val get: (MatchResult) -> IntArray = { IntArray(3) })

    private val SHAPES = listOf(
        // 2026-12-08, 2026.12.08, 2026/12/08
        Shape(Regex("""(?<!\d)(20\d\d)[-./](\d{1,2})[-./](\d{1,2})(?!\d)""")) { intArrayOf(num(it, 1), num(it, 2), num(it, 3)) },
        // 20261208
        Shape(Regex("""(?<!\d)(20\d\d)(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)""")) { intArrayOf(num(it, 1), num(it, 2), num(it, 3)) },
        // 8 Dec 2026, 8th December, 2026, 08 Dec
        Shape(Regex("(?<![\\p{L}\\d])(\\d{1,2})$ORD[\\s.-]+$MONTH(?!\\p{L})(?:[\\s.,-]+(20\\d\\d)(?!\\d))?", RegexOption.IGNORE_CASE)) {
            intArrayOf(num(it, 3), month(it.groupValues[2]), num(it, 1))
        },
        // Dec 8 2026, December 8th, 2026, Dec 8
        Shape(Regex("(?<!\\p{L})$MONTH[\\s.-]+(\\d{1,2})$ORD(?![\\p{L}\\d])(?:[\\s.,-]+(20\\d\\d)(?!\\d))?", RegexOption.IGNORE_CASE)) {
            intArrayOf(num(it, 3), month(it.groupValues[1]), num(it, 2))
        },
        // 12/08/2026, 08.12.2026, 08-12-26: whether the day or the month comes first is decided for the whole list
        Shape(Regex("""(?<![\d./-])(\d{1,2})([-./])(\d{1,2})\2(20\d\d|\d\d)(?![\d./-])"""), pair = true),
    )

    private const val SEP = "|:•·–—-"
    private val EMPTY_BRACKETS = Regex("""[\[(]\s*[\])]""")
    private val DOUBLE_SEP = Regex("\\s*[$SEP](?:\\s*[$SEP])+\\s*")
    private val EDGES = Regex("^[\\s,.$SEP]+|[\\s,$SEP]+\$")
    private val SPACES = Regex("""\s+""")
    private val PREFIX = Regex("""^\s*([^|:–—]{2,24}?)\s*(?:\||:|–|—|\s-\s)""")
    private val LEAD = Regex("^(.{2,24}?)\\s*[$SEP]\\s*(.+)\$")
    private val CAPS = Regex("""^[A-Z0-9]{2,8}$""")
    private val LETTER = Regex("""\p{L}""")

    private fun tidy(s: String) = s.replace(EMPTY_BRACKETS, " ").replace(DOUBLE_SEP, " - ").replace(EDGES, "").replace(SPACES, " ").trim()

    /** Days since 1 Jan 1970 for a calendar day, or null if there is no such day. */
    fun epochDay(y: Int, m: Int, d: Int): Long? {
        if (y < 2000 || m !in 1..12 || d < 1) return null
        val leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
        val length = intArrayOf(31, if (leap) 29 else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)[m - 1]
        if (d > length) return null
        // Days from civil (H. Hinnant).
        val yy = if (m <= 2) y - 1 else y
        val era = (yy).floorDiv(400)
        val yoe = yy - era * 400
        val doy = (153 * (m + (if (m > 2) -3 else 9)) + 2) / 5 + d - 1
        val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
        return era * 146097L + doe - 719468L
    }

    /** The UTC year a moment falls in. */
    fun yearAt(ms: Long): Int {
        val z = (ms).floorDiv(DAY_MS) + 719468
        val era = (z).floorDiv(146097)
        val doe = z - era * 146097
        val yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
        val doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
        val mp = (5 * doy + 2) / 153
        val month = if (mp < 10) mp + 3 else mp - 9
        return (yoe + era * 400 + if (month <= 2) 1 else 0).toInt()
    }

    /** Day, title and league for each replay (name, provider category), in the same order. */
    fun describe(list: List<Pair<String, String>>, now: Long = System.currentTimeMillis()): List<SportInfo> {
        val found = list.map { (name, _) ->
            SHAPES.firstNotNullOfOrNull { shape -> shape.re.find(name)?.let { shape to it } }
        }
        var dayFirst = 0; var monthFirst = 0; var dots = 0; var pairs = 0
        for (f in found) {
            if (f == null || !f.first.pair) continue
            val a = num(f.second, 1); val b = num(f.second, 3)
            if (a > 12 && b <= 12) dayFirst++ else if (b > 12 && a <= 12) monthFirst++
            pairs++
            if (f.second.groupValues[2] == ".") dots++
        }
        // Without a telling date, dots mean day first (08.12.2026) and slashes month first (12/08/2026).
        val dmy = dayFirst > monthFirst || (dayFirst == monthFirst && dots * 2 > pairs)

        val groups = list.map { it.second }.toSet()
        val oneGroup = groups.size <= 1 || (groups.size > 20 && groups.size > list.size / 2)
        fun prefixOf(name: String): String {
            val m = PREFIX.find(name) ?: return ""
            return if (LETTER.containsMatchIn(m.groupValues[1])) m.groupValues[1].trim() else ""
        }
        val prefixCount = HashMap<String, Int>()
        if (oneGroup) for ((name, _) in list) prefixOf(name).takeIf { it.isNotEmpty() }?.let { prefixCount[it] = (prefixCount[it] ?: 0) + 1 }

        val thisYear = yearAt(now)
        return list.mapIndexed { n, (name, group) ->
            val f = found[n]
            var day = 0L
            var title = name
            if (f != null) {
                val (shape, m) = f
                var y: Int; val mo: Int; val d: Int
                if (shape.pair) {
                    val a = num(m, 1); val b = num(m, 3)
                    val ys = m.groupValues[4]
                    y = if (ys.length == 2) 2000 + ys.toInt() else ys.toInt()
                    if (dmy) { mo = b; d = a } else { mo = a; d = b }
                } else {
                    val v = shape.get(m)
                    y = v[0]; mo = v[1]; d = v[2]
                }
                // No year in the name: the most recent such day, allowing two weeks ahead for upcoming games.
                if (y == 0) {
                    y = thisYear
                    val t = epochDay(y, mo, d)
                    if (t != null && t * DAY_MS > now + 14 * DAY_MS) y--
                }
                day = if (y <= thisYear + 1) epochDay(y, mo, d) ?: 0L else 0L
                if (day != 0L) title = name.substring(0, m.range.first) + " " + name.substring(m.range.last + 1)
            }
            val prefix = if (oneGroup) prefixOf(name) else ""
            val league = if (prefix.isNotEmpty() && (prefixCount[prefix] ?: 0) > 1) prefix else group
            title = tidy(title)
            // "NBA: Raptors vs Celtics" in the NBA reads "Raptors vs Celtics"; "UFC 310: ..." stays whole.
            val lead = LEAD.find(title)
            if (lead != null && lead.groupValues[1].lowercase() == league.lowercase()) title = lead.groupValues[2]
            // "NBA Raptors vs Celtics" also loses a league written in capitals, unless a number follows.
            else if (CAPS.matches(league) && title.startsWith("$league ") && title.drop(league.length + 1).firstOrNull()?.isLetter() == true) title = title.drop(league.length + 1)
            SportInfo(day, title.ifEmpty { name }, league)
        }
    }

    /** Today's date where the TV is, as days since 1 Jan 1970. */
    fun today(now: Long = System.currentTimeMillis(), zone: TimeZone = TimeZone.getDefault()) = (now + zone.getOffset(now)).floorDiv(DAY_MS)

    /** A game more than a day ahead of now is still to come. */
    fun upcoming(day: Long, now: Long = System.currentTimeMillis()) = day != 0L && day * DAY_MS > now + DAY_MS

    /** "Today", "Yesterday", "Mon, Dec 7" (or "Monday, December 7" when long), with the year when it is not this one. */
    fun dayLabel(day: Long, today: Long = today(), long: Boolean = false, locale: Locale = Locale.getDefault()): String {
        when (today - day) {
            0L -> return "Today"
            1L -> return "Yesterday"
            -1L -> return "Tomorrow"
        }
        val ms = day * DAY_MS
        val sameYear = yearAt(ms) == yearAt(today * DAY_MS)
        val weekday = long || (today - day in 2..6)
        val pattern = (if (weekday) (if (long) "EEEE, " else "EEE, ") else "") + (if (long) "MMMM d" else "MMM d") + (if (sameYear) "" else ", yyyy")
        return SimpleDateFormat(pattern, locale).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(java.util.Date(ms))
    }

    private val SPORT_WORDS = Regex(
        """\b(sports?|nba|nfl|nhl|mlb|mls|ncaa[fb]?|ufc|ppv|wwe|aew|espn\d?|tsn\d?|sportsnet|dazn|bein|golf|tennis|cricket|rugby|soccer|football|f1|formula ?1|nascar|motogp|boxing|fight|epl|premier league|la ?liga|serie a|bundesliga|ligue 1|uefa|fifa|olympics?|racing|events?)\b""",
        RegexOption.IGNORE_CASE,
    )
    private val CATEGORY_SEP = Regex("""[_|]+""")

    /** Live TV categories that are about sport. */
    fun isSportsCategory(name: String) = SPORT_WORDS.containsMatchIn(name.replace(CATEGORY_SEP, " "))

    private val BEFORE_COLON = Regex("""^.*:\s+""")
    private val SIDES = Regex("""^(.{1,40}?)\s+(vs\.?|v\.?|@)\s+(.{1,40})$""", RegexOption.IGNORE_CASE)

    /** "Lakers vs Celtics" as ("Lakers", "vs", "Celtics") for the tile, as on the desktop; null when it isn't a match-up. */
    fun sides(title: String): Triple<String, String, String>? {
        val m = SIDES.find(title.replace(BEFORE_COLON, "")) ?: return null
        val word = m.groupValues[2].replaceFirst(".", "")
        return Triple(m.groupValues[1], if (word.lowercase() == "v") "vs" else word, m.groupValues[3])
    }

    /** The league's colour, as on the desktop: a hue from 0 to 359. */
    fun hue(league: String): Int {
        var h = 7
        for (c in league.lowercase()) h = (h * 31 + c.code) % 3600
        return h % 360
    }
}
