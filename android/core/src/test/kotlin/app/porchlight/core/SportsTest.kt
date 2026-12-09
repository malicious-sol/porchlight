package app.porchlight.core

import java.util.Locale
import java.util.TimeZone
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

// The same cases as describeSports / sortSports / isSportsCategory in the desktop's test/lib.test.js.
class SportsTest {
    private val now = Sports.epochDay(2026, 12, 9)!! * 86_400_000L + 14 * 3_600_000L   // 9 December 2026, 14:00 UTC
    private fun day(y: Int, m: Int, d: Int) = Sports.epochDay(y, m, d)!!
    private fun one(name: String, group: String = "NBA") = Sports.describe(listOf(name to group), now)[0]

    @Test fun calendarDays() {
        assertEquals(0L, Sports.epochDay(1970, 1, 1) ?: 0L)   // below 2000 counts as no day
        assertEquals(20431L, day(2025, 12, 9))   // Date.UTC(2025, 11, 9) / 86400000
        assertEquals(null, Sports.epochDay(2026, 2, 29))
        assertEquals(day(2028, 2, 28) + 1, day(2028, 2, 29))
        assertEquals(2026, Sports.yearAt(now))
        assertEquals(2025, Sports.yearAt(day(2025, 12, 31) * 86_400_000L + 86_399_999L))
    }

    @Test fun findsTheDayInTheUsualShapesAndTakesItOutOfTheTitle() {
        val cases = listOf(
            Triple("NBA 2026-12-08 Toronto Raptors vs Boston Celtics", day(2026, 12, 8), "Toronto Raptors vs Boston Celtics"),
            Triple("Raptors vs Celtics 2026.12.08", day(2026, 12, 8), "Raptors vs Celtics"),
            Triple("Raptors vs Celtics 20261208", day(2026, 12, 8), "Raptors vs Celtics"),
            Triple("Raptors vs Celtics (Dec 7, 2026)", day(2026, 12, 7), "Raptors vs Celtics"),
            Triple("Raptors vs Celtics - 7th December 2026", day(2026, 12, 7), "Raptors vs Celtics"),
            Triple("Raptors vs Celtics | 7 Dec", day(2026, 12, 7), "Raptors vs Celtics"),
            Triple("Raptors vs Celtics 12/07/2026", day(2026, 12, 7), "Raptors vs Celtics"),
        )
        for ((name, d, title) in cases) {
            val s = one(name)
            assertEquals(d, s.day, name)
            assertEquals(title, s.title, name)
        }
    }

    @Test fun aDayWithNoYearIsTheMostRecentOne() {
        assertEquals(day(2026, 12, 15), one("Lakers vs Suns Dec 15").day)
        assertEquals(day(2025, 12, 25), one("Lakers vs Suns Dec 25").day)
    }

    @Test fun dayOrMonthFirstIsDecidedByTheDatesThatTell() {
        val eu = Sports.describe(listOf("A vs B 13.08.2026" to "X", "C vs D 07.12.2026" to "X"), now)
        assertEquals(day(2026, 8, 13), eu[0].day)
        assertEquals(day(2026, 12, 7), eu[1].day)
        val us = Sports.describe(listOf("A vs B 08/13/2026" to "X", "C vs D 12/07/2026" to "X"), now)
        assertEquals(day(2026, 12, 7), us[1].day)
        assertEquals(day(2026, 12, 6), one("C vs D 06.12.26").day)
    }

    @Test fun leavesNamesWithoutADateAlone() {
        for (name in listOf("Mayweather vs Pacquiao", "March Madness Final 2026", "UFC 310: Pantoja vs Asakura", "Super Bowl LX")) {
            val s = one(name, "Fights")
            assertEquals(0L, s.day, name)
            assertEquals(name, s.title, name)
        }
        assertEquals(0L, one("Game on 2026-02-30").day)
    }

    @Test fun dropsALeagueNameTheCardShowsAnyway() {
        assertEquals("Raptors vs Celtics", one("NBA: Raptors vs Celtics").title)
        assertEquals("Raptors vs Celtics", one("NBA Raptors vs Celtics").title)
        assertEquals("UFC 310: Pantoja vs Asakura", one("UFC 310: Pantoja vs Asakura", "UFC").title)
        assertEquals("NBA", one("NBA", "NBA").title)
    }

