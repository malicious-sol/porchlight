package app.porchlight.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

// Every link here is made up. Never put a real playlist or guide link in a test.
private fun playlist(vararg lines: String) = (listOf("#EXTM3U") + lines).joinToString("\n")

class M3uTest {
    @Test fun readsNamesGroupsLogosAndGuideIds() {
        val e = M3u.parse(playlist(
            """#EXTINF:-1 tvg-id="news.one" tvg-name="News, One" tvg-logo="https://img.example.invalid/n.png" group-title="News",News One HD""",
            "http://tv.example.invalid/live/u/p/1.ts",
        ))
        assertEquals(listOf(Entry(Kind.LIVE, "News One HD", "http://tv.example.invalid/live/u/p/1.ts", "https://img.example.invalid/n.png", "News", "news.one")), e)
    }

    @Test fun handlesCrlfExtgrpAndMissingNames() {
        val e = M3u.parse(listOf("#EXTM3U", """#EXTINF:-1 tvg-name="Fallback",""", "#EXTGRP:Sports", "http://tv.example.invalid/9", "").joinToString("\r\n"))
        assertEquals("Fallback", e[0].name)
        assertEquals("Sports", e[0].group)
    }

    @Test fun defaultsGroupAndDropsLogosThatAreNotWebLinks() {
        val e = M3u.parse(playlist("""#EXTINF:-1 tvg-logo="file:///c/logo.png",Plain""", "http://tv.example.invalid/1"))
        assertEquals("Other", e[0].group)
        assertEquals("", e[0].logo)
    }

    @Test fun skipsOtherDirectivesAndIgnoresOddLinks() {
        assertEquals(1, M3u.parse(playlist("#EXTINF:-1,With options", "#EXTVLCOPT:http-user-agent=Something", "http://tv.example.invalid/2")).size)
        assertEquals(0, M3u.parse(playlist("#EXTINF:-1,Old", "rtmp://tv.example.invalid/x", "http://tv.example.invalid/orphan")).size)
    }

    @Test fun classifiesLiveMoviesAndEpisodes() {
        val e = M3u.parse(playlist(
            "#EXTINF:-1,Channel", "http://tv.example.invalid/live/u/p/1.ts",
            "#EXTINF:-1,Film", "http://tv.example.invalid/movie/u/p/2.mp4",
            "#EXTINF:-1,Film without folder", "http://tv.example.invalid/x/3.mkv?token=1",
            "#EXTINF:-1,Some Show S02E05 Title", "http://tv.example.invalid/x/4",
            "#EXTINF:-1,Odd Name", "http://tv.example.invalid/series/u/p/5.mkv",
        ))
        assertEquals(listOf(Kind.LIVE, Kind.MOVIE, Kind.MOVIE, Kind.SERIES, Kind.SERIES), e.map { it.kind })
        assertEquals(Triple("Some Show", 2, 5), Triple(e[3].show, e[3].season, e[3].episode))
        assertEquals(Triple("Odd Name", 1, 0), Triple(e[4].show, e[4].season, e[4].episode))
    }

    @Test fun forcedKindWins() {
        assertEquals(Kind.MOVIE, M3u.parse(playlist("#EXTINF:-1,Show S01E01", "http://tv.example.invalid/live/1.ts"), Kind.MOVIE)[0].kind)
    }

    @Test fun parsesEpisodeCodes() {
        val cases = mapOf(
            "Breaking Point S01E02" to Episode("Breaking Point", 1, 2),
            "Breaking Point - S1 E12 - Title" to Episode("Breaking Point", 1, 12),
            "the.show.s03e104.720p" to Episode("the.show", 3, 104),
            "The Office (US) 2x05" to Episode("The Office (US)", 2, 5),
            "Show | S04E01" to Episode("Show", 4, 1),
        )
        for ((name, want) in cases) assertEquals(want, M3u.parseEpisode(name), name)
        for (name in listOf("Se7en", "News 24", "Channel 1920x1080", "BBC One HD", "Movies 4x3")) assertNull(M3u.parseEpisode(name), name)
    }
}

class IdsTest {
    private fun entry(url: String = "http://tv.example.invalid/1", kind: Kind = Kind.LIVE, name: String = "One") = Entry(kind, name, url, group = "G")

    @Test fun dropsRepeatedLinksKeepingTheFirst() {
        val ids = LibraryIds()
        assertNotNull(ids.idFor(entry(kind = Kind.MOVIE)))
        assertNull(ids.idFor(entry()))
    }

