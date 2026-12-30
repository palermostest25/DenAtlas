package dev.denatlas.android

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Search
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
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private val EXAMPLES = listOf(
    "How many homelab things have I not deployed?",
    "What’s that service for PDFs?",
    "Which tools do I love?",
    "What’s on Proxmox?",
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SearchScreen(model: AtlasModel) {
    val keyboard = LocalSoftwareKeyboardController.current
    fun go() {
        keyboard?.hide()
        if (model.asking) model.ask() else model.type(model.words)
    }
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 96.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "box") {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    SegmentedButton(!model.asking, { model.switchTo(false) }, SegmentedButtonDefaults.itemShape(0, 2)) { Text("Search") }
                    SegmentedButton(model.asking, { model.switchTo(true) }, SegmentedButtonDefaults.itemShape(1, 2)) { Text("Ask") }
                }
                OutlinedTextField(
                    value = model.words,
                    onValueChange = model::type,
                    placeholder = { Text(if (model.asking) "Ask, or say what you think…" else "Names, links, tags, ports…", maxLines = 1) },
                    modifier = Modifier.fillMaxWidth(),
                    shape = MaterialTheme.shapes.large,
                    singleLine = !model.asking,
                    maxLines = 4,
                    leadingIcon = { Icon(if (model.asking) Icons.Default.AutoAwesome else Icons.Default.Search, null) },
                    trailingIcon = {
                        Row {
                            if (model.words.isNotEmpty() || (model.asking && model.answer != null)) {
                                IconButton(onClick = model::clear) { Icon(Icons.Default.Close, "Clear") }
                            }
                            if (model.asking) {
                                IconButton(onClick = ::go, enabled = model.words.isNotBlank() && !model.working) {
                                    Icon(Icons.AutoMirrored.Filled.Send, "Ask")
                                }
                            }
                        }
                    },
                    keyboardOptions = KeyboardOptions(imeAction = if (model.asking) ImeAction.Send else ImeAction.Search),
                    keyboardActions = KeyboardActions(onSend = { go() }, onSearch = { go() }),
                )
            }
        }
        if (model.working) {
            item(key = "working") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Quiet(if (model.asking) "Thinking…" else "Searching…")
                }
            }
        }
        model.problem?.let { item(key = "problem") { Problem(it) } }
        if (model.asking) answer(model) else results(model)
    }
}

private fun LazyListScope.results(model: AtlasModel) {
    val found = model.found
    if (found == null) {
        if (model.words.isBlank()) examples(model)
        return
    }
    item(key = "matches") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Quiet(
                if (found.records.isEmpty()) "Nothing matches “${model.words.trim()}”."
                else "${found.totalMatched} ${if (found.totalMatched == 1) "match" else "matches"}",
                Modifier.weight(1f),
            )
            OutlinedButton(onClick = { model.ask() }) { Text("Ask instead") }
        }
    }
    items(found.records, key = { "found:" + it.id }) { RecordCard(it) { model.opened += it.id } }
}

private fun LazyListScope.examples(model: AtlasModel) {
    item(key = "try") { Quiet("Try asking") }
    items(EXAMPLES, key = { "try:$it" }) { example ->
        OutlinedCard(onClick = { model.ask(example) }, modifier = Modifier.fillMaxWidth()) {
            Text(example, Modifier.padding(16.dp), style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun AnswerCard(content: @Composable () -> Unit) = Card(
    Modifier.fillMaxWidth(),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
}

private fun LazyListScope.answer(model: AtlasModel) {
    when (val answer = model.answer) {
        null -> if (!model.working) examples(model)
        is Answer.Text -> {
            item(key = "answer") {
                AnswerCard {
                    SelectionContainer {
                        Text(
                            answer.text?.let(::plainText) ?: if (answer.records.isEmpty()) "Nothing saved matches that." else "These match best.",
                            style = MaterialTheme.typography.bodyLarge,
                        )
                    }
                    answer.model?.let { Quiet("Answered by $it") }
                }
            }
            items(answer.records, key = { "answer:" + it.id }) { RecordCard(it) { model.opened += it.id } }
        }
        is Answer.Opinion -> item(key = "answer") { OpinionCard(model, answer) }
        is Answer.Count -> {
            item(key = "answer") { CountCard(model, answer) }
            items(answer.rows, key = { "count:" + it.item }) { CountRowCard(it) { model.opened += it.item } }
            item(key = "follow") { Quiet("Ask a follow-up above, such as “only monitoring tools” or “the second one is great”.") }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CountCard(model: AtlasModel, count: Answer.Count) = AnswerCard {
    Text(count.said.firstOrNull().orEmpty(), style = MaterialTheme.typography.titleMedium)
    if (count.said.size > 1) Text(count.said.drop(1).joinToString(" "), style = MaterialTheme.typography.bodyMedium)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        FilterChip(
            selected = count.chosen.isEmpty(),
            onClick = { model.recount(count, emptyList()) },
            label = { Text("All ${count.total}") },
        )
        for (status in STATUSES.filter { (count.breakdown[it] ?: 0) > 0 }) {
            FilterChip(
                selected = status in count.chosen,
                onClick = { model.recount(count, listOf(status)) },
                leadingIcon = { StatusDot(status) },
                label = { Text("${statusName(status)} ${count.breakdown[status]}") },
            )
        }
    }
    if (count.borderline > 0) {
        Quiet("${count.borderline} more may or may not belong. Open one to say whether it counts.")
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CountRowCard(row: CountRow, onOpen: () -> Unit) = Card(
    onClick = onOpen,
    modifier = Modifier.fillMaxWidth(),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Text(row.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.align(Alignment.CenterVertically), verticalAlignment = Alignment.CenterVertically) {
                StatusDot(row.status)
                Spacer(Modifier.width(6.dp))
                Text(statusName(row.status), style = MaterialTheme.typography.labelMedium)
            }
            row.verdict?.let { Verdict(it) }
        }
        row.summary?.let { Quiet(it, maxLines = 2) }
        Quiet(listOfNotNull(statusReason(row.reason), ago(row.asOf)).joinToString(" "))
    }
}

@Composable
private fun OpinionCard(model: AtlasModel, opinion: Answer.Opinion) = AnswerCard {
    Text(opinion.message, style = MaterialTheme.typography.titleMedium)
    opinion.saved.forEach { SaidRow(it) }
    opinion.undo?.let { id ->
        OutlinedButton(onClick = { model.undoOpinion(id) }, enabled = !model.working) { Text("Undo") }
    }
    opinion.choices.forEach { choice ->
        OutlinedCard(onClick = { model.choose(opinion, choice) }, enabled = !model.working, modifier = Modifier.fillMaxWidth()) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) {
                Text(choice.title, style = MaterialTheme.typography.bodyLarge)
                choice.detail?.let { Quiet(it, maxLines = 1) }
            }
        }
    }
    if (opinion.missing && opinion.draft != null) {
        Button(onClick = { model.saveAsNote(opinion) }, enabled = !model.working) { Text("Save it as a note") }
    }
}
