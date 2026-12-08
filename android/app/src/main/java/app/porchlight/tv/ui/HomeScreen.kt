@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalFoundationApi::class)

package app.porchlight.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Text
import app.porchlight.tv.Graph
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.CardKind
import app.porchlight.tv.data.Home
import coil3.compose.AsyncImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class HomeModel {
    var data by mutableStateOf<Home?>(null)
    var focused = false
}

/** Asks for the cards on screen that have no TMDB details yet to be looked up first. */
fun Graph.wantDetails(cards: List<Card>) {
    val list = cards.filter { it.lookup.isNotEmpty() }.map { (if (it.kind == CardKind.SHOW) "tv" else "movie") to it.lookup }
    if (list.isNotEmpty()) meta.want(list, onScreen = true)
}

/** What a card's Play button does: movies and episodes play, shows play where you left off. */
fun playCard(graph: Graph, nav: Nav, card: Card) {
    when (card.kind) {
        CardKind.SHOW -> graph.scope.launch {
            val show = graph.repo.show(card.id) ?: return@launch
            graph.repo.resumeTarget(show)?.let { nav.push(Screen.Player(it.id)) }
        }
        else -> nav.push(Screen.Player(card.id))
    }
}

@Composable
fun HomeScreen(graph: Graph, nav: Nav, key: String, memory: FocusMemory, onExit: () -> Unit) {
    val model = rememberModel(nav, key) { HomeModel() }
    val version by graph.repo.version.collectAsState()
    val list = rememberLazyListState()
    val heroFocus = remember { FocusRequester() }
    val scope = rememberCoroutineScope()

    LaunchedEffect(version) {
        val home = graph.repo.home()
        model.data = home
        graph.wantDetails(home.hero + home.continueWatching + home.rows.flatMap { it.second })
    }
    val data = model.data

    // Back from further down the page goes to the top first; at the top it leaves the app.
    BackHandler(enabled = list.firstVisibleItemIndex > 0) {
        scope.launch { list.scrollToItem(0); runCatching { heroFocus.requestFocus() } }
    }

    if (data == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Spinner() }
        return
    }
    // Focus starts on Play; coming back, it returns to the card (or button) that had it.
    LaunchedEffect(data.hero.isNotEmpty()) {
        val back = memory.restore
        memory.restore = back && memory.key != "hero" && memory.key != null
        if (!memory.restore && (!model.focused || back) && data.hero.isNotEmpty()) {
            model.focused = true
            delay(60)
            runCatching { heroFocus.requestFocus() }
        }
    }

    val dismiss: (Card) -> Unit = { c -> scope.launch { graph.repo.dismiss(c) } }
    // TVs scroll whatever has focus to a third of the way down the screen. That suits the rows,
    // but the big picture should stay whole while its buttons have focus, so scroll to the top then.
    val tvSpec = LocalBringIntoViewSpec.current
    val homeSpec = remember(list, tvSpec) {
        object : BringIntoViewSpec {
            override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
                val hero = list.layoutInfo.visibleItemsInfo.firstOrNull { it.index == 0 }
                if (hero != null && offset >= hero.offset && offset + size <= hero.offset + hero.size) return hero.offset.toFloat()
                return tvSpec.calculateScrollDistance(offset, size, containerSize)
            }
        }
    }
    CompositionLocalProvider(LocalBringIntoViewSpec provides homeSpec) {
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = 56.dp),
        verticalArrangement = Arrangement.spacedBy(26.dp),
    ) {
        item(key = "hero") {
            if (data.hero.isNotEmpty()) Hero(graph, nav, data.hero, heroFocus, 372.dp, memory)
            else Column(Modifier.padding(start = ContentStart, top = 40.dp, end = 48.dp)) {
                Text("Home", fontSize = 30.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                val noKey = graph.configs.config.value?.tmdbKey.isNullOrEmpty()
                Dim(
                    if (data.rows.isEmpty() && data.continueWatching.isEmpty()) "Movies and episodes you start, and anything you add to favourites, will show up here."
                    else if (noKey) "Add a free TMDB key in Settings for posters, trending rows and the big picture up here."
                    else "Posters and details are still being looked up."
                )
            }
        }
        // The rows themselves scroll sideways the usual TV way.
        if (data.continueWatching.isNotEmpty()) item(key = "cw") {
            CompositionLocalProvider(LocalBringIntoViewSpec provides tvSpec) {
                CardRow("Continue watching", data.continueWatching, { nav.open(it) }, wide = true, memory = memory, onLongClick = dismiss)
            }
        }
        items(data.rows, key = { it.first }) { (title, cards) ->
            CompositionLocalProvider(LocalBringIntoViewSpec provides tvSpec) {
                CardRow(title, cards, { nav.open(it) }, memory = memory)
            }
        }
    }
    }
}