    @Test fun idsDoNotDependOnTheLinkAndMatchTheDesktopApp() {
        val a = LibraryIds().idFor(entry("http://tv.example.invalid/user/old/1"))!!
        val b = LibraryIds().idFor(entry("http://tv.example.invalid/user/new/1"))!!
        assertEquals(a, b)
        assertTrue(Regex("^[0-9a-f]{16}$").matches(a))
        // The same ids as src/lib.js in the desktop app.
        assertEquals("b3df84d230802b8d", a)
        val ep = Entry(Kind.SERIES, "The Show S01E02", "u", group = "g", show = "The Show", season = 1, episode = 2)
        assertEquals("2eb8f59b813d5f56", LibraryIds().idFor(ep))
        assertEquals("b068d7cf923f0b3f", LibraryIds.showId("The Show"))
    }

    @Test fun sameNameInTheSameGroupStillGetsDistinctIds() {
        val ids = LibraryIds()
        assertNotEquals(ids.idFor(entry()), ids.idFor(entry("http://tv.example.invalid/2")))
    }

    @Test fun episodesShareAShowIdHoweverTheNameIsWritten() {
        assertEquals(LibraryIds.showId("The Show"), LibraryIds.showId("the show"))
        assertEquals(LibraryIds.showId("The Show"), LibraryIds.showId("The.Show"))
        assertNotEquals(LibraryIds.showId("The Show"), LibraryIds.showId("Other"))
    }

    @Test fun setsAndMapsSurviveGrowing() {
        val set = LongSet()
        val map = LongIntMap()
        for (i in 0L until 100_000L) { assertTrue(set.add(i * 7919)); assertEquals(0, map.increment(i * 7919)) }
        for (i in 0L until 100_000L) { assertTrue(!set.add(i * 7919)); assertEquals(1, map.increment(i * 7919)) }
    }
}

class TitlesTest {
    @Test fun recognisesApiListLinks() {
        val base = "https://tv.example.invalid/api/list/user/pass"
        for (url in listOf(base, "$base/", "$base/m3u8", "$base/m3u8/", "$base?output=ts")) assertEquals(base, Titles.apiListBase(url), url)
        assertNull(Titles.apiListBase("http://tv.example.invalid/get.php?username=u&password=p&type=m3u_plus"))
        assertNull(Titles.apiListBase("$base/m3u8/movies"))
    }

    @Test fun yearsAndNames() {
        assertEquals(0, Titles.yearOf("Blade Runner 2049", latest = 2027))
        assertEquals(2024, Titles.yearOf("Movies 2024", latest = 2027))
        assertEquals(1999, Titles.yearOf("Something (1999)", latest = 2027))
        assertEquals("Starfall", Titles.cleanName("Starfall (2026)"))
        assertEquals("matrix", Titles.sortKey("The Matrix"))
        assertEquals("Some Film (2024)", Titles.movieSearchName("Some Film", "Movies 2024"))
        assertEquals("Some Film (2019)", Titles.movieSearchName("Some Film (2019)", "Movies 2024"))
        assertEquals("SF", Titles.initials("Some Film (2019)"))
    }

    @Test fun sortsGroups() {
        val groups = listOf("Other", "Movies 2023", "Kids", "Movies 2025", "Action").map { Titles.Group(it, 1) }
        assertEquals(listOf("Action", "Kids", "Movies 2025", "Movies 2023", "Other"), Titles.sortGroups(groups).map { it.name })
    }
}

class TmdbTest {
    @Test fun searchTerms() {
        assertEquals(Tmdb.Terms("The Designer", 2026), Tmdb.searchTerms("The Designer (2026)"))
        assertEquals(Tmdb.Terms("Some Film", 0), Tmdb.searchTerms("EN - Some Film [4K]"))
        assertEquals(Tmdb.Terms("Blade Runner 2049", 0), Tmdb.searchTerms("Blade Runner 2049"))
        assertEquals(Tmdb.Terms("Show", 0), Tmdb.searchTerms("Show HD"))
    }

    private fun r(id: Long, title: String, year: Int) = Tmdb.Result(id, listOf(title), year)

    @Test fun picksResults() {
        val terms = Tmdb.Terms("Dune", 2021)
        assertEquals(2L, Tmdb.pick(listOf(r(1, "Dune Drifter", 2021), r(2, "Dune", 2021)), terms)?.id)
        assertEquals(1L, Tmdb.pick(listOf(r(1, "Dune Part One", 2022)), terms)?.id)
        assertNull(Tmdb.pick(listOf(r(1, "Dune", 1984)), terms))
        assertEquals(1L, Tmdb.pick(listOf(r(1, "Anything", 1984)), Tmdb.Terms("Dune", 0))?.id)
        assertNull(Tmdb.pick(emptyList(), terms))
    }

