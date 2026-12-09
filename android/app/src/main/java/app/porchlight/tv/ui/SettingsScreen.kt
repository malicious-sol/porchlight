@file:OptIn(ExperimentalTvMaterial3Api::class)

package app.porchlight.tv.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Text
import app.porchlight.tv.BuildConfig
import app.porchlight.tv.Graph
import app.porchlight.tv.SettingsInput
import app.porchlight.tv.data.LoadState
import app.porchlight.tv.data.Meta
import app.porchlight.tv.data.Summary
import app.porchlight.tv.data.SyncEngine
import app.porchlight.tv.data.Updater
import app.porchlight.tv.setup.PhoneSetup
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.text.DateFormat
import java.text.NumberFormat
import java.util.Date

/**
 * One box to type in. save (the trailing lambda): a playlist setting; run: anything else, which
 * returns a line for the screen.
 */
private class Edit(
    val title: String,
    val help: String,
    val initial: String,
    val secret: Boolean,
    val run: (suspend (String) -> String?)? = null,
    val save: ((String) -> SettingsInput)? = null,
)

@Composable
fun SettingsScreen(graph: Graph, welcome: Boolean) {
    val config by graph.configs.config.collectAsState()
    val load by graph.loader.state.collectAsState()
    val notice by graph.notice.collectAsState()
    val metaStatus by graph.meta.status.collectAsState()
    val update by graph.updater.state.collectAsState()
    val version by graph.repo.version.collectAsState()
    val scope = rememberCoroutineScope()
    var edit by remember { mutableStateOf<Edit?>(null) }
    var line by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var summary by remember { mutableStateOf<Summary?>(null) }
    var counts by remember { mutableStateOf<List<Int>?>(null) }
    var armed by remember { mutableStateOf(false) }
    val first = remember { FocusRequester() }
    val people by graph.people.collectAsState()
    val syncState by graph.sync.status.collectAsState()
    var removeArmed by remember { mutableStateOf<String?>(null) }
    var unlinkArmed by remember { mutableStateOf(false) }

    LaunchedEffect(version) { summary = graph.repo.summary() }
    LaunchedEffect(Unit) {
        delay(60)
        runCatching { first.requestFocus() }
        if (!welcome && !BuildConfig.DEBUG) graph.updater.check()
        while (true) { counts = graph.repo.metaCounts(); delay(3_000) }
    }

    fun submit(input: SettingsInput) {
        if (busy) return
        busy = true
        line = "Working on it…"
        graph.scope.launch {
            line = try { graph.apply(input) } finally { busy = false }
        }
    }

    val c = config
    val loading = load is LoadState.Loading
    val status = when {
        loading -> (load as LoadState.Loading).message
        notice != null -> notice
        else -> line
    }

    Row(Modifier.fillMaxSize().padding(start = if (welcome) 64.dp else ContentStart, top = 36.dp, end = 48.dp), horizontalArrangement = Arrangement.spacedBy(40.dp)) {
        LazyColumn(Modifier.weight(1f).fillMaxHeight(), contentPadding = PaddingValues(bottom = 48.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            item {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (welcome) { Lamp(14.dp); Spacer(Modifier.width(8.dp)) }
                    Text(if (welcome) "Welcome to Porchlight" else "Settings", fontSize = 30.sp, fontWeight = FontWeight.Bold)
                }
                Spacer(Modifier.height(6.dp))
                if (welcome) {
                    Dim("Add your M3U playlist link to start. The easiest way is from your phone: scan the code on the right. Or type it here with the remote.", size = 15)
                    Spacer(Modifier.height(18.dp))
                }
            }
            item {
                SettingRow(
                    "Playlist link", if (c != null) "Saved" else "Not set", Modifier.focusRequester(first),
                ) {
                    edit = Edit("Playlist link", "Your M3U link. It is stored encrypted on this TV and only used to reach your provider.", "", true) { SettingsInput(url = it) }
                }
            }
            if (c != null) {
                item {
                    SettingRow("TMDB key", if (c.tmdbKey.isNotEmpty()) "Saved" else "Not set") {
                        edit = Edit("TMDB key", "The free \"API Key\" or \"API Read Access Token\" from themoviedb.org/settings/api. Easier from your phone.", "", true) { SettingsInput(tmdbKey = it) }
                    }
                }
                item {
                    SettingRow("Extra playlists", if (c.extra.isEmpty()) "None" else "${c.extra.size}") {
                        edit = Edit("Extra playlists", "Links separated by spaces. Leave empty and save to remove them.", c.extra.joinToString(" "), false) { text ->
                            SettingsInput(extra = text.split(Regex("""\s+""")).filter { it.isNotEmpty() })
                        }
                    }
                }
                item {
                    SettingRow("User agent", c.userAgent.ifEmpty { "Default" }) {
                        edit = Edit("User agent", "Leave empty unless your provider asks for one.", c.userAgent, false) { SettingsInput(userAgent = it) }
                    }
                }
                item {
                    SettingRow("Refresh library", if (loading) "Loading…" else summary?.loadedAt?.takeIf { it > 0 }?.let { "Updated " + DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(it)) } ?: "") {
                        if (!loading) {
                            line = null
                            graph.scope.launch {
                                runCatching { graph.loader.refresh(c) }.onSuccess { graph.meta.lookUpAll() }
                            }
                        }
                    }
                }
            }
            if (status != null) item {
                Box(Modifier.fillMaxWidth().padding(vertical = 8.dp).background(Pal.panel, RoundedCornerShape(10.dp)).padding(14.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        if (loading || busy) { Spinner(size = 20.dp); Spacer(Modifier.width(12.dp)) }
                        Text(status, fontSize = 14.sp)
                    }
                }
            }
            if (load is LoadState.Failed && !loading) item { Text((load as LoadState.Failed).message, color = Color(0xFFFFB4A2), fontSize = 14.sp) }
            if (c != null) {
                val p = people
                item { Section("Profiles") }
                item { Dim("Everyone at home can have their own Continue watching and favourites. With two or more profiles, Porchlight asks who's watching when it starts.") }
                p?.list?.forEach { pr ->
                    val current = pr.id == p.current
                    item(key = "profile-${pr.id}") {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            SettingRow(pr.name, if (current) "Watching now. Press to rename" else "Switch to ${pr.name}", Modifier.weight(1f)) {
                                if (current) edit = Edit("Rename profile", "The name shown on \"Who's watching?\".", pr.name, false, run = { graph.renameProfile(pr.id, it); null })
                                else scope.launch { graph.switchProfile(pr.id); line = "Now watching as ${pr.name}." }
                            }
                            if (!current) PillButton(if (removeArmed == pr.id) "Press again to remove" else "Remove", {
                                if (removeArmed != pr.id) removeArmed = pr.id
                                else scope.launch { graph.removeProfile(pr.id); removeArmed = null; line = "${pr.name} was removed from this TV." }
                            })
                        }
                    }
                }
                if ((p?.list?.size ?: 1) < Graph.MAX_PROFILES) item {
                    SettingRow("Add a profile", "") {
                        edit = Edit("Add a profile", "Their name, like Dad.", "", false, run = { graph.addProfile(it) ?: "Added. Switch to it here, or pick it when Porchlight starts." })
                    }
                }
                item { Section("Sync with your other devices") }
                if (syncState.linked) {
                    item { Dim(syncLine(syncState)) }
                    if (syncState.error.isNotEmpty()) item { Text(syncState.error, color = Color(0xFFFFB4A2), fontSize = 14.sp) }
                    item {
                        Row(Modifier.padding(top = 6.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            PillButton(if (syncState.busy) "Syncing…" else "Sync now", { scope.launch { graph.sync.syncNow() } }, enabled = !syncState.busy)
                            PillButton(if (unlinkArmed) "Press again to stop syncing" else "Stop syncing", {
                                if (!unlinkArmed) unlinkArmed = true
                                else scope.launch { graph.unlink(); unlinkArmed = false; line = "This profile no longer syncs. Its history stays on this TV." }
                            })
                        }
                    }
                } else {
                    item {
                        Dim("Keep Continue watching and favourites the same on your PC and this TV. On the PC, open Settings, then Sync, and copy the code for whoever uses this profile. Send it with the phone form on the right, or type it here.")
                    }
                    item {
                        SettingRow("Sync code", "Not set") {
                            edit = Edit("Sync code", "The code starts with PL1-. Sending it from your phone is much easier.", "", true, run = { graph.linkCode(it) })
                        }
                    }
                }
                item { Section("Posters and details") }
                item { Dim(metaLine(c.tmdbKey.isNotEmpty(), metaStatus, counts)) }
                item { Dim("This product uses the TMDB API but is not endorsed or certified by TMDB.", size = 12) }
                item { Section("Updates") }
                item { UpdateRow(graph, update) }
                item { Section("Library") }
                summary?.let { s ->
                    item {
                        val nf = NumberFormat.getIntegerInstance()
                        Dim("${nf.format(s.live)} channels, ${nf.format(s.movies)} movies, ${nf.format(s.shows)} shows" + if (s.sports > 0) ", ${nf.format(s.sports)} sports replays" else "")
                    }
                    s.notes.forEach { n -> item { Dim(n, size = 12) } }
                }
                item {
                    Spacer(Modifier.height(10.dp))
                    PillButton(if (armed) "Press again to remove login, favourites and history" else "Forget my login", {
                        if (!armed) armed = true
                        else scope.launch { graph.forget(); armed = false }
                    })
                }
            }
        }
        Column(Modifier.width(300.dp).fillMaxHeight()) {
            PhonePanel(graph, welcome)
        }
    }

    edit?.let { e ->
        EditDialog(e.title, e.help, e.initial, e.secret, onSave = { text ->
            edit = null
            if (e.secret && text.isBlank()) return@EditDialog
            val task = e.run
            if (task != null) {
                if (busy) return@EditDialog
                busy = true
                line = "Working on it…"
                graph.scope.launch { line = try { task(text) } finally { busy = false } }
            } else e.save?.let { submit(it(text)) }
        }, onDismiss = { edit = null })
    }
}

