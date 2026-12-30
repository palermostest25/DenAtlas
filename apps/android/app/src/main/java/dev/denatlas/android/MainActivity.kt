package dev.denatlas.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.CloudOff
import androidx.compose.material.icons.filled.CollectionsBookmark
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    private val model: AtlasModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (savedInstanceState == null) shortcut(intent)
        setContent { DenAtlasTheme { Root(model) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        shortcut(intent)
    }

    override fun onResume() {
        super.onResume()
        // Something may have been shared from another app in the meantime.
        model.sendWaiting()
        model.browse(0)
    }

    private fun shortcut(intent: Intent?) {
        when (intent?.action) {
            "dev.denatlas.android.ASK" -> {
                model.opened.clear()
                model.tab = Tab.SEARCH
                model.switchTo(true)
            }
            "dev.denatlas.android.SAVE" -> {
                model.opened.clear()
                model.saving = true
            }
        }
    }
}

@Composable
private fun Root(model: AtlasModel) {
    if (model.client == null) {
        ConnectScreen(model::connected)
        return
    }
    // Going back lands where you were in the list.
    val places = rememberSaveableStateHolder()
    val id = model.opened.lastOrNull()
    fun back() {
        places.removeState("${model.opened.size}:${model.opened.last()}")
        model.opened.removeAt(model.opened.lastIndex)
    }
    if (id == null) {
        places.SaveableStateProvider("home") { Home(model) }
    } else {
        BackHandler(onBack = ::back)
        places.SaveableStateProvider("${model.opened.size}:$id") { ItemScreen(model, id, ::back) }
    }
}

private fun Tab.look(): Pair<String, ImageVector> = when (this) {
    Tab.SEARCH -> "Search" to Icons.Default.Search
    Tab.LIBRARY -> "Library" to Icons.Default.CollectionsBookmark
    Tab.ORGANISE -> "Organise" to Icons.Default.Tune
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun Home(model: AtlasModel) {
    val snackbar = remember { SnackbarHostState() }
    val places = rememberSaveableStateHolder()
    var settings by rememberSaveable { mutableStateOf(false) }
    var waiting by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(model.notice) {
        val notice = model.notice ?: return@LaunchedEffect
        val tapped = snackbar.showSnackbar(
            notice.text,
            actionLabel = notice.undo?.let { "Undo" },
            duration = if (notice.undo != null) SnackbarDuration.Long else SnackbarDuration.Short,
        )
        if (tapped == SnackbarResult.ActionPerformed) model.undo(notice) else model.notice = null
    }
    BackHandler(model.tab != Tab.SEARCH) { model.tab = Tab.SEARCH }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (model.tab == Tab.SEARCH) "DenAtlas" else model.tab.look().first) },
                actions = { IconButton({ settings = true }) { Icon(Icons.Default.Settings, "Settings") } },
            )
        },
        snackbarHost = { SnackbarHost(snackbar) },
        floatingActionButton = {
            if (model.tab != Tab.ORGANISE) {
                FloatingActionButton({ model.saving = true }) { Icon(Icons.Default.Add, "Save something") }
            }
        },
        bottomBar = {
            NavigationBar {
                for (tab in Tab.entries) {
                    val (name, icon) = tab.look()
                    NavigationBarItem(model.tab == tab, { model.tab = tab }, { Icon(icon, null) }, label = { Text(name) })
                }
            }
        },
    ) { padding ->
        Column(Modifier.padding(padding).consumeWindowInsets(padding).imePadding().fillMaxSize()) {
            if (model.waiting.isNotEmpty()) {
                Surface(
                    onClick = { waiting = true },
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
                    shape = MaterialTheme.shapes.medium,
                    color = MaterialTheme.colorScheme.tertiaryContainer,
                ) {
                    Row(Modifier.padding(14.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                        Icon(Icons.Default.CloudOff, null)
                        Text("${model.waiting.size} waiting to be saved", style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
            places.SaveableStateProvider(model.tab.name) {
                when (model.tab) {
                    Tab.SEARCH -> SearchScreen(model)
                    Tab.LIBRARY -> LibraryScreen(model)
                    Tab.ORGANISE -> OrganiseScreen(model)
                }
            }
        }
    }

    if (model.saving) {
        CaptureSheet("", model.hasTodos, { model.saving = false }) { text, why, todo ->
            model.save(text, why, todo).also { if (it == null) model.saving = false }
        }
    }
    if (settings) Settings(model) { settings = false }
    if (waiting && model.waiting.isNotEmpty()) WaitingList(model) { waiting = false }
}

@Composable
private fun WaitingList(model: AtlasModel, onDismiss: () -> Unit) = AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text("Waiting to be saved") },
    text = {
        Column(Modifier.verticalScroll(rememberScrollState()), Arrangement.spacedBy(8.dp)) {
            Quiet("These are on your phone, and are sent by themselves when your server can be reached.")
            model.waiting.forEach { item ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(item.text, maxLines = 2)
                        item.refused?.let { Problem(it) }
                    }
                    TextButton({ model.discardWaiting(item.requestId) }) { Text("Delete", color = MaterialTheme.colorScheme.error) }
                }
            }
        }
    },
    confirmButton = { TextButton({ model.sendWaiting(); onDismiss() }) { Text("Send now") } },
    dismissButton = { TextButton(onDismiss) { Text("Close") } },
)

@Composable
private fun Settings(model: AtlasModel, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val config = model.client?.config ?: return
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Settings") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(hostOf(config.normalizedAddress) ?: config.normalizedAddress)
                Quiet(if (config.authMode == AuthMode.PASSWORD) "Signed in as ${config.email}" else "Signed in with an API key")
                OutlinedButton({ openLink(context, "${config.normalizedAddress}/admin/setup") }, Modifier.fillMaxWidth()) {
                    Text("Set up your server")
                }
                Quiet("DenAtlas ${context.packageManager.getPackageInfo(context.packageName, 0).versionName}")
            }
        },
        confirmButton = { TextButton(onDismiss) { Text("Close") } },
        dismissButton = {
            TextButton({ onDismiss(); model.signOut() }) { Text("Sign out", color = MaterialTheme.colorScheme.error) }
        },
    )
}