    @Test fun keysIgnoreAccentsAndPunctuation() {
        assertEquals(Tmdb.key("movie", "Amélie (2001)"), Tmdb.key("movie", "Amelie (2001)"))
        assertEquals("tv:theshow:0", Tmdb.key("tv", "The Show"))
    }
}

// The desktop app (src/sync-core.js, test/sync.test.js) made these with a made-up token and key.
class SyncTest {
    private val key = B64.encode(ByteArray(32) { 7 }, url = true)
    private val desktopCode = "PL1-MQpzb21lb25lL3BvcmNobGlnaHQtc3luYwpnaXRodWJfcGF0X1RFU1QKYTFiMmMzZDRlNWY2CkJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2MKRGFk"
    private val desktopFile = "79zs0pGAqdSUxMgnf0cwtohYqXRU3FttncHV6nPHoM/OAFv75do3MM7UYm7DTunOK44wdeMxantsWgqeISBL07uuChcz5wpgqpK7eehxau4G+MxNhkEpw+pkZ69ZsBWI1iJcuxwcTddstwEjSoNE8U68rg0UnPKNqOlq2wZz6s1HTdPjoSURnSzthFT++79tYFO0qBmT9GweFW+3riB2h8TM93Xuf4ePrLcOZ/V2dPmbvJSbWkL0K87djcDe4WBbfyoq46S8+ljUbTnYyW9z"

    @Test fun readsTheDesktopsCode() {
        val l = Sync.readCode(desktopCode)
        assertEquals(Sync.Link("someone/porchlight-sync", "github_pat_TEST", "a1b2c3d4e5f6", key, "Dad"), l)
        assertEquals(desktopCode, Sync.makeCode(l))
        assertTrue(runCatching { Sync.readCode("hello") }.isFailure)
        assertTrue(runCatching { Sync.readCode(desktopCode.take(40)) }.isFailure)
    }

    @Test fun readsTheDesktopsFile() {
        val s = Sync.fromFile(Sync.decrypt(key, B64.decode(desktopFile)))
        assertEquals(Sync.Progress(612.5, 5400.0, false, 1796000000000), s.progress["a1"])
        assertEquals(1796000001000, s.gone["b2"])
        assertEquals(Sync.Fav(true, 1796000002000), s.fav["c3"])
        assertEquals(Sync.Fav(false, 1796000003000), s.fav["d4"])
    }

    @Test fun roundTripAndWrongKey() {
        val s = Sync.State()
        s.progress["x"] = Sync.Progress(10.04, 99.96, true, 5)
        s.fav["y"] = Sync.Fav(true, 6)
        val box = Sync.encrypt(key, Sync.toFile(s, "tv"))
        val back = Sync.fromFile(Sync.decrypt(key, box))
        assertEquals(Sync.Progress(10.0, 100.0, true, 5), back.progress["x"])
        assertEquals(Sync.Fav(true, 6), back.fav["y"])
        assertTrue(runCatching { Sync.decrypt(B64.encode(ByteArray(32) { 8 }, url = true), box) }.isFailure)
        assertEquals("aGk=", B64.encode("hi".toByteArray()))
        assertEquals("hi", String(B64.decode("aG\nk=")))
    }

    @Test fun newestChangeWins() {
        val local = Sync.State()
        local.progress["a"] = Sync.Progress(100.0, 1000.0, false, 10)
        local.progress["b"] = Sync.Progress(100.0, 1000.0, false, 50)
        local.fav["f"] = Sync.Fav(true, 30)
        val remote = Sync.State()
        remote.gone["a"] = 20
        remote.gone["b"] = 40
        remote.progress["c"] = Sync.Progress(5.0, 50.0, false, 7)
        remote.fav["f"] = Sync.Fav(false, 20)
        remote.fav["g"] = Sync.Fav(true, 1)
        assertTrue(Sync.merge(local, remote))
        assertNull(local.progress["a"])
        assertEquals(100.0, local.progress["b"]!!.pos)
        assertEquals(5.0, local.progress["c"]!!.pos)
        assertEquals(Sync.Fav(true, 30), local.fav["f"])
        assertEquals(Sync.Fav(true, 1), local.fav["g"])
        assertTrue(!Sync.merge(local, remote))
        val before = Sync.fingerprint(local)
        local.fav["g"] = Sync.Fav(false, 2)
        assertNotEquals(before, Sync.fingerprint(local))
    }
}
