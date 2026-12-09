@file:OptIn(UnstableApi::class, ExperimentalTvMaterial3Api::class)

package app.porchlight.tv.ui

import android.content.Context
import android.view.ViewGroup
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Audiotrack
import androidx.compose.material.icons.filled.ClosedCaption
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material.icons.filled.SkipNext
import androidx.compose.material.icons.filled.LiveTv
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEvent
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Text
import app.porchlight.core.Kind
import app.porchlight.tv.Graph
import app.porchlight.tv.data.PlayInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale

private const val START_TIMEOUT = 15_000L   // nothing playing by then: the channel is probably offline
private const val STALL_TIMEOUT = 12_000L   // stuck loading this long after it was playing: reconnect
private const val MAX_RECONNECTS = 4

@Composable
fun PlayerScreen(graph: Graph, nav: Nav, id: String) {
    val context = LocalContext.current
    var info by remember(id) { mutableStateOf<PlayInfo?>(null) }
    LaunchedEffect(id) {
        val i = graph.repo.playInfo(id)
        if (i == null) {
            Toast.makeText(context, "That is no longer in your playlist.", Toast.LENGTH_SHORT).show()
            nav.back()
        } else info = i
    }
    val i = info
    if (i == null) {
        Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) { Spinner() }
        return
    }
    key(i.id) { PlayerContent(graph, nav, i) }
}

fun buildPlayer(context: Context, graph: Graph): ExoPlayer {
    // Platform decoders first (with passthrough to a receiver where the TV allows it); FFmpeg decodes
    // Dolby Digital, DTS and TrueHD audio when the TV cannot.
    val renderers = DefaultRenderersFactory(context)
        .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_ON)
        .setEnableDecoderFallback(true)
    val data = OkHttpDataSource.Factory(graph.http.provider).setUserAgent(graph.http.userAgent())
    val extractors = DefaultExtractorsFactory()
        .setTsExtractorFlags(DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES)
        .setConstantBitrateSeekingEnabled(true)
    return ExoPlayer.Builder(context, renderers)
        .setMediaSourceFactory(DefaultMediaSourceFactory(data, extractors))
        .setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
        .setHandleAudioBecomingNoisy(true)
        .build()
}

/**
 * Starts the stream and keeps it going, like the desktop player: links without a file ending are
 * tried as a plain stream and then as HLS; once something has played, drops and stalls reconnect
 * (up to four times) and live streams that end are picked up again.
 */
class PlaybackSession(private val player: ExoPlayer, private val info: PlayInfo, private val scope: CoroutineScope, private val onEnded: () -> Unit) : Player.Listener {
    var note by mutableStateOf<String?>(null)
    var failed by mutableStateOf(false)
    var buffering by mutableStateOf(true)
    val live = info.kind == Kind.LIVE
    private var worked = false
    private var reconnects = 0
    private var asHls = info.url.substringBefore('?').lowercase().endsWith(".m3u8")
    private var triedOther = false
    private var watchdog: Job? = null
    private var healthy: Job? = null

    fun begin(position: Long = if (live) C.TIME_UNSET else info.positionMs) {
        worked = false; reconnects = 0; triedOther = false
        note = null; failed = false
        load(position)
    }

    private fun load(position: Long) {
        watchdog?.cancel()
        val item = MediaItem.Builder().setUri(info.url).apply { if (asHls) setMimeType(MimeTypes.APPLICATION_M3U8) }.build()
        if (position > 0 && position != C.TIME_UNSET) player.setMediaItem(item, position) else player.setMediaItem(item)
        player.prepare()
        player.playWhenReady = true
        buffering = true
        watchdog = scope.launch {
            delay(if (worked) STALL_TIMEOUT else START_TIMEOUT)
            if (worked) reconnect() else fail("Nothing is coming through. The channel may be offline, or your provider may be busy.")
        }
    }

    private fun fail(text: String) {
        watchdog?.cancel()
        player.stop()
        note = text
        failed = true
        buffering = false
    }

    override fun onIsPlayingChanged(isPlaying: Boolean) {
        if (!isPlaying) return
        worked = true
        watchdog?.cancel()
        note = null
        buffering = false
        healthy?.cancel()
        healthy = scope.launch { delay(60_000); reconnects = 0 }
    }

    override fun onPlaybackStateChanged(state: Int) {
        when (state) {
            Player.STATE_BUFFERING -> {
                buffering = true
                if (worked && player.playWhenReady) {
                    watchdog?.cancel()
                    watchdog = scope.launch { delay(STALL_TIMEOUT); reconnect() }
                }
            }
            Player.STATE_READY -> {
                buffering = false
                if (worked) watchdog?.cancel()
            }
            Player.STATE_ENDED -> {
                watchdog?.cancel()
                if (live) reconnect() else onEnded()
            }
            else -> Unit
        }
    }

