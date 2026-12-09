@file:OptIn(ExperimentalTvMaterial3Api::class, ExperimentalComposeUiApi::class)

package app.porchlight.tv.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.tv.material3.Border
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Icon
import androidx.tv.material3.LocalContentColor
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import androidx.tv.material3.darkColorScheme
import app.porchlight.core.Sports
import app.porchlight.core.Titles
import app.porchlight.tv.data.Card
import app.porchlight.tv.data.CardKind
import coil3.compose.AsyncImage

/** The desktop app's colours (src/ui/style.css). */
object Pal {
    val bg = Color(0xFF14120F)
    val panel = Color(0xFF1D1A16)
    val raise = Color(0xFF28241E)
    val line = Color(0xFF35302A)
    val text = Color(0xFFF4EFE6)
    val dim = Color(0xFFA59C8D)
    val accent = Color(0xFFF2A93B)
    val onAccent = Color(0xFF1C1405)
}

/** Left edge of page content, clear of the collapsed side menu. */
val ContentStart = 84.dp

@Composable
fun PorchlightTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Pal.accent, onPrimary = Pal.onAccent,
            background = Pal.bg, onBackground = Pal.text,
            surface = Pal.panel, onSurface = Pal.text,
            surfaceVariant = Pal.raise, onSurfaceVariant = Pal.dim,
            border = Pal.line,
        ),
    ) {
        androidx.compose.runtime.CompositionLocalProvider(LocalContentColor provides Pal.text) { content() }
    }
}

// ---------- buttons ----------

@Composable
fun PillButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    primary: Boolean = false,
    enabled: Boolean = true,
) {
    Surface(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.height(40.dp),
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(20.dp)),
        colors = ClickableSurfaceDefaults.colors(
            // Only the focused button is bright; the main one shows its colour in its text until then.
            containerColor = Pal.raise.copy(alpha = 0.85f),
            contentColor = if (primary) Pal.accent else Pal.text,
            focusedContainerColor = if (primary) Pal.accent else Pal.text,
            focusedContentColor = Pal.onAccent,
            pressedContainerColor = Pal.accent,
            pressedContentColor = Pal.onAccent,
            disabledContainerColor = Pal.raise.copy(alpha = 0.4f),
            disabledContentColor = Pal.dim,
        ),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.06f),
    ) {
        Row(Modifier.fillMaxHeight().padding(horizontal = 18.dp), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
            }
            Text(text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
        }
    }
}

/** A focusable row for lists (settings, categories, episodes). */
@Composable
fun ListButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    content: @Composable () -> Unit,
) {
    Surface(
        onClick = onClick,
        modifier = modifier.fillMaxWidth(),
        shape = ClickableSurfaceDefaults.shape(shape = RoundedCornerShape(10.dp)),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = if (selected) Pal.raise else Color.Transparent,
            contentColor = if (selected) Pal.accent else Pal.text,
            focusedContainerColor = Pal.text,
            focusedContentColor = Pal.onAccent,
            pressedContainerColor = Pal.accent,
            pressedContentColor = Pal.onAccent,
        ),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.02f),
    ) { content() }
}

// ---------- pictures ----------

@Composable
fun Picture(url: String, name: String, modifier: Modifier = Modifier, initialsSize: Int = 26) {
    Box(modifier.background(Pal.raise), contentAlignment = Alignment.Center) {
        Text(Titles.initials(name), color = Pal.dim, fontSize = initialsSize.sp, fontWeight = FontWeight.Bold)
        if (url.isNotEmpty()) {
            AsyncImage(model = url, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
    }
}

@Composable
fun ProgressLine(fraction: Float, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(4.dp).background(Color(0x66000000))) {
        Box(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).height(4.dp).background(Pal.accent))
    }
}

private val cardShape = RoundedCornerShape(10.dp)

private fun cardBorder() = Border(BorderStroke(3.dp, Pal.accent), shape = cardShape)

/** Remembers which card had focus so it gets focus back when the screen returns. */
class FocusMemory {
    var key by mutableStateOf<String?>(null)
    var restore = false
}

