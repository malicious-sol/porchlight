@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalComposeUiApi::class)

package app.porchlight.tv.ui

import android.widget.Toast
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Sort
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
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
import app.porchlight.tv.Graph
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.CardKind
import app.porchlight.tv.data.Category
import app.porchlight.tv.data.Sort
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch
import java.text.NumberFormat
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import coil3.compose.AsyncImage
import androidx.compose.ui.focus.onFocusChanged

class BrowseModel(val kind: CardKind) {
    var categories by mutableStateOf<List<Category>>(emptyList())
    var selected by mutableIntStateOf(0)
    var sort by mutableStateOf(if (kind == CardKind.SHOW) Sort.AZ else Sort.YEAR)
    var total by mutableIntStateOf(-1)
    val cards = mutableStateListOf<Card>()
    var run = 0
    var loading = false
    var focused = false
    /** The title shown in the preview at the top: the focused one. */
    var previewId by mutableStateOf("")
}

private const val PAGE = 120

@Composable
fun BrowseScreen(graph: Graph, nav: Nav, key: String, memory: FocusMemory, kind: CardKind) {
    val model = rememberModel(nav, key) { BrowseModel(kind) }
    val scope = rememberCoroutineScope()
    val version by graph.repo.version.collectAsState()
    val grid = rememberLazyGridState()
    val firstCard = remember { FocusRequester() }
    val context = LocalContext.current
    val title = when (kind) { CardKind.MOVIE -> "Movies"; CardKind.SHOW -> "Shows"; else -> "Live TV" }

    suspend fun load(reset: Boolean) {
        val filter = model.categories.getOrNull(model.selected)?.filter ?: return
        if (reset) { model.run++; model.loading = false }
        if (model.loading) return
        model.loading = true
        val run = model.run
        val offset = if (reset) 0 else model.cards.size
        val page = graph.repo.list(kind, filter, model.sort, offset, PAGE)
        if (run != model.run) return
        if (reset) { model.cards.clear(); grid.scrollToItem(0) }
        val have = model.cards.mapTo(HashSet()) { it.id }
        model.cards.addAll(page.cards.filter { it.id !in have })
        model.total = page.total
        model.loading = false
        graph.wantDetails(page.cards)
    }

    // Categories, then the first page.
    LaunchedEffect(Unit) {
        if (model.categories.isEmpty()) {
            model.categories = graph.repo.categories(kind)
            load(true)
        }
    }
    // New TMDB details: refresh what is loaded in place, without reordering under the focus.
    LaunchedEffect(version) {
        if (model.cards.isEmpty()) return@LaunchedEffect
        val filter = model.categories.getOrNull(model.selected)?.filter ?: return@LaunchedEffect
        val fresh = graph.repo.list(kind, filter, model.sort, 0, model.cards.size).cards.associateBy { it.id }
        for (i in model.cards.indices) fresh[model.cards[i].id]?.let { if (it != model.cards[i]) model.cards[i] = it }
        if (kind != CardKind.LIVE && model.categories.size <= 2) model.categories = graph.repo.categories(kind)
    }
    // More cards as the focus nears the end of what is loaded.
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

    val toggle: (Card) -> Unit = { c ->
        scope.launch {
            val on = graph.repo.toggleFavourite(c.id)
            Toast.makeText(context, if (on) "Added to favourites" else "Removed from favourites", Toast.LENGTH_SHORT).show()
        }
    }

    Row(Modifier.fillMaxSize().padding(start = ContentStart - 8.dp)) {
        Column(Modifier.width(210.dp).fillMaxHeight().padding(top = 28.dp, end = 12.dp)) {
            Text(title, fontSize = 28.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 12.dp))
            Dim(if (model.total >= 0) NumberFormat.getIntegerInstance().format(model.total) else " ", Modifier.padding(start = 12.dp, top = 2.dp, bottom = 12.dp))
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
            val sortButton: @Composable () -> Unit = {
                PillButton("Sort: ${model.sort.label}", {
                    model.sort = Sort.entries[(model.sort.ordinal + 1) % Sort.entries.size]
                    scope.launch { load(true) }
                }, icon = Icons.AutoMirrored.Filled.Sort)
            }
            if (kind == CardKind.LIVE) {
                Row(Modifier.fillMaxWidth().padding(top = 24.dp, end = 40.dp, start = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(model.categories.getOrNull(model.selected)?.label.orEmpty(), fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                }
            } else {
                // The focused title's picture and description, so you can read about it before opening it.
                val shown = remember(model.previewId, model.cards.size, version) {
                    model.cards.firstOrNull { it.id == model.previewId } ?: model.cards.firstOrNull()
                }
                Preview(shown, sortButton)
            }
            if (model.total == 0) {
                Box(Modifier.fillMaxSize().padding(start = 12.dp, top = 20.dp)) {
                    Dim(if (model.categories.getOrNull(model.selected)?.filter?.favourites == true) "Hold OK on anything to add it to favourites." else "Nothing here yet.")
                }
            }
            LazyVerticalGrid(
                state = grid,
                columns = GridCells.Adaptive(if (kind == CardKind.LIVE) 164.dp else 104.dp),
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 12.dp, end = 40.dp, top = if (kind == CardKind.LIVE) 14.dp else 6.dp, bottom = 48.dp),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
                verticalArrangement = Arrangement.spacedBy(22.dp),
            ) {
                itemsIndexed(model.cards, key = { _, c -> c.id }) { i, c ->
                    val first = if (i == 0) Modifier.focusRequester(firstCard) else Modifier
                    if (kind == CardKind.LIVE) ChannelCard(c, { nav.open(c) }, Modifier.fillMaxWidth(), width = 164.dp, memory = memory, onLongClick = { toggle(c) }, surfaceModifier = first)
                    else PosterCard(
                        c, { nav.open(c) }, Modifier.fillMaxWidth(), width = 104.dp, memory = memory, onLongClick = { toggle(c) },
                        surfaceModifier = first.onFocusChanged { if (it.isFocused) model.previewId = c.id },
                    )
                }
            }
        }
    }
}

/** The top of Movies and Shows: the focused title's backdrop, details and description. */
@Composable
private fun Preview(card: Card?, sortButton: @Composable () -> Unit) {
    Box(Modifier.fillMaxWidth().height(176.dp)) {
        Crossfade(targetState = card?.backdrop.orEmpty(), animationSpec = tween(400), label = "preview", modifier = Modifier.fillMaxHeight().fillMaxWidth(0.66f).align(Alignment.TopEnd)) { url ->
            if (url.isNotEmpty()) AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize())
        }
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0.3f to Pal.bg, 0.62f to Pal.bg.copy(alpha = 0.7f), 1f to Color.Transparent)))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.55f to Color.Transparent, 1f to Pal.bg)))
        Column(Modifier.padding(start = 12.dp, top = 24.dp, end = 40.dp).width(430.dp)) {
            if (card != null) {
                Text(card.title, fontSize = 24.sp, lineHeight = 28.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (card.facts.isNotEmpty()) Text(card.facts, fontSize = 13.sp, color = Pal.dim, maxLines = 1, modifier = Modifier.padding(top = 4.dp))
                Text(
                    card.overview.ifEmpty { if (card.lookup.isNotEmpty()) "Looking up details..." else "" },
                    fontSize = 14.sp, lineHeight = 20.sp, color = Pal.text.copy(alpha = 0.9f), maxLines = 4, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        }
        Box(Modifier.align(Alignment.TopEnd).padding(top = 20.dp, end = 40.dp)) { sortButton() }
    }
}