    override fun onPlayerError(error: PlaybackException) {
        watchdog?.cancel()
        if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) {
            player.seekToDefaultPosition(); player.prepare(); return
        }
        val format = error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED
        if (!worked && !triedOther && format) {
            triedOther = true
            asHls = !asHls
            load(if (live) C.TIME_UNSET else info.positionMs)
            return
        }
        val decoder = error.errorCode in listOf(
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FAILED, PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES,
        )
        when {
            decoder -> fail("This video uses a format this TV cannot play.")
            worked -> reconnect()
            error.errorCode == PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> fail("Your provider refused this stream. It may be offline, or another device may be using your account.")
            else -> fail("This stream will not play. The channel may be offline, or it uses a format this TV cannot play.")
        }
    }

    fun reconnect() {
        if (reconnects >= MAX_RECONNECTS) {
            fail("The stream keeps dropping. Your connection or your provider may be having trouble.")
            return
        }
        reconnects++
        note = "Lost the stream. Reconnecting ($reconnects of $MAX_RECONNECTS)…"
        val position = if (live) C.TIME_UNSET else player.currentPosition
        watchdog?.cancel()
        val wait = 1_000L * reconnects
        watchdog = scope.launch { delay(wait); load(position) }
    }

    fun stop() {
        watchdog?.cancel()
        healthy?.cancel()
    }
}

