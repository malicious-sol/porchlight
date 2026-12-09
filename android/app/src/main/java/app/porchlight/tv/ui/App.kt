@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalComposeUiApi::class)

package app.porchlight.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.material.icons.filled.Movie
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.SportsBasketball
import androidx.compose.material.icons.filled.Tv
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Icon
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import app.porchlight.tv.Graph
import app.porchlight.tv.People
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.CardKind
import androidx.activity.compose.LocalOnBackPressedDispatcherOwner
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.window.Dialog
import androidx.compose.material.icons.filled.Close

enum class Tab(val label: String, val icon: ImageVector) {
    SEARCH("Search", Icons.Filled.Search),
    HOME("Home", Icons.Filled.Home),
    MOVIES("Movies", Icons.Filled.Movie),
    SHOWS("Shows", Icons.Filled.Tv),
    SPORTS("Sports", Icons.Filled.SportsBasketball),
    LIVE("Live TV", Icons.Filled.LiveTv),
    SETTINGS("Settings", Icons.Filled.Settings),
}

sealed interface Screen {
    data class Top(val tab: Tab) : Screen
    data class Movie(val id: String) : Screen
    data class Show(val id: String) : Screen
    data class Player(val id: String) : Screen
}

/** The back stack. Each entry keeps its scroll positions, models and focused card while covered. */
class Nav(private val holder: SaveableStateHolder) {
    val stack = mutableStateListOf<Screen>(Screen.Top(Tab.HOME))
    private val memories = HashMap<String, FocusMemory>()
    val models = HashMap<String, Any>()
    val top: Screen get() = stack.last()
    fun keyAt(i: Int) = "$i:${stack[i]}"
    val topKey: String get() = keyAt(stack.lastIndex)

    fun memory(key: String) = memories.getOrPut(key) { FocusMemory() }

    private fun drop(from: Int) {
        for (i in stack.lastIndex downTo from) {
            val k = keyAt(i)
            holder.removeState(k)
            memories.remove(k)
            models.remove(k)
            stack.removeAt(i)
        }
    }

    fun go(tab: Tab) {
        if (stack.size == 1 && stack[0] == Screen.Top(tab)) return
        drop(0)
        stack.add(Screen.Top(tab))
    }

    fun push(s: Screen) { stack.add(s) }

    /** Replaces the top entry, e.g. the player moving on to the next episode. */
    fun replace(s: Screen) { drop(stack.lastIndex); stack.add(s) }

    fun back(): Boolean {
        if (stack.size > 1) {
            drop(stack.lastIndex)
            memories[topKey]?.restore = true
            return true
        }
        if (top != Screen.Top(Tab.HOME)) { go(Tab.HOME); return true }
        return false
    }

    fun open(card: Card) {
        when (card.kind) {
            CardKind.MOVIE -> push(Screen.Movie(card.id))
            CardKind.SHOW -> push(Screen.Show(card.id))
            CardKind.EPISODE, CardKind.LIVE, CardKind.SPORT -> push(Screen.Player(card.id))
        }
    }
}

@Suppress("UNCHECKED_CAST")
@Composable
fun <T : Any> rememberModel(nav: Nav, key: String, make: () -> T): T = remember(key) { nav.models.getOrPut(key, make) as T }

