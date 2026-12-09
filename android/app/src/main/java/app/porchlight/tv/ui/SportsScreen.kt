@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalComposeUiApi::class)

package app.porchlight.tv.ui

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Text
import app.porchlight.core.Sports
import app.porchlight.tv.Graph
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.CardKind
import app.porchlight.tv.data.Category
import app.porchlight.tv.data.Sort
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.text.NumberFormat

/** The sorts Sports offers, with the desktop's names (Sort.YEAR means by the day played here). */
private val SPORT_SORTS = listOf(Sort.YEAR to "Latest games first", Sort.ADDED to "Provider's order", Sort.AZ to "A to Z")

class SportsModel {
    var categories by mutableStateOf<List<Category>>(emptyList())
    var selected by mutableIntStateOf(0)
    var sort by mutableStateOf(Sort.YEAR)
    var total by mutableIntStateOf(-1)
    var replays by mutableIntStateOf(-1)
    var note by mutableStateOf("")
    val cards = mutableStateListOf<Card>()
    var run = 0
    var loading = false
    var focused = false
    var seenSports = -1L
}

/** One place in the grid: a day heading across the whole width, or a card. */
private sealed interface Slot {
    val key: String
    data class Heading(val label: String) : Slot { override val key get() = "h:$label" }
    data class Item(val card: Card, val index: Int) : Slot { override val key get() = card.id }
}

private const val SPORTS_PAGE = 150

/**
 * Sports: the provider's sports replays, latest games first under the day they were played, with
 * the leagues on the left and the Live TV categories about sport under them. Opening it fetches
 * the latest replays when the list is more than an hour old.
 */