@Composable
private fun PlayerContent(graph: Graph, nav: Nav, info: PlayInfo) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val player = remember { buildPlayer(context, graph) }
    val session = remember {
        PlaybackSession(player, info, scope) {
            // Finished: mark it watched and go on to the next episode, if there is one.
            val dur = player.duration
            graph.scope.launch {
                if (dur > 0) graph.repo.saveProgress(info.id, dur, dur)
                graph.repo.bump()
                graph.syncSoon()
            }
            if (info.nextId != null) nav.replace(Screen.Player(info.nextId)) else nav.back()
        }
    }
    var position by remember { mutableLongStateOf(0L) }
    var duration by remember { mutableLongStateOf(0L) }
    var playing by remember { mutableStateOf(false) }
    var overlay by remember { mutableStateOf(true) }
    var shownAt by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var menu by remember { mutableStateOf(false) }
    var tracks by remember { mutableIntStateOf(0) }   // 0 none, else C.TRACK_TYPE_AUDIO or C.TRACK_TYPE_TEXT
    val root = remember { FocusRequester() }
    val firstOption = remember { FocusRequester() }
    val retry = remember { FocusRequester() }
    val live = session.live

    fun show() { overlay = true; shownAt = System.currentTimeMillis() }
    fun save(thenRefresh: Boolean = false) {
        val pos = player.currentPosition
        val dur = player.duration
        graph.scope.launch {
            if (!live && dur > 0 && dur != C.TIME_UNSET) graph.repo.saveProgress(info.id, pos, dur)
            if (thenRefresh) { graph.repo.bump(); if (!live) graph.syncSoon() }
        }
    }

    DisposableEffect(Unit) {
        player.addListener(session)
        session.begin()
        onDispose {
            save(thenRefresh = true)
            session.stop()
            player.removeListener(session)
            player.release()
        }
    }
    LaunchedEffect(Unit) {
        var lastSave = 0L
        while (true) {
            position = player.currentPosition
            duration = player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
            playing = player.isPlaying
            if (playing && System.currentTimeMillis() - lastSave > 5_000) { lastSave = System.currentTimeMillis(); save() }
            delay(500)
        }
    }
    // The bar hides a few seconds after the last key press while the video plays.
    LaunchedEffect(shownAt, playing, menu) {
        if (playing && !menu) { delay(4_000); overlay = false }
    }
    LaunchedEffect(menu, tracks, session.failed) {
        delay(50)
        runCatching {
            when {
                session.failed -> retry.requestFocus()
                tracks != 0 -> Unit
                menu -> firstOption.requestFocus()
                else -> root.requestFocus()
            }
        }
    }
    BackHandler(enabled = menu || tracks != 0) {
        if (tracks != 0) tracks = 0 else menu = false
    }

    fun seek(by: Long) {
        if (live || duration <= 0) return
        player.seekTo((player.currentPosition + by).coerceIn(0L, duration - 1_000))
        position = player.currentPosition
    }

    fun onKey(e: KeyEvent): Boolean {
        if (e.type != KeyEventType.KeyDown || menu || tracks != 0 || session.failed) return false
        val repeat = e.nativeKeyEvent.repeatCount
        val step = when { repeat > 12 -> 60_000L; repeat > 4 -> 30_000L; else -> 10_000L }
        when (e.key) {
            Key.DirectionCenter, Key.Enter, Key.NumPadEnter, Key.MediaPlayPause, Key.Spacebar -> {
                if (repeat > 0) return true
                if (player.isPlaying) { player.pause(); save() } else player.play()
            }
            Key.MediaPlay -> player.play()
            Key.MediaPause -> { player.pause(); save() }
            Key.DirectionLeft, Key.MediaRewind -> seek(-step)
            Key.DirectionRight, Key.MediaFastForward -> seek(step)
            Key.DirectionUp, Key.DirectionDown, Key.Menu -> menu = true
            Key.MediaNext -> if (info.nextId != null) { save(); nav.replace(Screen.Player(info.nextId)) } else return false
            else -> return false
        }
        show()
        return true
    }

    Box(Modifier.fillMaxSize().background(Color.Black).focusRequester(root).focusable().onKeyEvent(::onKey)) {
        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    useController = false
                    this.player = player
                    resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
                    keepScreenOn = true
                    setShutterBackgroundColor(android.graphics.Color.BLACK)
                    setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER)
                    isFocusable = false
                    descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
                }
            },
            modifier = Modifier.fillMaxSize(),
        )

        if (session.buffering && !session.failed) Spinner(Modifier.align(Alignment.Center), size = 48.dp)

        val note = session.note
        if (note != null) {
            Column(
                Modifier.align(Alignment.Center).width(520.dp).background(Pal.panel.copy(alpha = 0.95f), RoundedCornerShape(14.dp)).padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(note, fontSize = 16.sp, textAlign = TextAlign.Center)
                if (session.failed) {
                    Spacer(Modifier.height(16.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        PillButton("Try again", { session.begin(player.currentPosition.takeIf { !live && it > 0 } ?: info.positionMs) }, Modifier.focusRequester(retry), icon = Icons.Filled.Refresh, primary = true)
                        PillButton("Back", { nav.back() }, icon = Icons.AutoMirrored.Filled.ArrowBack)
                    }
                }
            }
        }

        if (overlay || menu || !playing) {
            // Title at the top.
            Column(
                Modifier.fillMaxWidth().background(Brush.verticalGradient(listOf(Color(0xCC000000), Color.Transparent)))
                    .padding(start = 56.dp, end = 56.dp, top = 32.dp, bottom = 48.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (live) {
                        Text("LIVE", fontSize = 12.sp, fontWeight = FontWeight.Bold, color = Color.White,
                            modifier = Modifier.background(Color(0xFFD93A2B), RoundedCornerShape(4.dp)).padding(horizontal = 8.dp, vertical = 2.dp))
                        Spacer(Modifier.width(12.dp))
                    }
                    Text(info.title, fontSize = 24.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                if (info.subtitle.isNotEmpty()) Text(info.subtitle, fontSize = 15.sp, color = Pal.dim, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            // Progress, hints and options at the bottom.
            Column(
                Modifier.align(Alignment.BottomCenter).fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE6000000))))
                    .padding(start = 56.dp, end = 56.dp, top = 60.dp, bottom = 30.dp),
            ) {
                if (!live && duration > 0) {
                    Box(Modifier.fillMaxWidth().height(6.dp).background(Color(0x55FFFFFF), RoundedCornerShape(3.dp))) {
                        Box(Modifier.fillMaxWidth((position.toFloat() / duration).coerceIn(0f, 1f)).height(6.dp).background(Pal.accent, RoundedCornerShape(3.dp)))
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(Modifier.fillMaxWidth()) {
                        Text(clock(position), fontSize = 14.sp)
                        Spacer(Modifier.weight(1f))
                        Text("-" + clock(duration - position), fontSize = 14.sp, color = Pal.dim)
                    }
                }
                Spacer(Modifier.height(10.dp))
                if (menu) {
                    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        PillButton("Audio", { tracks = C.TRACK_TYPE_AUDIO }, Modifier.focusRequester(firstOption), icon = Icons.Filled.Audiotrack)
                        PillButton("Subtitles", { tracks = C.TRACK_TYPE_TEXT }, icon = Icons.Filled.ClosedCaption)
                        if (info.nextId != null) PillButton("Next episode", { save(); nav.replace(Screen.Player(info.nextId)) }, icon = Icons.Filled.SkipNext)
                        if (live) PillButton("Jump to live", { player.seekToDefaultPosition(); player.play(); menu = false }, icon = Icons.Filled.LiveTv)
                        else PillButton("From the start", { player.seekTo(0); player.play(); menu = false }, icon = Icons.Filled.Replay)
                    }
                } else {
                    Dim(
                        if (live) "OK pause  ·  ▲▼ options  ·  Back to leave"
                        else "OK pause  ·  ◀ ▶ skip 10 s (hold for faster)  ·  ▲▼ audio, subtitles" + (if (info.nextId != null) ", next episode" else ""),
                        size = 13,
                    )
                }
            }
        }

        if (tracks != 0) TrackPicker(player, tracks) { tracks = 0; menu = false }
    }
}