@Composable
fun rememberFocusMemory(): FocusMemory = remember { FocusMemory() }

/** Gives focus back to the remembered card (once, when the screen comes back). */
@Composable
fun Modifier.remembered(memory: FocusMemory?, key: String): Modifier {
    if (memory == null) return this
    val requester = remember { FocusRequester() }
    LaunchedEffect(key) {
        if (memory.restore && memory.key == key) {
            memory.restore = false
            runCatching { requester.requestFocus() }
        }
    }
    return this.focusRequester(requester).onFocusChanged { if (it.isFocused) memory.key = key }
}

/** A 2:3 poster with its title underneath. */
@Composable
fun PosterCard(
    card: Card,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 112.dp,
    memory: FocusMemory? = null,
    onLongClick: (() -> Unit)? = null,
    surfaceModifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    Column(modifier.width(width)) {
        Surface(
            onClick = onClick,
            onLongClick = onLongClick,
            modifier = surfaceModifier.fillMaxWidth().aspectRatio(2f / 3f).remembered(memory, card.id).onFocusChanged { focused = it.isFocused },
            shape = ClickableSurfaceDefaults.shape(shape = cardShape),
            colors = ClickableSurfaceDefaults.colors(containerColor = Pal.raise, focusedContainerColor = Pal.raise),
            border = ClickableSurfaceDefaults.border(focusedBorder = cardBorder()),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1.08f),
        ) {
            Picture(card.poster, card.title, Modifier.fillMaxSize())
            if (card.poster.isEmpty()) {
                Text(
                    card.title, color = Pal.text, fontSize = 13.sp, textAlign = TextAlign.Center, maxLines = 3,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.align(Alignment.BottomCenter).padding(8.dp),
                )
            }
            if (card.progress > 0f) ProgressLine(card.progress, Modifier.align(Alignment.BottomCenter))
        }
        Spacer(Modifier.height(8.dp))
        Text(card.title, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = if (focused) Pal.text else Pal.text.copy(alpha = 0.85f))
        Text(card.subtitle, fontSize = 11.sp, maxLines = 1, color = Pal.dim)
    }
}

/** A 16:9 still with the title on it, for Continue watching. */
@Composable
fun WideCard(card: Card, onClick: () -> Unit, modifier: Modifier = Modifier, width: Dp = 236.dp, memory: FocusMemory? = null, onLongClick: (() -> Unit)? = null) {
    Surface(
        onClick = onClick,
        onLongClick = onLongClick,
        modifier = modifier.width(width).aspectRatio(16f / 9f).remembered(memory, "w" + card.id),
        shape = ClickableSurfaceDefaults.shape(shape = cardShape),
        colors = ClickableSurfaceDefaults.colors(containerColor = Pal.raise, focusedContainerColor = Pal.raise),
        border = ClickableSurfaceDefaults.border(focusedBorder = cardBorder()),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.06f),
    ) {
        if (card.kind == CardKind.SPORT) {
            // The tile already names the league and the match-up; the day goes at the bottom.
            SportArt(card, Modifier.fillMaxSize(), showDay = true)
        } else {
            Picture(card.backdrop.ifEmpty { card.poster }, card.title, Modifier.fillMaxSize())
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0.35f to Color.Transparent, 1f to Color(0xE6000000))))
            Column(Modifier.align(Alignment.BottomStart).padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                Text(card.title, fontSize = 15.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, color = Pal.text)
                val sub = if (card.kind == CardKind.EPISODE) card.code else card.subtitle
                if (sub.isNotEmpty()) Text(sub, fontSize = 12.sp, color = Pal.dim, maxLines = 1)
            }
        }
        if (card.progress > 0f) ProgressLine(card.progress, Modifier.align(Alignment.BottomCenter))
    }
}

/**
 * A sports replay's tile, as on the desktop: the league's colour and name, and the match-up. A wide
 * picture from the provider covers it; a logo (narrower pictures) sits faintly behind the text.
 */