@Composable
fun AppRoot(graph: Graph, onExit: () -> Unit) {
    val config by graph.configs.config.collectAsState()
    val holder = rememberSaveableStateHolder()
    val nav = remember { Nav(holder) }

    if (config == null) {
        Box(Modifier.fillMaxSize().background(Pal.bg).backGoesBack()) { SettingsScreen(graph, welcome = true) }
        return
    }

    // With two or more profiles, ask who's watching once each time Porchlight starts.
    val people by graph.people.collectAsState()
    val chosen by graph.chosen.collectAsState()
    val p = people
    if (p == null) {
        Box(Modifier.fillMaxSize().background(Pal.bg))
        return
    }
    if (p.list.size >= 2 && !chosen) {
        BackHandler { onExit() }
        Box(Modifier.fillMaxSize().background(Pal.bg).backGoesBack()) {
            WhoIsWatching(p, onPick = { id -> graph.scope.launch { graph.switchProfile(id) } })
        }
        return
    }

    // Back on Home asks before closing Porchlight.
    var askExit by remember { mutableStateOf(false) }
    BackHandler { if (!nav.back()) askExit = true }
    if (askExit) ExitPrompt(onStay = { askExit = false }, onExit = onExit)
    val top = nav.top
    val key = nav.topKey
    // The page is one focus group that remembers what had focus, so Right from the side menu can
    // go straight back to it. (The page starts under the menu, so Right alone wouldn't find it.)
    val page = remember { FocusRequester() }
    Box(Modifier.fillMaxSize().background(Pal.bg).backGoesBack()) {
        Box(Modifier.fillMaxSize().focusRequester(page).focusRestorer().focusGroup()) {
        holder.SaveableStateProvider(key) {
            val memory = nav.memory(key)
            when (top) {
                is Screen.Top -> when (top.tab) {
                    Tab.HOME -> HomeScreen(graph, nav, key, memory, onExit)
                    Tab.MOVIES -> BrowseScreen(graph, nav, key, memory, CardKind.MOVIE)
                    Tab.SHOWS -> BrowseScreen(graph, nav, key, memory, CardKind.SHOW)
                    Tab.SPORTS -> SportsScreen(graph, nav, key, memory)
                    Tab.LIVE -> BrowseScreen(graph, nav, key, memory, CardKind.LIVE)
                    Tab.SEARCH -> SearchScreen(graph, nav, key, memory)
                    Tab.SETTINGS -> SettingsScreen(graph, welcome = false)
                }
                is Screen.Movie -> MovieScreen(graph, nav, top.id)
                is Screen.Show -> ShowScreen(graph, nav, key, memory, top.id)
                is Screen.Player -> PlayerScreen(graph, nav, top.id)
            }
        }
        }
        if (top is Screen.Top) Rail(top.tab, onSelect = { nav.go(it) }, page = page, modifier = Modifier.align(Alignment.CenterStart))
    }
}

/** "Close Porchlight?" with Stay focused, so a stray Back and OK don't close it. */
@Composable
private fun ExitPrompt(onStay: () -> Unit, onExit: () -> Unit) {
    val stay = remember { FocusRequester() }
    LaunchedEffect(Unit) { delay(60); runCatching { stay.requestFocus() } }
    Dialog(onDismissRequest = onStay) {
        Column(
            Modifier.background(Pal.raise, RoundedCornerShape(20.dp)).padding(horizontal = 36.dp, vertical = 28.dp)
                .onPreviewKeyEvent { e ->
                    if (e.key != Key.Back) false
                    else { if (e.type == KeyEventType.KeyUp) onStay(); true }
                },
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Lamp(12.dp)
                Spacer(Modifier.width(10.dp))
                Text("Close Porchlight?", fontSize = 24.sp, fontWeight = FontWeight.Bold)
            }
            Spacer(Modifier.height(22.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.focusGroup()) {
                PillButton("Stay", onStay, Modifier.focusRequester(stay))
                PillButton("Close", onExit, icon = Icons.Filled.Close)
            }
        }
    }
}

/**
 * Compose spends a Back press on moving focus out of the focused group when the page doesn't
 * take it first, so Back sometimes needed two presses. This sends every Back press straight to
 * the page's back handlers instead.
 */
@Composable
private fun Modifier.backGoesBack(): Modifier {
    val dispatcher = LocalOnBackPressedDispatcherOwner.current?.onBackPressedDispatcher ?: return this
    return onPreviewKeyEvent { e ->
        if (e.key != Key.Back) false
        else {
            if (e.type == KeyEventType.KeyUp && !e.nativeKeyEvent.isCanceled) dispatcher.onBackPressed()
            true
        }
    }
}

private val FACES = listOf(0xFFF2A93B, 0xFF7CC4A4, 0xFFE98A7A, 0xFF8FB3F0, 0xFFC9A2E6, 0xFFE6CF74, 0xFF7FCFD9, 0xFFF0A3C4)

/** The same colour as on the desktop for the same name. */
fun faceColour(name: String): Color {
    var h = 7L
    var i = 0
    while (i < name.length) {
        val c = name[i]
        h = (h * 31 + c.code) and 0xFFFFFFFFL
        i += if (c.isHighSurrogate() && i + 1 < name.length && name[i + 1].isLowSurrogate()) 2 else 1
    }
    return Color(FACES[(h % FACES.size).toInt()])
}