private fun syncLine(s: SyncEngine.Status): String {
    val who = s.name.ifEmpty { "this profile" }
    return when {
        s.busy -> "Syncing as $who…"
        s.at > 0 -> "Syncing as $who. Last synced ${DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(s.at))}."
        else -> "Syncing as $who."
    }
}

private fun metaLine(hasKey: Boolean, s: Meta.Status, counts: List<Int>?): String {
    if (!hasKey) return "No key yet. Posters, genres, plots and the trending rows need a free TMDB key (themoviedb.org)."
    if (s.state == Meta.State.BAD_KEY) return "TMDB stopped accepting the key. Send it again, or make a new one."
    val nf = NumberFormat.getIntegerInstance()
    val found = counts?.let { (fm, m, fs, sh) -> "Details found for ${nf.format(fm)} of ${nf.format(m)} movies and ${nf.format(fs)} of ${nf.format(sh)} shows." } ?: ""
    return if (s.pending > 0) "$found Looking up ${nf.format(s.pending)} more…" else found
}

@Composable
private fun Section(title: String) {
    Text(title, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 18.dp, bottom = 4.dp))
}

@Composable
private fun SettingRow(label: String, value: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    ListButton(onClick = onClick, modifier = modifier) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(label, fontSize = 16.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
            Text(value, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun UpdateRow(graph: Graph, state: Updater.State) {
    val scope = rememberCoroutineScope()
    var message by remember { mutableStateOf<String?>(null) }
    val text = when (state) {
        is Updater.State.Idle -> "Porchlight ${BuildConfig.VERSION_NAME}."
        is Updater.State.Checking -> "Checking for updates…"
        is Updater.State.Current -> "Porchlight ${BuildConfig.VERSION_NAME}. You have the latest version."
        is Updater.State.Available -> "Version ${state.version} is available."
        is Updater.State.Downloading -> "Downloading version ${state.version}… ${state.percent}%"
        is Updater.State.Ready -> "Version ${state.version} is ready to install."
        is Updater.State.Failed -> "Porchlight ${BuildConfig.VERSION_NAME}. Could not check for updates: ${state.message}"
    }
    Dim(text)
    message?.let { Dim(it, size = 13) }
    Spacer(Modifier.height(8.dp))
    when (state) {
        is Updater.State.Available -> PillButton("Download", { scope.launch { graph.updater.download() } }, primary = true)
        is Updater.State.Ready -> PillButton("Install", { message = graph.updater.install() }, primary = true)
        is Updater.State.Idle, is Updater.State.Current, is Updater.State.Failed -> PillButton("Check now", { scope.launch { graph.updater.check() } })
        else -> Unit
    }
}

/** The code and address a phone uses to send the playlist link and TMDB key. */
@Composable
private fun PhonePanel(graph: Graph, welcome: Boolean) {
    val setup = remember { PhoneSetup(onSubmit = graph::fromPhone, fixedCode = graph.fixedSetupCode) }
    var address by remember { mutableStateOf<String?>(null) }
    var started by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        address = withContext(Dispatchers.IO) { setup.start() }
        started = true
    }
    DisposableEffect(Unit) { onDispose { setup.stop() } }

    Column(
        Modifier.fillMaxWidth().background(Pal.panel, RoundedCornerShape(16.dp)).border(BorderStroke(1.dp, Pal.line), RoundedCornerShape(16.dp)).padding(20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(if (welcome) "Set up from your phone" else "Change settings from your phone", fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(12.dp))
        val a = address
        if (a != null) {
            QrCode("$a/?c=${setup.code}", 150.dp)
            Spacer(Modifier.height(12.dp))
            Dim("Scan with your phone's camera, or open", size = 13)
            Text(a, fontSize = 15.sp, fontWeight = FontWeight.Bold, color = Pal.accent)
            Spacer(Modifier.height(8.dp))
            Dim("Code", size = 13)
            Text(setup.code.chunked(3).joinToString(" "), fontSize = 26.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp)
            Spacer(Modifier.height(8.dp))
            Dim("Your phone must be on the same Wi-Fi as this TV.", size = 12)
        } else if (started) {
            Dim("Connect this TV to your home network to set it up from a phone.", size = 13)
        } else Spinner(size = 24.dp)
    }
}

@Composable
private fun QrCode(text: String, size: Dp) {
    val matrix = remember(text) {
        QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.MARGIN to 1))
    }
    Canvas(Modifier.size(size).background(Color.White, RoundedCornerShape(6.dp))) {
        val cell = this.size.width / matrix.width
        for (x in 0 until matrix.width) for (y in 0 until matrix.height) {
            if (matrix[x, y]) drawRect(Color.Black, topLeft = Offset(x * cell, y * cell), size = Size(cell + 0.6f, cell + 0.6f))
        }
    }
}

/** Typing with the remote: one box, the TV's keyboard, Done saves. */
@Composable
private fun EditDialog(title: String, help: String, initial: String, secret: Boolean, onSave: (String) -> Unit, onDismiss: () -> Unit) {
    var text by remember { mutableStateOf(initial) }
    val field = remember { FocusRequester() }
    BackHandler(onBack = onDismiss)
    LaunchedEffect(Unit) { delay(50); runCatching { field.requestFocus() } }
    Box(Modifier.fillMaxSize().background(Pal.bg.copy(alpha = 0.96f)), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.width(640.dp).padding(top = 60.dp)) {
            Text(title, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Dim(help)
            Spacer(Modifier.height(18.dp))
            BasicTextField(
                value = text,
                onValueChange = { text = it },
                singleLine = true,
                textStyle = TextStyle(color = Pal.text, fontSize = 18.sp),
                cursorBrush = SolidColor(Pal.accent),
                visualTransformation = if (secret) PasswordVisualTransformation() else VisualTransformation.None,
                keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Uri else KeyboardType.Text, imeAction = ImeAction.Done, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onDone = { onSave(text) }),
                modifier = Modifier.fillMaxWidth().focusRequester(field)
                    .background(Pal.raise, RoundedCornerShape(12.dp)).border(BorderStroke(2.dp, Pal.accent), RoundedCornerShape(12.dp))
                    .padding(horizontal = 18.dp, vertical = 14.dp),
            )
            Spacer(Modifier.height(18.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PillButton("Save", { onSave(text) }, primary = true)
                PillButton("Cancel", onDismiss)
            }
        }
    }
}