@Composable
fun SportArt(card: Card, modifier: Modifier = Modifier, showDay: Boolean = false) {
    val league = card.group.ifEmpty { "Sports" }
    val colours = remember(league) {
        val hue = Sports.hue(league).toFloat()
        listOf(Color.hsl(hue, 0.42f, 0.27f), Color.hsl((hue + 35f) % 360f, 0.32f, 0.12f))
    }
    val sides = remember(card.title) { Sports.sides(card.title) }
    // Null until the picture loads: then true for a logo, false for a picture that fills the tile.
    var logo by remember(card.poster) { mutableStateOf<Boolean?>(null) }
    Box(modifier.background(Brush.linearGradient(colours)), contentAlignment = Alignment.Center) {
        Text(
            league.uppercase(), fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.sp, color = Pal.text.copy(alpha = 0.75f),
            maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.align(Alignment.TopStart).padding(start = 12.dp, top = 9.dp, end = 12.dp).zIndex(1f),
        )
        Column(
            Modifier.padding(start = 12.dp, end = 12.dp, top = 24.dp, bottom = if (showDay) 22.dp else 12.dp).zIndex(1f),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (sides != null) {
                MatchText(sides.first, 2)
                Text(sides.second.uppercase(), fontSize = 10.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.sp, color = Pal.text.copy(alpha = 0.55f), modifier = Modifier.padding(vertical = 2.dp))
                MatchText(sides.third, 2)
            } else {
                MatchText(card.title, 3)
            }
        }
        if (showDay && card.day > 0) {
            Text(
                if (Sports.upcoming(card.day)) "Coming ${Sports.dayLabel(card.day)}" else Sports.dayLabel(card.day),
                fontSize = 11.sp, color = Pal.text.copy(alpha = 0.7f), maxLines = 1,
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp).zIndex(1f),
            )
        }
        if (card.poster.isNotEmpty()) {
            AsyncImage(
                model = card.poster,
                contentDescription = null,
                contentScale = if (logo == true) ContentScale.Fit else ContentScale.Crop,
                onSuccess = { state ->
                    val size = state.painter.intrinsicSize
                    logo = !size.isSpecified || size.width < size.height * 1.4f
                },
                modifier = (if (logo == true) Modifier.fillMaxWidth(0.44f).fillMaxHeight(0.72f) else Modifier.fillMaxSize())
                    .alpha(when (logo) { null -> 0f; true -> 0.16f; false -> 1f })
                    .zIndex(if (logo == true) 0f else 2f),
            )
        }
    }
}

@Composable
private fun MatchText(text: String, lines: Int) {
    Text(text, fontSize = 15.sp, fontWeight = FontWeight.Bold, lineHeight = 18.sp, maxLines = lines, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center, color = Pal.text)
}

/** A sports replay: its 16:9 tile, with the title and "League · day" underneath. */
@Composable
fun SportCard(
    card: Card,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 208.dp,
    memory: FocusMemory? = null,
    onLongClick: (() -> Unit)? = null,
    surfaceModifier: Modifier = Modifier,
) {
    var focused by remember { mutableStateOf(false) }
    Column(modifier.width(width)) {
        Surface(
            onClick = onClick,
            onLongClick = onLongClick,
            modifier = surfaceModifier.fillMaxWidth().aspectRatio(16f / 9f).remembered(memory, card.id).onFocusChanged { focused = it.isFocused },
            shape = ClickableSurfaceDefaults.shape(shape = cardShape),
            colors = ClickableSurfaceDefaults.colors(containerColor = Pal.raise, focusedContainerColor = Pal.raise),
            border = ClickableSurfaceDefaults.border(focusedBorder = cardBorder()),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1.06f),
        ) {
            SportArt(card, Modifier.fillMaxSize())
            if (card.progress > 0f) ProgressLine(card.progress, Modifier.align(Alignment.BottomCenter))
        }
        Spacer(Modifier.height(8.dp))
        Text(card.title, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = if (focused) Pal.text else Pal.text.copy(alpha = 0.85f))
        Text(card.subtitle, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, color = Pal.dim)
    }
}

