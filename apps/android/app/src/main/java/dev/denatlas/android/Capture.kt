package dev.denatlas.android

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

fun shareLink(context: Context, title: String?, url: String) = context.startActivity(
    Intent.createChooser(
        Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url).putExtra(Intent.EXTRA_SUBJECT, title),
        null,
    ),
)

/** Saves a link or a note, or puts it on the to-do list. `onSave` gives back what's wrong, if anything. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CaptureSheet(start: String, todos: Boolean, onDismiss: () -> Unit, onSave: suspend (String, String?, Boolean) -> String?) {
    val scope = rememberCoroutineScope()
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val focus = remember { FocusRequester() }
    var text by rememberSaveable { mutableStateOf(start) }
    var why by rememberSaveable { mutableStateOf("") }
    var todo by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    ModalBottomSheet(onDismiss, sheetState = sheet) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp).padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(if (todo) "Add to your to-do list" else "Save to DenAtlas", style = MaterialTheme.typography.titleLarge)
            OutlinedTextField(
                text, { text = it }, Modifier.fillMaxWidth().focusRequester(focus),
                label = { Text(if (todo) "What to do" else "Link or note") },
                minLines = 2,
                maxLines = 8,
            )
            OutlinedTextField(
                why, { why = it }, Modifier.fillMaxWidth(),
                label = { Text(if (todo) "Details (optional)" else "Why are you saving it? (optional)") },
                maxLines = 4,
            )
            if (todos) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Put it on my to-do list instead", Modifier.weight(1f))
                    Switch(todo, { todo = it })
                }
            }
            problem?.let { Problem(it) }
            Button(
                onClick = {
                    scope.launch {
                        busy = true
                        problem = onSave(text, why.ifBlank { null }, todo)
                        busy = false
                    }
                },
                modifier = Modifier.fillMaxWidth(),
                enabled = !busy && text.isNotBlank(),
            ) {
                if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text(if (todo) "Add" else "Save")
            }
        }
    }
    LaunchedEffect(Unit) { if (start.isBlank()) runCatching { focus.requestFocus() } }
}

/** Opens over the app you're sharing from, and goes away again. */
class ShareActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val shared = intent?.takeIf { it.action == Intent.ACTION_SEND }?.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim()
        val config = ConfigStore(this).load()
        if (shared.isNullOrEmpty() || config == null) {
            if (config == null) {
                say("Sign in to DenAtlas first, then share it again.")
                startActivity(Intent(this, MainActivity::class.java))
            } else {
                say("There’s no text or link to save.")
            }
            finish()
            return
        }
        enableEdgeToEdge()
        val client = AtlasClient(config)
        val outbox = Outbox(this)
        setContent {
            var todos by remember { mutableStateOf(false) }
            LaunchedEffect(Unit) { todos = runCatching { client.hasTodos() }.getOrDefault(false) }
            DenAtlasTheme {
                CaptureSheet(shared, todos, ::finish) { text, why, todo ->
                    try {
                        say(saveNow(client, outbox, text, why, todo).first)
                        finish()
                        null
                    } catch (e: kotlinx.coroutines.CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        e.message ?: "That wasn’t saved. Try again."
                    }
                }
            }
        }
    }

    private fun say(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
}

/** What to say about it, and how to undo it if the server has it. */
suspend fun saveNow(client: AtlasClient, outbox: Outbox, text: String, why: String?, todo: Boolean): Pair<String, CaptureReceipt?> {
    if (todo) {
        client.addTodo(listOfNotNull(text.trim(), why?.trim()?.ifBlank { null }).joinToString(" – "))
        return "Added to your to-do list." to null
    }
    val receipt = outbox.save(client, text, why)
        ?: return "Kept on this phone. It’s sent when your server can be reached." to null
    return (receipt.title?.let { "Saved as “$it”." } ?: "Saved.") to receipt
}