@Composable
fun Face(name: String, size: Dp) {
    Box(Modifier.size(size).background(faceColour(name), CircleShape), contentAlignment = Alignment.Center) {
        Text(name.trim().take(1).uppercase().ifEmpty { "?" }, color = Pal.onAccent, fontSize = (size.value * 0.42f).sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun WhoIsWatching(people: People, onPick: (String) -> Unit) {
    val first = remember { FocusRequester() }
    LaunchedEffect(Unit) { delay(60); runCatching { first.requestFocus() } }
    Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Lamp(14.dp)
            Spacer(Modifier.width(12.dp))
            Text("Who's watching?", fontSize = 34.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(36.dp))
        Column(verticalArrangement = Arrangement.spacedBy(18.dp), horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.focusGroup()) {
            for (row in people.list.chunked(4)) {
                Row(horizontalArrangement = Arrangement.spacedBy(24.dp)) {
                    for (pr in row) {
                        Surface(
                            onClick = { onPick(pr.id) },
                            modifier = Modifier.width(150.dp).then(if (pr.id == people.current) Modifier.focusRequester(first) else Modifier),
                            shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(16.dp)),
                            colors = ClickableSurfaceDefaults.colors(
                                containerColor = Color.Transparent,
                                contentColor = Pal.dim,
                                focusedContainerColor = Pal.raise,
                                focusedContentColor = Pal.text,
                                pressedContainerColor = Pal.accent,
                                pressedContentColor = Pal.onAccent,
                            ),
                            scale = ClickableSurfaceDefaults.scale(focusedScale = 1.08f),
                        ) {
                            Column(Modifier.fillMaxWidth().padding(vertical = 18.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                                Face(pr.name, 88.dp)
                                Spacer(Modifier.height(12.dp))
                                Text(pr.name, fontSize = 18.sp, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
        }
    }
}

/** The side menu: icons only, opening out with labels while it has focus. */
@Composable
fun Rail(current: Tab, onSelect: (Tab) -> Unit, page: FocusRequester, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    val width by animateDpAsState(if (open) 220.dp else 68.dp, label = "rail")
    val fade = if (open) Brush.horizontalGradient(0f to Pal.bg, 0.75f to Pal.bg.copy(alpha = 0.97f), 1f to Pal.bg.copy(alpha = 0.0f))
    else Brush.horizontalGradient(0f to Pal.bg.copy(alpha = 0.85f), 1f to Color.Transparent)
    // Coming into the menu lands on the page you are on; after that it remembers where you were.
    val requesters = remember { Tab.entries.associateWith { FocusRequester() } }
    Box(modifier.fillMaxHeight().width(width + if (open) 40.dp else 0.dp).background(fade).onFocusChanged { open = it.hasFocus }) {
        Column(
            Modifier.fillMaxHeight().width(width).padding(vertical = 22.dp, horizontal = 12.dp).focusRestorer(requesters.getValue(current)).focusGroup(),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(Modifier.height(40.dp).padding(start = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Lamp(10.dp)
                if (open) Text("Porchlight", fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 6.dp))
            }
            Spacer(Modifier.height(16.dp))
            for (tab in Tab.entries.filter { it != Tab.SETTINGS }) RailItem(tab, tab == current, open, requesters.getValue(tab), page) { onSelect(tab) }
            Spacer(Modifier.weight(1f))
            RailItem(Tab.SETTINGS, current == Tab.SETTINGS, open, requesters.getValue(Tab.SETTINGS), page) { onSelect(Tab.SETTINGS) }
        }
    }
}

@Composable
private fun RailItem(tab: Tab, selected: Boolean, open: Boolean, requester: FocusRequester, page: FocusRequester, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().height(44.dp).focusRequester(requester).focusProperties { right = page },
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(22.dp)),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = Color.Transparent,
            contentColor = if (selected) Pal.accent else Pal.dim,
            focusedContainerColor = Pal.text,
            focusedContentColor = Pal.onAccent,
            pressedContainerColor = Pal.accent,
            pressedContentColor = Pal.onAccent,
        ),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.04f),
    ) {
        Row(Modifier.fillMaxSize().padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(tab.icon, contentDescription = tab.label, modifier = Modifier.size(22.dp))
            if (open) Text(tab.label, fontSize = 15.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, modifier = Modifier.padding(start = 14.dp), maxLines = 1)
        }
    }
}
