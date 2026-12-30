package dev.denatlas.android

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Composable
fun OrganiseScreen(model: AtlasModel) {
    val librarian = model.librarian
    var rules by rememberSaveable(librarian?.organizeInstructions) { mutableStateOf(librarian?.organizeInstructions.orEmpty()) }
    var keep by rememberSaveable { mutableStateOf(true) }
    var edited by rememberSaveable { mutableStateOf(false) }
    var asking by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    // Progress moves on while it's on screen.
    LaunchedEffect(model.client) {
        while (true) {
            runCatching { model.client?.librarianStatus() }.getOrNull()?.let { model.librarian = it }
            delay(5_000)
        }
    }

    fun act(action: String, instructions: String? = null) {
        busy = true
        problem = null
        model.organise(action, instructions, keep && instructions != null, edited && instructions != null) {
            busy = false
            problem = it
        }
    }

    Column(
        Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (librarian == null) {
            Quiet("Organising is for the person who runs the server.")
            return@Column
        }
        // What you organised yourself is done too.
        val done = librarian.total - librarian.remaining
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    if (librarian.running) "Organising…" else if (librarian.remaining > 0) "${librarian.remaining} still to organise" else "Everything is organised",
                    fontWeight = FontWeight.SemiBold,
                )
                LinearProgressIndicator(
                    progress = { if (librarian.total > 0) done.toFloat() / librarian.total else 1f },
                    modifier = Modifier.fillMaxWidth(),
                )
                Quiet("$done of ${librarian.total} items")
                if (librarian.syncHours > 0) {
                    Quiet(if (librarian.syncHours == 1) "Syncs by itself every hour." else "Syncs by itself every ${librarian.syncHours} hours.")
                }
            }
        }
        problem?.let { Problem(it) }
        Button({ act("sync_all") }, Modifier.fillMaxWidth(), enabled = !busy) {
            Icon(Icons.Default.Sync, null)
            Spacer(Modifier.width(8.dp))
            Text("Sync everything now")
        }
        if (librarian.running || librarian.remaining > 0) {
            OutlinedButton({ act(if (librarian.running) "stop" else "start") }, Modifier.fillMaxWidth(), enabled = !busy) {
                Text(if (librarian.running) "Stop organising" else "Organise what’s left")
            }
        }
        if (librarian.unsyncedBookmarks > 0) {
            OutlinedButton({ act("sync_bookmarks") }, Modifier.fillMaxWidth(), enabled = !busy) {
                Text("Add ${librarian.unsyncedBookmarks} imported bookmarks")
            }
        }
        Text("Organise it your way", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            rules, { rules = it }, Modifier.fillMaxWidth(),
            label = { Text("How should it be organised?") },
            placeholder = { Text("Keep homelab tools apart from articles…") },
            minLines = 3,
        )
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Do this for new items too", Modifier.weight(1f))
            Switch(keep, { keep = it })
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Include items I edited", Modifier.weight(1f))
            Switch(edited, { edited = it })
        }
        Button({ asking = true }, Modifier.fillMaxWidth(), enabled = !busy) { Text("Reorganise everything") }
    }
    if (asking) {
        AlertDialog(
            onDismissRequest = { asking = false },
            title = { Text("Reorganise everything?") },
            text = { Text("Every item gets a new title, summary and tags from the AI. Links and notes stay as they are.") },
            confirmButton = {
                TextButton({
                    asking = false
                    act("reorganize", rules)
                }) { Text("Reorganise") }
            },
            dismissButton = { TextButton({ asking = false }) { Text("Cancel") } },
        )
    }
}