/** The big picture at the top: rotates through what you were watching and this week's trending titles. */
@Composable
private fun Hero(graph: Graph, nav: Nav, items: List<Card>, focus: FocusRequester, height: Dp, memory: FocusMemory) {
    var index by rememberSaveable { mutableIntStateOf(0) }
    val count = items.size
    val i = index % count
    val item = items[i]
    LaunchedEffect(i, count) {
        if (count > 1) { delay(9_000); index = (i + 1) % count }
    }
    Box(Modifier.fillMaxWidth().height(height)) {
        Crossfade(targetState = item.backdrop, animationSpec = tween(700), label = "backdrop") { url ->
            AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopEnd, modifier = Modifier.fillMaxSize())
        }
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to Pal.bg, 0.38f to Pal.bg.copy(alpha = 0.85f), 0.7f to Color.Transparent)))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.55f to Color.Transparent, 1f to Pal.bg)))
        Column(Modifier.padding(start = ContentStart, top = 54.dp).width(470.dp)) {
            Crossfade(targetState = item, animationSpec = tween(500), label = "text") { c ->
                Column(Modifier.height(186.dp)) {
                    val reason = if (c.kind == CardKind.EPISODE || c.progress > 0f) "CONTINUE WATCHING" else "TRENDING THIS WEEK"
                    Text(reason, fontSize = 12.sp, color = Pal.accent, fontWeight = FontWeight.Bold, letterSpacing = 1.5.sp)
                    Spacer(Modifier.height(6.dp))
                    Text(c.title, fontSize = 34.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(8.dp))
                    Text(c.facts, fontSize = 13.sp, color = Pal.dim, maxLines = 1)
                    Spacer(Modifier.height(8.dp))
                    Text(c.overview, fontSize = 14.sp, lineHeight = 20.sp, color = Pal.text.copy(alpha = 0.9f), maxLines = 3, overflow = TextOverflow.Ellipsis)
                }
            }
            Spacer(Modifier.height(14.dp))
            Row(
                Modifier.onFocusChanged { if (it.hasFocus) memory.key = "hero" },
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val play = when {
                    item.kind == CardKind.EPISODE -> "Resume ${item.code}"
                    item.progress > 0f -> "Resume"
                    else -> "Play"
                }
                PillButton(play, { playCard(graph, nav, item) }, Modifier.focusRequester(focus), icon = Icons.Filled.PlayArrow, primary = true)
                PillButton(
                    "More info",
                    {
                        when (item.kind) {
                            CardKind.EPISODE -> nav.push(Screen.Show(item.showId))
                            else -> nav.open(item)
                        }
                    },
                    // Right from the last button moves on to the next title.
                    Modifier.onPreviewKeyEvent {
                        if (it.type == KeyEventType.KeyDown && it.key == Key.DirectionRight && count > 1) { index = (i + 1) % count; true } else false
                    },
                    icon = Icons.Filled.Info,
                )
            }
            Spacer(Modifier.height(18.dp))
            if (count > 1) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(count) { n ->
                    Box(
                        Modifier.size(width = if (n == i) 22.dp else 8.dp, height = 8.dp).clip(if (n == i) RoundedCornerShape(4.dp) else CircleShape)
                            .background(if (n == i) Pal.accent else Pal.dim.copy(alpha = 0.5f))
                    )
                }
            }
        }
    }
}
