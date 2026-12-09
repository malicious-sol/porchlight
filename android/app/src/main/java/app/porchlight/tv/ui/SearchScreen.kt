@file:OptIn(ExperimentalTvMaterial3Api::class)

package app.porchlight.tv.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Search
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Icon
import androidx.tv.material3.Text
import app.porchlight.tv.Graph
import app.porchlight.tv.data.Page
import kotlinx.coroutines.delay
import java.text.NumberFormat

class SearchModel {
    var results by mutableStateOf<List<Pair<String, Page>>?>(null)
}

@Composable
fun SearchScreen(graph: Graph, nav: Nav, key: String, memory: FocusMemory) {
    val model = rememberModel(nav, key) { SearchModel() }
    var query by rememberSaveable { mutableStateOf("") }
    val field = remember { FocusRequester() }
    var fieldFocused by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focus = LocalFocusManager.current

    LaunchedEffect(query) {
        if (query.trim().length < 2) { model.results = null; return@LaunchedEffect }
        delay(300)
        val r = graph.repo.search(query.trim())
        model.results = r
        graph.wantDetails(r.flatMap { it.second.cards })
    }
    LaunchedEffect(Unit) {
        if (!memory.restore) { delay(50); runCatching { field.requestFocus() } }
    }

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 32.dp, bottom = 48.dp), verticalArrangement = Arrangement.spacedBy(22.dp)) {
        item(key = "field") {
            Row(
                Modifier.padding(start = ContentStart, end = 64.dp).fillMaxWidth().height(52.dp)
                    .background(if (fieldFocused) Pal.raise else Pal.panel, RoundedCornerShape(26.dp))
                    .border(BorderStroke(2.dp, if (fieldFocused) Pal.accent else Pal.line), RoundedCornerShape(26.dp))
                    .padding(horizontal = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Filled.Search, contentDescription = null, tint = Pal.dim, modifier = Modifier.size(22.dp))
                Spacer(Modifier.width(12.dp))
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) Text("Search movies, shows, sports and channels", color = Pal.dim, fontSize = 17.sp)
                    BasicTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        textStyle = TextStyle(color = Pal.text, fontSize = 17.sp),
                        cursorBrush = SolidColor(Pal.accent),
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        keyboardActions = KeyboardActions(onSearch = { keyboard?.hide(); focus.moveFocus(FocusDirection.Down) }),
                        modifier = Modifier.fillMaxWidth().focusRequester(field).onFocusChanged { fieldFocused = it.isFocused }
                            // Down leaves the box for the results, as on other TV apps.
                            .onPreviewKeyEvent {
                                if (it.type == KeyEventType.KeyDown && it.key == Key.DirectionDown) { keyboard?.hide(); focus.moveFocus(FocusDirection.Down); true } else false
                            },
                    )
                }
            }
        }
        val results = model.results
        if (results != null && results.isEmpty()) item(key = "none") { Dim("No matches.", Modifier.padding(start = ContentStart)) }
        if (results == null) item(key = "hint") {
            Dim("Type at least two letters. Press OK on the box above to bring up the keyboard.", Modifier.padding(start = ContentStart))
        }
        items(results.orEmpty(), key = { it.first }) { (label, page) ->
            CardRow("$label (${NumberFormat.getIntegerInstance().format(page.total)})", page.cards, { nav.open(it) }, memory = memory)
        }
    }
}