private fun clock(ms: Long): String {
    val s = (ms.coerceAtLeast(0) / 1000)
    val h = s / 3600
    val m = (s % 3600) / 60
    val sec = s % 60
    return if (h > 0) String.format(Locale.US, "%d:%02d:%02d", h, m, sec) else String.format(Locale.US, "%d:%02d", m, sec)
}

private fun codecName(mime: String?): String? = when (mime) {
    MimeTypes.AUDIO_AC3 -> "Dolby Digital"
    MimeTypes.AUDIO_E_AC3 -> "Dolby Digital Plus"
    MimeTypes.AUDIO_E_AC3_JOC -> "Dolby Atmos"
    MimeTypes.AUDIO_AC4 -> "Dolby AC-4"
    MimeTypes.AUDIO_TRUEHD -> "Dolby TrueHD"
    MimeTypes.AUDIO_DTS -> "DTS"
    MimeTypes.AUDIO_DTS_HD -> "DTS-HD"
    MimeTypes.AUDIO_DTS_EXPRESS -> "DTS Express"
    MimeTypes.AUDIO_AAC -> "AAC"
    MimeTypes.AUDIO_MPEG -> "MP3"
    MimeTypes.AUDIO_OPUS -> "Opus"
    MimeTypes.AUDIO_FLAC -> "FLAC"
    else -> null
}

private fun trackLabel(f: Format, type: Int, n: Int): String {
    val parts = ArrayList<String>()
    f.label?.takeIf { it.isNotBlank() }?.let { parts += it }
    f.language?.takeIf { it.isNotBlank() && it != "und" }?.let { tag ->
        val name = Locale.forLanguageTag(tag).getDisplayLanguage(Locale.getDefault()).ifEmpty { tag }
        if (parts.none { it.equals(name, ignoreCase = true) }) parts += name.replaceFirstChar { it.uppercase() }
    }
    if (type == C.TRACK_TYPE_AUDIO) {
        codecName(f.sampleMimeType)?.let { parts += it }
        when (f.channelCount) {
            1 -> parts += "Mono"; 2 -> parts += "Stereo"; 6 -> parts += "5.1"; 8 -> parts += "7.1"
        }
    }
    return parts.joinToString("  ·  ").ifEmpty { "Track $n" }
}

/** Audio or subtitle choices from the stream itself. */
@Composable
private fun TrackPicker(player: ExoPlayer, type: Int, onDone: () -> Unit) {
    data class Choice(val label: String, val selected: Boolean, val apply: () -> Unit)
    val first = remember { FocusRequester() }
    val choices = remember(type) {
        val out = ArrayList<Choice>()
        val params = player.trackSelectionParameters
        val textOff = params.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)
        if (type == C.TRACK_TYPE_TEXT) {
            val anyOn = player.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected }
            out += Choice("Off", textOff || !anyOn) {
                player.trackSelectionParameters = params.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
            }
        }
        var n = 0
        for (group in player.currentTracks.groups) {
            if (group.type != type) continue
            for (t in 0 until group.length) {
                if (!group.isTrackSupported(t)) continue
                n++
                out += Choice(trackLabel(group.getTrackFormat(t), type, n), group.isTrackSelected(t) && !(type == C.TRACK_TYPE_TEXT && textOff)) {
                    player.trackSelectionParameters = params.buildUpon()
                        .setTrackTypeDisabled(type, false)
                        .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, t))
                        .build()
                }
            }
        }
        out
    }
    LaunchedEffect(Unit) { delay(50); runCatching { first.requestFocus() } }
    Box(Modifier.fillMaxSize().background(Color(0x99000000)), contentAlignment = Alignment.CenterEnd) {
        Column(Modifier.width(380.dp).fillMaxSize().background(Pal.panel).padding(28.dp)) {
            Text(if (type == C.TRACK_TYPE_AUDIO) "Audio" else "Subtitles", fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(14.dp))
            if (choices.isEmpty() || (type == C.TRACK_TYPE_TEXT && choices.size == 1)) {
                Dim(if (type == C.TRACK_TYPE_AUDIO) "This stream has one audio track." else "This stream has no subtitles.")
                Spacer(Modifier.height(10.dp))
            }
            LazyColumn(Modifier.heightIn(max = 420.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                items(choices.withIndex().toList(), key = { it.index }) { (i, c) ->
                    ListButton(onClick = { c.apply(); onDone() }, modifier = if (i == 0) Modifier.focusRequester(first) else Modifier, selected = c.selected) {
                        Text((if (c.selected) "✓  " else "     ") + c.label, fontSize = 15.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 11.dp))
                    }
                }
            }
            if (choices.isEmpty()) PillButton("Close", onDone, Modifier.focusRequester(first))
        }
    }
}