    @Test fun theLeagueIsTheCategoryOrTheNamePrefix() {
        val all = Sports.describe(listOf("NBA | Raptors vs Celtics" to "Sports", "NBA | Lakers vs Suns" to "Sports", "NFL | Bills vs Chiefs" to "Sports"), now)
        assertEquals(listOf("NBA" to "Raptors vs Celtics", "NBA" to "Lakers vs Suns", "Sports" to "NFL | Bills vs Chiefs"), all.map { it.league to it.title })
        val filed = Sports.describe(listOf("NBA | Raptors vs Celtics" to "Basketball", "NBA | Lakers vs Suns" to "Hoops"), now)
        assertEquals(listOf("Basketball", "Hoops"), filed.map { it.league })
    }

    @Test fun upcomingAndLabels() {
        assertTrue(Sports.upcoming(day(2026, 12, 16), now))
        assertFalse(Sports.upcoming(day(2026, 12, 10), now))
        assertFalse(Sports.upcoming(0, now))
        val today = day(2026, 12, 9)
        assertEquals("Today", Sports.dayLabel(today, today))
        assertEquals("Yesterday", Sports.dayLabel(today - 1, today))
        assertEquals("Mon, Dec 7", Sports.dayLabel(today - 2, today, locale = Locale.US))
        assertEquals("Monday, December 7", Sports.dayLabel(today - 2, today, long = true, locale = Locale.US))
        assertEquals("Oct 30", Sports.dayLabel(day(2026, 10, 30), today, locale = Locale.US))
        assertEquals("Dec 25, 2025", Sports.dayLabel(day(2025, 12, 25), today, locale = Locale.US))
        assertEquals(today, Sports.today(now, TimeZone.getTimeZone("America/Toronto")))
        assertEquals(today - 1, Sports.today(day(2026, 12, 9) * 86_400_000L + 3_600_000L, TimeZone.getTimeZone("America/Toronto")))
    }

    @Test fun knowsSportsCategories() {
        for (n in listOf("USA | SPORTS", "CA| TSN", "NBA PASS", "PPV EVENTS", "US| ESPN+", "UK| Sky Sports", "NFL Sunday Ticket")) assertTrue(Sports.isSportsCategory(n), n)
        for (n in listOf("US| NEWS", "Kids", "ENTERTAINMENT", "CA| Movies", "Other")) assertFalse(Sports.isSportsCategory(n), n)
    }

    @Test fun replaysReadFromTheirListGetTheDesktopIds() {
        val list = M3u.parse(
            listOf(
                "#EXTM3U",
                """#EXTINF:-1 group-title="NBA",NBA 2026-12-08 Raptors vs Celtics""", "http://tv.example.invalid/events/u/p/1.mp4",
                """#EXTINF:-1 group-title="NBA",NBA 2026-12-08 Raptors vs Celtics""", "http://tv.example.invalid/events/u/p/2.mp4",
            ).joinToString("\n"),
            Kind.SPORT,
        )
        assertEquals(listOf(Kind.SPORT, Kind.SPORT), list.map { it.kind })
        val ids = LibraryIds()
        // The same ids as buildLibrary in src/lib.js for these two entries.
        assertEquals(listOf("e849bca3745e1a1d", "50497f82217e4a68"), list.map { ids.idFor(it) })
        assertEquals(Kind.SPORT, Kind.of(3))
    }

    @Test fun huesMatchTheDesktop() {
        // Values from the desktop's sportArt for the same names.
        assertEquals(listOf(222, 357), listOf(Sports.hue("NBA"), Sports.hue("nfl")))
    }

    @Test fun splitsMatchUpsLikeTheDesktop() {
        // The same answers as splitSides in src/ui/app.js.
        assertEquals(Triple("Lakers", "vs", "Celtics"), Sports.sides("Lakers vs Celtics"))
        assertEquals(Triple("Bills", "@", "Chiefs"), Sports.sides("Week 14: Bills @ Chiefs"))
        assertEquals(Triple("Arsenal", "vs", "Chelsea"), Sports.sides("Arsenal v. Chelsea"))
        assertEquals(Triple("Pantoja", "VS", "Asakura"), Sports.sides("UFC 310: Pantoja VS. Asakura"))
        assertEquals(null, Sports.sides("Monaco Grand Prix"))
        assertEquals(null, Sports.sides("Lakers vs"))
    }
}