@Composable
fun SportsScreen(graph: Graph, nav: Nav, key: String, memory: FocusMemory) {
    val model = rememberModel(nav, key) { SportsModel() }
    val scope = rememberCoroutineScope()
    val version by graph.repo.version.collectAsState()
    val sportsVersion by graph.loader.sportsVersion.collectAsState()
    val busy by graph.loader.sportsBusy.collectAsState()
    val grid = rememberLazyGridState()
    val firstCard = remember { FocusRequester() }
    val context = LocalContext.current
    val category = model.categories.getOrNull(model.selected)
    val live = category?.live == true

    suspend fun load(reset: Boolean) {
        val c = model.categories.getOrNull(model.selected) ?: return
        if (reset) { model.run++; model.loading = false }
        if (model.loading) return
        model.loading = true
        val run = model.run
        val offset = if (reset) 0 else model.cards.size
        val page = graph.repo.list(if (c.live) CardKind.LIVE else CardKind.SPORT, c.filter, model.sort, offset, SPORTS_PAGE)
        if (run != model.run) return
        if (reset) { model.cards.clear(); grid.scrollToItem(0) }
        val have = model.cards.mapTo(HashSet()) { it.id }
        model.cards.addAll(page.cards.filter { it.id !in have })
        model.total = page.total
        model.loading = false
    }

    suspend fun loadCategories() {
        val label = model.categories.getOrNull(model.selected)?.label
        val list = graph.repo.sportsCategories()
        model.categories = list
        model.selected = list.indexOfFirst { it.label == label }.takeIf { it >= 0 } ?: 0
        val (count, note) = graph.repo.sportsStatus()
        model.replays = count
        model.note = note
    }

    LaunchedEffect(Unit) { graph.refreshSportsIfStale() }
    // Categories and the first page; again whenever the replays were fetched anew.
    LaunchedEffect(sportsVersion) {
        if (model.categories.isNotEmpty() && model.seenSports == sportsVersion) return@LaunchedEffect
        model.seenSports = sportsVersion
        loadCategories()
        load(true)
    }
    // Favourites or progress changed: refresh what is loaded in place, without reordering under the focus.
    LaunchedEffect(version) {
        val c = model.categories.getOrNull(model.selected) ?: return@LaunchedEffect
        if (model.cards.isEmpty()) return@LaunchedEffect
        val fresh = graph.repo.list(if (c.live) CardKind.LIVE else CardKind.SPORT, c.filter, model.sort, 0, model.cards.size).cards.associateBy { it.id }
        for (i in model.cards.indices) fresh[model.cards[i].id]?.let { if (it != model.cards[i]) model.cards[i] = it }
    }
    // A failed fetch leaves a note; read it once the fetch is over.
    LaunchedEffect(busy) {
        if (!busy && model.categories.isNotEmpty()) {
            val (count, note) = graph.repo.sportsStatus()
            model.replays = count
            model.note = note
        }
    }
    LaunchedEffect(grid) {
        snapshotFlow { grid.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }.distinctUntilChanged().collect { last ->
            if (last > model.cards.size - 40 && model.cards.size < model.total) load(false)
        }
    }
    LaunchedEffect(model.cards.isNotEmpty()) {
        if (model.cards.isNotEmpty() && !model.focused && !memory.restore) {
            model.focused = true
            runCatching { firstCard.requestFocus() }
        }
    }

    // Day headings when sorted by day: past days, then "More replays" (no date), then "Coming up".
    // A list with no dates at all gets no headings.
    val slots by remember {
        derivedStateOf {
            val byDay = model.sort == Sort.YEAR && model.categories.getOrNull(model.selected)?.live != true
            val out = ArrayList<Slot>(model.cards.size + 16)
            val today = Sports.today()
            var last: String? = null
            model.cards.forEachIndexed { i, c ->
                if (byDay) {
                    val label = when {
                        c.day == 0L -> "More replays"
                        Sports.upcoming(c.day) -> "Coming up"
                        else -> Sports.dayLabel(c.day, today, long = true)
                    }
                    if (label != last && !(c.day == 0L && last == null)) out += Slot.Heading(label)
                    last = label
                }
                out += Slot.Item(c, i)
            }
            out
        }
    }

    val toggle: (Card) -> Unit = { c ->
        scope.launch {
            val on = graph.repo.toggleFavourite(c.id)
            Toast.makeText(context, if (on) "Added to favourites" else "Removed from favourites", Toast.LENGTH_SHORT).show()
        }
    }

    Row(Modifier.fillMaxSize().padding(start = ContentStart - 8.dp)) {
        Column(Modifier.width(210.dp).fillMaxHeight().padding(top = 28.dp, end = 12.dp)) {
            Text("Sports", fontSize = 28.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 12.dp))
            Dim(
                if (model.replays >= 0) NumberFormat.getIntegerInstance().format(model.replays) + " replays" else " ",
                Modifier.padding(start = 12.dp, top = 2.dp, bottom = 12.dp),
            )
            LazyColumn(
                Modifier.fillMaxSize().focusRestorer(),
                contentPadding = PaddingValues(bottom = 40.dp, top = 4.dp, start = 4.dp, end = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                itemsIndexed(model.categories, key = { i, c -> "$i:${c.label}" }) { i, c ->
                    if (c.heading.isNotEmpty()) {
                        Text(c.heading.uppercase(), fontSize = 11.sp, color = Pal.dim, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp, modifier = Modifier.padding(start = 12.dp, top = 16.dp, bottom = 6.dp))
                    }
                    ListButton(onClick = {
                        model.selected = i
                        scope.launch { load(true) }
                    }, selected = i == model.selected) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(c.label, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                            if (c.count >= 0) Text(NumberFormat.getIntegerInstance().format(c.count), fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
        }
        Column(Modifier.weight(1f).fillMaxHeight()) {
            Row(Modifier.fillMaxWidth().padding(top = 24.dp, end = 40.dp, start = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(category?.label.orEmpty(), fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    when {
                        busy && model.replays > 0 -> Dim("Checking for new replays…", size = 12)
                        live -> Dim("Live channels", size = 12)
                    }
                }
                if (!live) {
                    val label = SPORT_SORTS.firstOrNull { it.first == model.sort }?.second ?: SPORT_SORTS[0].second
                    PillButton("Sort: $label", {
                        val i = SPORT_SORTS.indexOfFirst { it.first == model.sort }
                        model.sort = SPORT_SORTS[(i + 1) % SPORT_SORTS.size].first
                        scope.launch { load(true) }
                    }, icon = Icons.AutoMirrored.Filled.Sort)
                }
            }
            if (model.total == 0) {
                val f = category?.filter
                val text = when {
                    f?.favourites == true -> "Hold OK on a replay to add it to favourites."
                    f != null && f.group.isNotEmpty() -> "Nothing here yet."
                    busy -> "Looking for the latest sports replays…"
                    else -> listOf(
                        "No sports replays yet. Your provider may not publish a list of them, or it could not be loaded.",
                        model.note,
                        if (model.categories.any { it.live }) "Live sports channels are on the left." else "",
                    ).filter { it.isNotEmpty() }.joinToString(" ")
                }
                Box(Modifier.fillMaxWidth().padding(start = 12.dp, top = 20.dp, end = 40.dp)) { Dim(text) }
            }
            LazyVerticalGrid(
                state = grid,
                columns = GridCells.Adaptive(if (live) 164.dp else 204.dp),
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 12.dp, end = 40.dp, top = 14.dp, bottom = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
                verticalArrangement = Arrangement.spacedBy(20.dp),
            ) {
                items(slots, key = { it.key }, span = { if (it is Slot.Heading) GridItemSpan(maxLineSpan) else GridItemSpan(1) }) { slot ->
                    when (slot) {
                        is Slot.Heading -> Text(slot.label, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 6.dp))
                        is Slot.Item -> {
                            val c = slot.card
                            val first = if (slot.index == 0) Modifier.focusRequester(firstCard) else Modifier
                            if (live) ChannelCard(c, { nav.open(c) }, Modifier.fillMaxWidth(), width = 164.dp, memory = memory, onLongClick = { toggle(c) }, surfaceModifier = first)
                            else SportCard(c, { nav.open(c) }, Modifier.fillMaxWidth(), width = 204.dp, memory = memory, onLongClick = { toggle(c) }, surfaceModifier = first)
                        }
                    }
                }
            }
        }
    }
}