/** A channel: its logo on a dark tile, the name underneath. */
@Composable
fun ChannelCard(
    card: Card,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 168.dp,
    memory: FocusMemory? = null,
    onLongClick: (() -> Unit)? = null,
    surfaceModifier: Modifier = Modifier,
) {
    Column(modifier.width(width)) {
        Surface(
            onClick = onClick,
            onLongClick = onLongClick,
            modifier = surfaceModifier.fillMaxWidth().aspectRatio(16f / 9f).remembered(memory, card.id),
            shape = ClickableSurfaceDefaults.shape(shape = cardShape),
            colors = ClickableSurfaceDefaults.colors(containerColor = Pal.panel, focusedContainerColor = Pal.raise),
            border = ClickableSurfaceDefaults.border(
                border = Border(BorderStroke(1.dp, Pal.line), shape = cardShape),
                focusedBorder = cardBorder(),
            ),
            scale = ClickableSurfaceDefaults.scale(focusedScale = 1.06f),
        ) {
            Box(Modifier.fillMaxSize().padding(18.dp), contentAlignment = Alignment.Center) {
                Text(Titles.initials(card.name), color = Pal.dim, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                if (card.poster.isNotEmpty()) {
                    AsyncImage(model = card.poster, contentDescription = null, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize().background(Pal.panel))
                }
            }
        }
        Spacer(Modifier.height(6.dp))
        Text(card.name, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
fun AnyCard(card: Card, onClick: () -> Unit, memory: FocusMemory? = null, onLongClick: (() -> Unit)? = null) {
    when (card.kind) {
        CardKind.LIVE -> ChannelCard(card, onClick, memory = memory, onLongClick = onLongClick)
        CardKind.SPORT -> SportCard(card, onClick, memory = memory, onLongClick = onLongClick)
        else -> PosterCard(card, onClick, memory = memory, onLongClick = onLongClick)
    }
}

/** A titled row that scrolls sideways. */
@Composable
fun CardRow(
    title: String,
    cards: List<Card>,
    onOpen: (Card) -> Unit,
    modifier: Modifier = Modifier,
    wide: Boolean = false,
    memory: FocusMemory? = null,
    onLongClick: ((Card) -> Unit)? = null,
) {
    Column(modifier.fillMaxWidth()) {
        Text(title, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = ContentStart, bottom = 10.dp))
        val state = rememberLazyListState()
        LazyRow(
            state = state,
            modifier = Modifier.fillMaxWidth().focusRestorer(),
            contentPadding = PaddingValues(start = ContentStart, end = 48.dp, top = 6.dp, bottom = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(if (wide) 16.dp else 14.dp),
        ) {
            items(cards.distinctBy { it.id }, key = { it.id }) { c ->
                val long = onLongClick?.let { { it(c) } }
                if (wide) WideCard(c, { onOpen(c) }, memory = memory, onLongClick = long)
                else AnyCard(c, { onOpen(c) }, memory = memory, onLongClick = long)
            }
        }
    }
}

@Composable
fun Spinner(modifier: Modifier = Modifier, size: Dp = 36.dp) {
    val t = rememberInfiniteTransition(label = "spin")
    val angle by t.animateFloat(0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Restart), label = "angle")
    Canvas(modifier.size(size)) {
        drawArc(Pal.accent, angle, 270f, useCenter = false, style = Stroke(width = 4.dp.toPx(), cap = StrokeCap.Round))
    }
}

@Composable
fun Lamp(size: Dp = 12.dp) {
    Box(
        Modifier.size(size * 2.4f).background(Brush.radialGradient(listOf(Pal.accent.copy(alpha = 0.55f), Color.Transparent)), CircleShape),
        contentAlignment = Alignment.Center,
    ) { Box(Modifier.size(size).clip(CircleShape).background(Pal.accent)) }
}

@Composable
fun Dim(text: String, modifier: Modifier = Modifier, size: Int = 14) {
    Text(text, modifier = modifier, color = Pal.dim, fontSize = size.sp)
}

@Composable
fun rememberSaveableInt(initial: Int = 0) = rememberSaveable { mutableStateOf(initial) }
