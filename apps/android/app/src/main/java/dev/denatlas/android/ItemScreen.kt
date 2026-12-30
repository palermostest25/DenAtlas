package dev.denatlas.android

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private fun relation(one: Related) = when (one.kind) {
    "similar" -> "shares tags"
    "alternative to" -> "alternative"
    "module of" -> if (one.back) "a module of this" else "this is a module of it"
    "runs on" -> if (one.back) "runs on this" else "this runs on it"
    "source code" -> if (one.back) "this is its source code" else "its source code"
    "official site" -> if (one.back) "this is its official site" else "its official site"
    "fork of" -> if (one.back) "a fork of this" else "this is a fork of it"
    "mentioned in" -> if (one.back) "mentioned here" else "mentions this"
    else -> "related"
}

private fun role(name: String) = when (name) {
    "repo" -> "Repository"
    "site" -> "Website"
    "note" -> "Note"
    "task" -> "To-do"
    "ui" -> "Web UI"
    "container" -> "Container"
    "guest" -> "Virtual machine"
    "app" -> "App"
    "stack" -> "Stack"
    "host" -> "Host"
    "seen" -> "Found on the network"
    "part" -> "Part of it"
    else -> "Link"
}

/** Everything about one item, and what you think of it. */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun ItemScreen(model: AtlasModel, id: String, onBack: () -> Unit) {
    val client = model.client ?: return
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var detail by remember(id) { mutableStateOf<ItemDetail?>(null) }
    var problem by remember(id) { mutableStateOf<String?>(null) }
    var busy by remember(id) { mutableStateOf(false) }
    /** What the last change can be undone with. */
    var last by remember(id) { mutableStateOf<String?>(null) }

    suspend fun load() {
        try {
            detail = client.item(id)
            problem = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            problem = e.message
        }
    }

    fun change(body: JSONObject, undoable: Boolean = false) {
        if (busy) return
        scope.launch {
            busy = true
            problem = null
            try {
                val saved = client.mark(body)
                // Undoing and forgetting don't give the item back.
                if (saved != null) detail = saved else load()
                last = if (undoable) body.getString("requestId") else null
                model.browse(0)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (e is ServerException && e.status == 409) load()
                problem = e.message
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(id) { load() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {},
                navigationIcon = { IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Back") } },
                actions = {
                    detail?.record?.directUrl?.let { url ->
                        IconButton(onClick = { shareLink(context, detail?.record?.title, url) }) { Icon(Icons.Default.Share, "Share") }
                    }
                },
            )
        },
    ) { padding ->
        Column(
            Modifier.padding(padding).fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            val item = detail
            if (item == null) {
                if (problem == null) CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
                problem?.let { Problem(it) }
                if (problem != null) OutlinedButton(onClick = { scope.launch { problem = null; load() } }) { Text("Try again") }
                return@Column
            }
            val record = item.record
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(record.title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Quiet(listOfNotNull(record.kind, record.source?.substringBefore(':'), ago(record.createdAt)).joinToString(" · "))
            }
            record.about?.let { SelectionContainer { Text(it, style = MaterialTheme.typography.bodyLarge) } }
            // A note is worth reading in full. What's behind a link is a tap away.
            if (record.directUrl == null && record.summary != null && record.text != null) {
                SelectionContainer { Text(record.text, style = MaterialTheme.typography.bodyMedium) }
            }
            record.why?.let { Column { Quiet("Why you saved it"); Text(it, style = MaterialTheme.typography.bodyMedium) } }
            record.directUrl?.let { url ->
                Button(onClick = { openLink(context, url) }, Modifier.fillMaxWidth()) {
                    Icon(Icons.AutoMirrored.Filled.OpenInNew, null, Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(hostOf(url) ?: "Open", maxLines = 1)
                }
            }
            if (record.tags.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    record.tags.forEach { tag -> SuggestionChip({ model.pickTag(tag) }, { Text("#$tag") }) }
                }
            }
            problem?.let { Problem(it) }
            Take(item, busy, last, ::change)
            if (item.status != null) AtHome(item, item.status, busy, ::change)
            if (item.related.isNotEmpty()) {
                Section("Related") {
                    item.related.forEach { one ->
                        Column(
                            Modifier.fillMaxWidth().clickable { model.opened += one.item }.heightIn(min = 48.dp).padding(vertical = 4.dp),
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Text(one.title, style = MaterialTheme.typography.bodyLarge)
                            Quiet(listOfNotNull(relation(one), one.why).joinToString(" · "))
                        }
                    }
                }
            }
            if (record.sources.isNotEmpty()) {
                Section(if (record.sources.size == 1) "Where it came from" else "${record.sources.size} sources") {
                    record.sources.forEach { source ->
                        Column(
                            Modifier.fillMaxWidth().clickable(enabled = source.url != null) { openLink(context, source.url) }
                                .heightIn(min = 48.dp).padding(vertical = 4.dp),
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Text(source.title, style = MaterialTheme.typography.bodyLarge)
                            Quiet(listOfNotNull(role(source.role), source.source.substringBefore(':'), hostOf(source.url), ago(source.createdAt)).joinToString(" · "))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) = Card(
    Modifier.fillMaxWidth(),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        content()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Take(item: ItemDetail, busy: Boolean, last: String?, change: (JSONObject, Boolean) -> Unit) = Section("My take") {
    var writing by rememberSaveable { mutableStateOf(false) }
    var forgetting by remember { mutableStateOf(false) }
    val id = item.record.id

    fun rate(value: String?, about: String, words: String) = change(
        JSONObject().put("action", "rate").put("requestId", AtlasModel.request()).put("item", id)
            .put("words", words).put("expected", item.revision)
            .put(
                "parts",
                JSONArray().put(
                    JSONObject().apply {
                        if (value != null) put("value", value)
                        if (about.isNotBlank()) put("scope", about.trim())
                    },
                ),
            ),
        true,
    )

    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        for (value in REACTIONS) {
            val on = item.overall?.value == value
            FilterChip(
                selected = on,
                enabled = !busy,
                onClick = {
                    // A note without a reaction gets one. Another reaction is a
                    // change of mind, so what was said before is history.
                    if (!on) rate(value, "", if (item.overall?.value != null) "" else item.overall?.words.orEmpty())
                },
                leadingIcon = { Icon(reactionIcon(value), null, Modifier.size(18.dp)) },
                label = { Text(reactionName(value)) },
            )
        }
    }
    // The buttons already show a reaction without any words.
    item.current.filter { it.words.isNotBlank() || it.scope.isNotBlank() || it.versus != null }.forEach { SaidRow(it) }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        TextButton(onClick = { writing = true }, enabled = !busy) { Text("Add a note") }
        if (last != null) {
            TextButton(onClick = { change(JSONObject().put("action", "undo").put("requestId", last), false) }, enabled = !busy) { Text("Undo") }
        }
        if (item.current.isNotEmpty()) {
            TextButton(
                onClick = {
                    change(
                        JSONObject().put("action", "clear").put("requestId", AtlasModel.request()).put("item", id).put("expected", item.revision),
                        true,
                    )
                },
                enabled = !busy,
            ) { Text("Clear") }
        }
        if (item.history.isNotEmpty() || item.current.isNotEmpty()) {
            TextButton(onClick = { forgetting = true }, enabled = !busy) { Text("Forget all") }
        }
    }
    if (item.history.isNotEmpty()) {
        var open by rememberSaveable { mutableStateOf(false) }
        TextButton(onClick = { open = !open }) { Text(if (open) "Hide earlier" else "${item.history.size} earlier") }
        if (open) item.history.forEach { SaidRow(it) }
    }

    if (writing) {
        NoteDialog(
            onDismiss = { writing = false },
            onSave = { value, about, words ->
                writing = false
                rate(value, about, words)
            },
        )
    }
    if (forgetting) {
        AlertDialog(
            onDismissRequest = { forgetting = false },
            title = { Text("Forget everything you said?") },
            text = { Text("This deletes your reactions, notes and their history for good.") },
            confirmButton = {
                TextButton(onClick = {
                    forgetting = false
                    change(JSONObject().put("action", "forget").put("item", id), false)
                }) { Text("Forget", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = { TextButton(onClick = { forgetting = false }) { Text("Cancel") } },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun NoteDialog(onDismiss: () -> Unit, onSave: (String?, String, String) -> Unit) {
    var words by rememberSaveable { mutableStateOf("") }
    var about by rememberSaveable { mutableStateOf("") }
    var value by rememberSaveable { mutableStateOf<String?>(null) }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add a note") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(words, { words = it.take(2000) }, Modifier.fillMaxWidth(), label = { Text("In your own words") }, minLines = 2)
                OutlinedTextField(about, { about = it.take(80) }, Modifier.fillMaxWidth(), label = { Text("What for? (optional)") }, singleLine = true)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (one in REACTIONS) {
                        FilterChip(value == one, { value = one.takeIf { value != one } }, { Text(reactionName(one)) })
                    }
                }
            }
        },
        confirmButton = {
            Button(onClick = { onSave(value, about, words.trim()) }, enabled = words.isNotBlank() || value != null) { Text("Save") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AtHome(item: ItemDetail, status: CountRow, busy: Boolean, change: (JSONObject, Boolean) -> Unit) = Section("At home") {
    val context = LocalContext.current
    val placed = item.marks.firstOrNull { it.kind == "homelab" }
    fun mark(kind: String, value: String) = change(
        JSONObject().put("action", "mark").put("requestId", AtlasModel.request()).put("item", item.record.id).put("kind", kind).put("value", value),
        false,
    )
    if (item.deployable) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            StatusDot(status.status)
            Spacer(Modifier.width(8.dp))
            Text(statusName(status.status), fontWeight = FontWeight.Medium)
        }
        Quiet(listOfNotNull(statusReason(status.reason), ago(status.asOf)).joinToString(" "))
        item.instances.forEach { one ->
            Row(
                Modifier.fillMaxWidth().clickable(enabled = one.url != null) { openLink(context, one.url) }.heightIn(min = 48.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(one.title, style = MaterialTheme.typography.bodyLarge)
                    Quiet(listOfNotNull(one.state, one.place, one.source.substringBefore(':')).joinToString(" · "))
                }
                if (one.url != null) Icon(Icons.AutoMirrored.Filled.OpenInNew, "Open", Modifier.size(18.dp))
            }
        }
    }
    Quiet(
        when {
            placed != null -> if (placed.value == "in") "Counts as part of your homelab, because you said so." else "Doesn’t count as part of your homelab, because you said so."
            item.fit == 2 -> "Counts as part of your homelab."
            item.fit == 1 -> "May or may not belong in a homelab."
            else -> "Doesn’t count as part of your homelab."
        } + if (placed == null && item.fitWhy != null) " ${item.fitWhy}" else "",
    )
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (item.deployable && status.status != "running" && item.marks.none { it.kind == "deploy" }) {
            OutlinedButton(onClick = { mark("deploy", "undeployed") }, enabled = !busy) { Text("Mark undeployed") }
        }
        if (placed == null) {
            OutlinedButton(onClick = { mark("homelab", if (item.fit == 2) "out" else "in") }, enabled = !busy) {
                Text(if (item.fit == 2) "Exclude from homelab" else "Count as homelab")
            }
        }
    }
    item.marks.forEach { one ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Quiet(
                listOfNotNull(
                    if (one.kind == "deploy") "You marked it undeployed" else if (one.value == "in") "You counted it as homelab" else "You excluded it",
                    ago(one.createdAt),
                ).joinToString(" "),
                Modifier.weight(1f),
            )
            TextButton(onClick = { change(JSONObject().put("action", "undo").put("requestId", one.requestId), false) }, enabled = !busy) { Text("Undo") }
        }
    }
}
