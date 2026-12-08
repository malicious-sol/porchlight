@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalComposeUiApi::class)

package app.porchlight.tv.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Replay
import androidx.compose.runtime.Composable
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
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Text
import app.porchlight.tv.Graph
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.ShowDetails
import coil3.compose.AsyncImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
private fun Backdrop(url: String, modifier: Modifier = Modifier) {
    Box(modifier) {
        if (url.isNotEmpty()) AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopEnd, modifier = Modifier.fillMaxSize())
        Box(Modifier.fillMaxSize().background(Brush.horizontalGradient(0f to Pal.bg, 0.45f to Pal.bg.copy(alpha = 0.88f), 0.85f to Color.Transparent)))
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.5f to Color.Transparent, 1f to Pal.bg)))
    }
}

@Composable
private fun TitleBlock(card: Card, maxOverviewLines: Int) {
    Text(card.title, fontSize = 34.sp, lineHeight = 38.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
    Spacer(Modifier.height(8.dp))
    if (card.facts.isNotEmpty()) Text(card.facts, fontSize = 14.sp, color = Pal.dim, maxLines = 1)
    if (card.overview.isNotEmpty()) {
        Spacer(Modifier.height(10.dp))
        Text(card.overview, fontSize = 15.sp, lineHeight = 22.sp, color = Pal.text.copy(alpha = 0.92f), maxLines = maxOverviewLines, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun PosterArt(card: Card) {
    Box(Modifier.width(190.dp).aspectRatio(2f / 3f).clip(RoundedCornerShape(12.dp))) {
        Picture(card.poster, card.title, Modifier.fillMaxSize(), initialsSize = 40)
    }
}

@Composable
fun MovieScreen(graph: Graph, nav: Nav, id: String) {
    val version by graph.repo.version.collectAsState()
    var data by remember { mutableStateOf<Pair<Card, Boolean>?>(null) }
    val play = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(version) {
        data = graph.repo.movie(id)
        data?.first?.let { graph.wantDetails(listOf(it)) }
    }
    val (card, fav) = data ?: return
    LaunchedEffect(Unit) { delay(30); runCatching { play.requestFocus() } }

    Box(Modifier.fillMaxSize()) {
        Backdrop(card.backdrop, Modifier.fillMaxSize())
        Row(Modifier.padding(start = 64.dp, top = 56.dp, end = 64.dp), horizontalArrangement = Arrangement.spacedBy(36.dp)) {
            PosterArt(card)
            Column(Modifier.width(500.dp)) {
                TitleBlock(card, 7)
                Spacer(Modifier.height(22.dp))
                if (card.progress > 0f) {
                    Box(Modifier.width(260.dp).clip(RoundedCornerShape(2.dp))) { ProgressLine(card.progress) }
                    Spacer(Modifier.height(14.dp))
                }
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    PillButton(if (card.progress > 0f) "Resume" else "Play", { nav.push(Screen.Player(card.id)) }, Modifier.focusRequester(play), icon = Icons.Filled.PlayArrow, primary = true)
                    if (card.progress > 0f) PillButton("From the start", {
                        scope.launch {
                            graph.repo.dismiss(card)
                            nav.push(Screen.Player(card.id))
                        }
                    }, icon = Icons.Filled.Replay)
                    PillButton(if (fav) "In favourites" else "Add to favourites", {
                        scope.launch { graph.repo.toggleFavourite(card.id) }
                    }, icon = if (fav) Icons.Filled.Check else Icons.Filled.Add)
                }
            }
        }
    }
}

@Composable
fun ShowScreen(graph: Graph, nav: Nav, key: String, memory: FocusMemory, id: String) {
    val version by graph.repo.version.collectAsState()
    var data by remember { mutableStateOf<ShowDetails?>(null) }
    var resume by remember { mutableStateOf<Card?>(null) }
    var started by remember { mutableStateOf(false) }
    var season by rememberSaveable { mutableIntStateOf(-1) }
    val play = remember { FocusRequester() }
    val scope = rememberCoroutineScope()
    LaunchedEffect(version) {
        val d = graph.repo.show(id)
        data = d
        if (d != null) {
            resume = graph.repo.resumeTarget(d)
            started = graph.repo.hasProgress(id)
            if (season < 0) season = resume?.season ?: d.episodes.firstOrNull()?.season ?: 1
            graph.wantDetails(listOf(d.show))
        }
    }
    val d = data ?: return
    LaunchedEffect(Unit) {
        delay(30)
        if (!memory.restore) runCatching { play.requestFocus() }
    }
    val seasons = d.episodes.map { it.season }.distinct()
    val episodes = d.episodes.filter { it.season == season }

    Box(Modifier.fillMaxSize()) {
        Backdrop(d.show.backdrop, Modifier.fillMaxWidth().height(400.dp))
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 48.dp)) {
            item(key = "head") {
                Row(Modifier.padding(start = 64.dp, top = 48.dp, end = 64.dp, bottom = 24.dp), horizontalArrangement = Arrangement.spacedBy(36.dp)) {
                    PosterArt(d.show)
                    Column(Modifier.width(520.dp)) {
                        TitleBlock(d.show, 5)
                        Spacer(Modifier.height(22.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            val r = resume
                            PillButton(
                                if (r == null) "Play" else if (started) "Resume ${r.code}" else "Play ${r.code}",
                                { r?.let { nav.push(Screen.Player(it.id)) } },
                                Modifier.focusRequester(play), icon = Icons.Filled.PlayArrow, primary = true, enabled = r != null,
                            )
                            PillButton(if (d.fav) "In favourites" else "Add to favourites", {
                                scope.launch { graph.repo.toggleFavourite(d.show.id) }
                            }, icon = if (d.fav) Icons.Filled.Check else Icons.Filled.Add)
                        }
                    }
                }
            }
            if (seasons.size > 1) item(key = "seasons") {
                LazyRow(
                    Modifier.fillMaxWidth().focusRestorer(),
                    contentPadding = PaddingValues(start = 60.dp, end = 48.dp, bottom = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(seasons) { s ->
                        ListButton(onClick = { season = s }, modifier = Modifier.width(120.dp), selected = s == season) {
                            Text("Season $s", fontSize = 14.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp))
                        }
                    }
                }
            } else item(key = "seasons") {
                Text("Season ${seasons.firstOrNull() ?: 1}", fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = 64.dp, bottom = 10.dp))
            }
            items(episodes, key = { it.id }) { e ->
                ListButton(
                    onClick = { nav.push(Screen.Player(e.id)) },
                    modifier = Modifier.padding(start = 56.dp, end = 64.dp, bottom = 4.dp).remembered(memory, e.id),
                ) {
                    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(if (e.episode > 0) "E${e.episode}" else "▶", fontSize = 15.sp, fontWeight = FontWeight.Bold, modifier = Modifier.width(56.dp))
                        Text(e.name, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        if (e.progress > 0f) Box(Modifier.width(120.dp).padding(start = 16.dp).clip(RoundedCornerShape(2.dp))) { ProgressLine(e.progress) }
                    }
                }
            }
        }
    }
}
