package dev.denatlas.android

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.InputChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

private val OPINIONS = listOf(
    null to "Any opinion",
    "love" to "Loved",
    "like" to "Liked",
    "meh" to "Meh",
    "dislike" to "Disliked",
    "noted" to "Has notes",
    "none" to "Unrated",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibraryScreen(model: AtlasModel) = Column(Modifier.fillMaxSize()) {
    OutlinedTextField(
        value = model.libraryWords,
        onValueChange = model::typeInLibrary,
        placeholder = { Text("Filter your library…") },
        leadingIcon = { Icon(Icons.Default.Search, null) },
        trailingIcon = {
            if (model.libraryWords.isNotEmpty()) {
                IconButton(onClick = { model.typeInLibrary("") }) { Icon(Icons.Default.Close, "Clear") }
            }
        },
        singleLine = true,
        shape = MaterialTheme.shapes.large,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
    )
    Row(
        Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        OpinionFilter(model)
        model.tag?.let { tag ->
            InputChip(
                selected = true,
                onClick = { model.pickTag(tag) },
                label = { Text("#$tag") },
                trailingIcon = { Icon(Icons.Default.Close, "Remove", Modifier.size(16.dp)) },
            )
        }
        FilterChip(model.kind == null, { model.pickKind(null) }, { Text("All ${model.catalog?.total ?: ""}".trim()) })
        model.catalog?.kinds?.forEach { facet ->
            FilterChip(
                selected = model.kind == facet.name,
                onClick = { model.pickKind(facet.name) },
                label = { Text("${facet.name.replaceFirstChar(Char::uppercase)} ${facet.count}") },
            )
        }
    }
    PullToRefreshBox(model.loading, model::refresh, Modifier.fillMaxSize()) {
        val library = model.library
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            model.libraryProblem?.let { item(key = "problem") { Problem(it) } }
            if (library != null) {
                item(key = "count") {
                    Quiet(if (library.records.isEmpty()) "Nothing here matches." else "${library.totalMatched} ${if (library.totalMatched == 1) "item" else "items"}")
                }
                items(library.records, key = { it.id }) { RecordCard(it) { model.opened += it.id } }
                if (library.totalMatched > library.records.size) {
                    item(key = "more") { Quiet("Showing the first ${library.records.size}. Type above to narrow it down.") }
                }
            }
        }
    }
}

@Composable
private fun OpinionFilter(model: AtlasModel) = Box {
    var open by remember { mutableStateOf(false) }
    FilterChip(
        selected = model.opinion != null,
        onClick = { open = true },
        label = { Text(OPINIONS.first { it.first == model.opinion }.second) },
        trailingIcon = { Icon(Icons.Default.ArrowDropDown, null, Modifier.size(18.dp)) },
    )
    DropdownMenu(open, { open = false }) {
        for ((value, name) in OPINIONS) {
            DropdownMenuItem({ Text(name) }, {
                open = false
                model.pickOpinion(value)
            })
        }
    }
}
