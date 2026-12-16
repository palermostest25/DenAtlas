package dev.denatlas.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private var incomingShareText by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handleShareIntent(intent)
        val store = ConfigStore(applicationContext)
        setContent {
            DenAtlasTheme {
                DenAtlasRoot(
                    store = store,
                    incomingShare = incomingShareText,
                    onConsumeShare = { incomingShareText = null },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val shared = intent.getStringExtra(Intent.EXTRA_TEXT)?.trim()
            if (!shared.isNullOrEmpty()) {
                incomingShareText = shared
            }
        }
    }
}

@Composable
private fun DenAtlasTheme(content: @Composable () -> Unit) {
    val dark = isSystemInDarkTheme()
    val context = LocalContext.current
    val scheme = when {
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S -> {
            if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        }
        dark -> darkColorScheme(primary = Color(0xFF2DBFB0), secondary = Color(0xFF80CBC4))
        else -> lightColorScheme(primary = Color(0xFF0F766E), secondary = Color(0xFF14B8A6))
    }
    MaterialTheme(colorScheme = scheme, content = content)
}

private fun openExternalUrl(context: Context, url: String) {
    try {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
        context.startActivity(intent)
    } catch (_: Exception) {
    }
}

@Composable
private fun DenAtlasRoot(
    store: ConfigStore,
    incomingShare: String?,
    onConsumeShare: () -> Unit,
) {
    var config by remember { mutableStateOf(store.load()) }
    val client = remember(config) { config?.let { AtlasClient(it) } }

    if (client == null || config == null) {
        ConnectScreen(
            onConnected = { cfg ->
                store.save(cfg)
                config = cfg
            },
        )
    } else {
        MainAppShell(
            client = client,
            incomingShare = incomingShare,
            onConsumeShare = onConsumeShare,
            onSignOut = {
                store.clear()
                config = null
            },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConnectScreen(onConnected: (ServerConfig) -> Unit) {
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf("https://192.168.1.10:8443") }
    var authMode by remember { mutableStateOf(AuthMode.PASSWORD) }
    var email by remember { mutableStateOf("") }
    var secret by remember { mutableStateOf("") }
    var allowSelfSignedLan by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Connect to DenAtlas") }) },
    ) { padding ->
        Column(
            modifier = Modifier
                .padding(padding)
                .padding(16.dp)
                .verticalScroll(rememberScrollState()),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                "Sign in to your self-hosted DenAtlas server to ask AI, browse your knowledge base, and open homelab services.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                value = address,
                onValueChange = { address = it },
                label = { Text("Server URL") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text("Allow self-signed LAN HTTPS", modifier = Modifier.weight(1f))
                Switch(checked = allowSelfSignedLan, onCheckedChange = { allowSelfSignedLan = it })
            }
            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                SegmentedButton(
                    selected = authMode == AuthMode.PASSWORD,
                    onClick = { authMode = AuthMode.PASSWORD },
                    shape = SegmentedButtonDefaults.itemShape(0, 2),
                ) { Text("Email & Password") }
                SegmentedButton(
                    selected = authMode == AuthMode.API_KEY,
                    onClick = { authMode = AuthMode.API_KEY },
                    shape = SegmentedButtonDefaults.itemShape(1, 2),
                ) { Text("API Key") }
            }
            if (authMode == AuthMode.PASSWORD) {
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    label = { Text("Email") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            OutlinedTextField(
                value = secret,
                onValueChange = { secret = it },
                label = { Text(if (authMode == AuthMode.PASSWORD) "Password" else "API Key") },
                visualTransformation = PasswordVisualTransformation(),
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            if (error != null) {
                Text(error!!, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            }
            Button(
                onClick = {
                    scope.launch {
                        busy = true
                        error = null
                        val cfg = ServerConfig(address, authMode, email, secret, allowSelfSignedLan)
                        try {
                            AtlasClient(cfg).signIn()
                            onConnected(cfg)
                        } catch (e: Exception) {
                            error = e.message ?: "Failed to connect."
                        } finally {
                            busy = false
                        }
                    }
                },
                enabled = !busy && address.isNotBlank() && secret.isNotBlank() &&
                    (authMode == AuthMode.API_KEY || email.isNotBlank()),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (busy) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text("Connect")
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MainAppShell(
    client: AtlasClient,
    incomingShare: String?,
    onConsumeShare: () -> Unit,
    onSignOut: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var tab by remember { mutableIntStateOf(0) }
    var showCapture by remember { mutableStateOf(false) }
    var capturePrefill by remember { mutableStateOf("") }
    var showSettings by remember { mutableStateOf(false) }

    var records by remember { mutableStateOf<List<AtlasRecord>>(emptyList()) }
    var totalMatched by remember { mutableIntStateOf(0) }
    var catalog by remember { mutableStateOf<AtlasCatalog?>(null) }
    var librarian by remember { mutableStateOf<LibrarianStatus?>(null) }
    var searchQuery by remember { mutableStateOf("") }
    var selectedKind by remember { mutableStateOf<String?>(null) }
    var selectedTag by remember { mutableStateOf<String?>(null) }
    var lastReceipt by remember { mutableStateOf<CaptureReceipt?>(null) }

    suspend fun refreshAll() {
        runCatching {
            val res = client.query(searchQuery, selectedKind, selectedTag)
            records = res.records
            totalMatched = res.totalMatched
        }
        runCatching { catalog = client.catalog() }
        runCatching { librarian = client.librarianStatus() }
    }

    LaunchedEffect(client) {
        runCatching { if (client.config.authMode == AuthMode.PASSWORD) client.signIn() }
        refreshAll()
    }

    LaunchedEffect(incomingShare) {
        if (!incomingShare.isNullOrBlank()) {
            capturePrefill = incomingShare
            showCapture = true
            onConsumeShare()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        when (tab) {
                            0 -> "DenAtlas"
                            1 -> "Library"
                            else -> "Organise & Sync"
                        },
                    )
                },
                actions = {
                    IconButton(onClick = { scope.launch { refreshAll() } }) {
                        Icon(Icons.Default.Refresh, contentDescription = "Refresh")
                    }
                    IconButton(onClick = { showSettings = true }) {
                        Icon(Icons.Default.Settings, contentDescription = "Settings")
                    }
                },
            )
        },
        floatingActionButton = {
            if (tab != 2) {
                FloatingActionButton(onClick = {
                    capturePrefill = ""
                    showCapture = true
                }) {
                    Icon(Icons.Default.Add, contentDescription = "Quick Capture")
                }
            }
        },
        bottomBar = {
            NavigationBar {
                NavigationBarItem(
                    selected = tab == 0,
                    onClick = { tab = 0 },
                    icon = { Icon(Icons.Default.Search, contentDescription = null) },
                    label = { Text("Search") },
                )
                NavigationBarItem(
                    selected = tab == 1,
                    onClick = { tab = 1 },
                    icon = { Icon(Icons.Default.CollectionsBookmark, contentDescription = null) },
                    label = { Text("Library") },
                )
                NavigationBarItem(
                    selected = tab == 2,
                    onClick = {
                        tab = 2
                        scope.launch { runCatching { librarian = client.librarianStatus() } }
                    },
                    icon = { Icon(Icons.Default.Tune, contentDescription = null) },
                    label = { Text("Organise") },
                )
            }
        },
    ) { padding ->
        Box(modifier = Modifier.padding(padding).fillMaxSize()) {
            when (tab) {
                0 -> AskTab(
                    client = client,
                    librarian = librarian,
                    lastReceipt = lastReceipt,
                    onUndo = {
                        val r = lastReceipt ?: return@AskTab
                        scope.launch {
                            runCatching { client.undo(r.receiptId) }
                            lastReceipt = null
                            refreshAll()
                        }
                    },
                )
                1 -> LibraryTab(
                    records = records,
                    totalMatched = totalMatched,
                    catalog = catalog,
                    searchQuery = searchQuery,
                    selectedKind = selectedKind,
                    selectedTag = selectedTag,
                    onQueryChange = { q ->
                        searchQuery = q
                        scope.launch {
                            runCatching {
                                val res = client.query(q, selectedKind, selectedTag)
                                records = res.records
                                totalMatched = res.totalMatched
                            }
                        }
                    },
                    onKindSelect = { k ->
                        selectedKind = if (selectedKind == k) null else k
                        scope.launch { refreshAll() }
                    },
                    onTagSelect = { t ->
                        selectedTag = if (selectedTag == t) null else t
                        scope.launch { refreshAll() }
                    },
                )
                2 -> OrganiseTab(
                    client = client,
                    librarian = librarian,
                    onUpdated = {
                        librarian = it
                        scope.launch { refreshAll() }
                    },
                )
            }
        }
    }

    if (showCapture) {
        CaptureDialog(
            initialText = capturePrefill,
            onDismiss = { showCapture = false },
            onSave = { text, why ->
                scope.launch {
                    val receipt = client.capture(text, why)
                    lastReceipt = receipt
                    showCapture = false
                    refreshAll()
                }
            },
        )
    }

    if (showSettings) {
        AlertDialog(
            onDismissRequest = { showSettings = false },
            title = { Text("DenAtlas Settings") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Server: ${client.config.normalizedAddress}")
                    Text("Auth: ${if (client.config.authMode == AuthMode.PASSWORD) client.config.email else "API Key"}")
                    OutlinedButton(
                        onClick = { openExternalUrl(context, "${client.config.normalizedAddress}/admin/setup") },
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("Open Web Setup")
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showSettings = false }) { Text("Close") }
            },
            dismissButton = {
                TextButton(onClick = {
                    showSettings = false
                    onSignOut()
                }) { Text("Sign Out", color = MaterialTheme.colorScheme.error) }
            },
        )
    }
}

@Composable
private fun AskTab(
    client: AtlasClient,
    librarian: LibrarianStatus?,
    lastReceipt: CaptureReceipt?,
    onUndo: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var mode by remember { mutableIntStateOf(0) } // 0 = Search, 1 = Ask AI
    var query by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var searchResults by remember { mutableStateOf<List<AtlasRecord>>(emptyList()) }
    var searchTotal by remember { mutableIntStateOf(0) }
    var response by remember { mutableStateOf<AskResponse?>(null) }

    val prompts = listOf(
        "What's that service for PDFs?",
        "Where is Proxmox?",
        "Show my TrueNAS media apps",
        "Password manager & 2FA tools",
    )

    fun runSearch(q: String) {
        val trimmed = q.trim()
        if (trimmed.isEmpty()) {
            searchResults = emptyList()
            searchTotal = 0
            return
        }
        scope.launch {
            busy = true
            error = null
            try {
                val res = client.query(trimmed, null, null, 40)
                searchResults = res.records
                searchTotal = res.totalMatched
            } catch (e: Exception) {
                error = e.message ?: "Search failed."
            } finally {
                busy = false
            }
        }
    }

    fun ask(q: String) {
        val trimmed = q.trim()
        if (trimmed.isEmpty()) return
        query = trimmed
        mode = 1
        scope.launch {
            busy = true
            error = null
            try {
                response = client.ask(trimmed)
            } catch (e: Exception) {
                error = e.message ?: "Ask AI failed."
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(query, mode) {
        if (mode == 0) {
            if (query.isBlank()) {
                searchResults = emptyList()
                searchTotal = 0
            } else {
                kotlinx.coroutines.delay(220)
                runSearch(query)
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
            SegmentedButton(
                selected = mode == 0,
                onClick = { mode = 0 },
                shape = SegmentedButtonDefaults.itemShape(0, 2),
            ) { Text("Search") }
            SegmentedButton(
                selected = mode == 1,
                onClick = { mode = 1 },
                shape = SegmentedButtonDefaults.itemShape(1, 2),
            ) { Text("Ask AI") }
        }
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = {
                Text(
                    if (mode == 0) "Search exact names, URLs, tags, ports…"
                    else "Ask AI anything about your knowledge base",
                )
            },
            modifier = Modifier.fillMaxWidth(),
            singleLine = true,
            trailingIcon = {
                IconButton(
                    onClick = { if (mode == 0) runSearch(query) else ask(query) },
                    enabled = !busy && query.isNotBlank(),
                ) {
                    Icon(
                        if (mode == 0) Icons.Default.Search else Icons.Default.Send,
                        contentDescription = if (mode == 0) "Search" else "Ask AI",
                    )
                }
            },
        )
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            if (librarian != null) {
                Text(
                    "${librarian.total} items · ${librarian.organised} AI-organised",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }
            if (mode == 0 && query.isNotBlank()) {
                TextButton(onClick = { ask(query) }) {
                    Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Ask AI")
                }
            }
        }
        if (lastReceipt != null) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier.padding(12.dp).fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("Saved ${lastReceipt.count} item(s)", modifier = Modifier.weight(1f))
                    TextButton(onClick = onUndo) { Text("Undo") }
                }
            }
        }
        if (busy) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                Text(if (mode == 0) "Searching…" else "Searching your knowledge base…")
            }
        }
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error)
        }
        if (mode == 0 && query.isNotBlank()) {
            if (!busy && searchResults.isEmpty()) {
                OutlinedCard(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("No exact matches for \"${query.trim()}\".")
                        Button(onClick = { ask(query) }) {
                            Icon(Icons.Default.AutoAwesome, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("Ask AI instead")
                        }
                    }
                }
            } else if (searchResults.isNotEmpty()) {
                Text(
                    "$searchTotal match${if (searchTotal == 1) "" else "es"}",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                searchResults.forEach { rec ->
                    Card(modifier = Modifier.fillMaxWidth()) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(verticalAlignment = Alignment.Top) {
                                Text(rec.title, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                                if (rec.kind != null) {
                                    Text(
                                        rec.kind,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.primary,
                                    )
                                }
                            }
                            val desc = rec.summary ?: rec.text?.takeIf { it != rec.title }
                            if (!desc.isNullOrBlank()) {
                                Text(
                                    desc,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    rec.source ?: "",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.weight(1f),
                                )
                                val url = rec.directUrl
                                if (url != null) {
                                    TextButton(onClick = { openExternalUrl(context, url) }) {
                                        Text(rec.hostBadge ?: "Open")
                                        Spacer(Modifier.width(4.dp))
                                        Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(14.dp))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else if (mode == 1 && response != null) {
            val resp = response!!
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(6.dp))
                        Text("AI Answer", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        if (resp.model != null) {
                            Text(resp.model, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    Text(resp.answer ?: "No matching answer found.", style = MaterialTheme.typography.bodyMedium)
                    val links = resp.records.filter { it.directUrl != null }.take(6)
                    if (links.isNotEmpty()) {
                        HorizontalDivider()
                        Text("Quick Links", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        links.forEachIndexed { idx, rec ->
                            val url = rec.directUrl ?: return@forEachIndexed
                            OutlinedButton(
                                onClick = { openExternalUrl(context, url) },
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Text(
                                    "[${idx + 1}] ${rec.title}" + (rec.hostBadge?.let { " · $it" } ?: ""),
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        } else if (!busy) {
            Text("Quick questions & shortcuts", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            prompts.forEach { p ->
                OutlinedCard(onClick = { ask(p) }, modifier = Modifier.fillMaxWidth()) {
                    Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.AutoAwesome, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                        Spacer(Modifier.width(10.dp))
                        Text(p, modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun LibraryTab(
    records: List<AtlasRecord>,
    totalMatched: Int,
    catalog: AtlasCatalog?,
    searchQuery: String,
    selectedKind: String?,
    selectedTag: String?,
    onQueryChange: (String) -> Unit,
    onKindSelect: (String?) -> Unit,
    onTagSelect: (String?) -> Unit,
) {
    val context = LocalContext.current
    Column(modifier = Modifier.fillMaxSize()) {
        OutlinedTextField(
            value = searchQuery,
            onValueChange = onQueryChange,
            label = { Text("Search bookmarks, stars, services…") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        )
        if (catalog != null && catalog.kinds.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 16.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(
                    selected = selectedKind == null,
                    onClick = { onKindSelect(null) },
                    label = { Text("All ($totalMatched)") },
                )
                catalog.kinds.forEach { facet ->
                    FilterChip(
                        selected = selectedKind == facet.name,
                        onClick = { onKindSelect(facet.name) },
                        label = { Text("${facet.name} (${facet.count})") },
                    )
                }
            }
        }
        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(records, key = { it.id }) { rec ->
                Card(modifier = Modifier.fillMaxWidth()) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Row(verticalAlignment = Alignment.Top) {
                            Text(rec.title, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                            if (rec.kind != null) {
                                AssistChip(onClick = { onKindSelect(rec.kind) }, label = { Text(rec.kind) })
                            }
                        }
                        val desc = rec.summary ?: rec.text?.takeIf { it != rec.title }
                        if (!desc.isNullOrBlank()) {
                            Text(
                                desc,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        if (rec.tags.isNotEmpty()) {
                            Row(
                                modifier = Modifier.horizontalScroll(rememberScrollState()),
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                rec.tags.take(5).forEach { tag ->
                                    FilterChip(
                                        selected = selectedTag == tag,
                                        onClick = { onTagSelect(tag) },
                                        label = { Text("#$tag") },
                                    )
                                }
                            }
                        }
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                rec.source ?: "",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f),
                            )
                            val url = rec.directUrl
                            if (url != null) {
                                TextButton(onClick = { openExternalUrl(context, url) }) {
                                    Text(rec.hostBadge ?: "Open")
                                    Spacer(Modifier.width(4.dp))
                                    Icon(Icons.AutoMirrored.Filled.OpenInNew, contentDescription = null, modifier = Modifier.size(14.dp))
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun OrganiseTab(
    client: AtlasClient,
    librarian: LibrarianStatus?,
    onUpdated: (LibrarianStatus) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var instructions by remember(librarian?.organizeInstructions) {
        mutableStateOf(librarian?.organizeInstructions ?: "")
    }
    var saveDefault by remember { mutableStateOf(true) }
    var includeEdited by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    fun trigger(action: String, custom: String? = null) {
        scope.launch {
            busy = true
            error = null
            try {
                onUpdated(client.librarianAction(action, custom, saveDefault, includeEdited))
            } catch (e: Exception) {
                error = e.message ?: "Action failed."
            } finally {
                busy = false
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (librarian != null) {
            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        if (librarian.running) "Organising (${librarian.phase ?: "active"})…" else "AI Librarian Idle",
                        fontWeight = FontWeight.SemiBold,
                    )
                    val progress = if (librarian.total > 0) librarian.organised.toFloat() / librarian.total else 0f
                    LinearProgressIndicator(progress = { progress }, modifier = Modifier.fillMaxWidth())
                    Text("${librarian.organised} / ${librarian.total} organised · ${librarian.remaining} remaining")
                    if (librarian.syncHours > 0) {
                        Text(
                            "Auto-sync enabled every ${librarian.syncHours}h",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                        )
                    }
                }
            }

            Button(onClick = { trigger("sync_all") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                Icon(Icons.Default.Sync, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text("Sync all sources now")
            }

            if (librarian.unsyncedBookmarks > 0) {
                OutlinedButton(onClick = { trigger("sync_bookmarks") }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Text("Unify ${librarian.unsyncedBookmarks} imported bookmarks")
                }
            }

            OutlinedButton(
                onClick = { trigger(if (librarian.running) "stop" else "start") },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (librarian.running) "Stop AI Librarian" else "Organise unindexed items")
            }
        }

        HorizontalDivider()
        Text("Ask AI to Organise", style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            value = instructions,
            onValueChange = { instructions = it },
            label = { Text("Custom AI organisation rules") },
            minLines = 3,
            modifier = Modifier.fillMaxWidth(),
        )
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("Save as default rules", modifier = Modifier.weight(1f))
            Switch(checked = saveDefault, onCheckedChange = { saveDefault = it })
        }
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            Text("Reorganise edited items too", modifier = Modifier.weight(1f))
            Switch(checked = includeEdited, onCheckedChange = { includeEdited = it })
        }
        Button(
            onClick = { trigger("reorganize", instructions) },
            enabled = !busy,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text("Reorganise Library with AI")
        }
        if (error != null) {
            Text(error!!, color = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
private fun CaptureDialog(
    initialText: String,
    onDismiss: () -> Unit,
    onSave: (String, String?) -> Unit,
) {
    var text by remember(initialText) { mutableStateOf(initialText) }
    var why by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Quick Capture") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it },
                    label = { Text("URL, service link, or note") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = why,
                    onValueChange = { why = it },
                    label = { Text("Why are you saving this? (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            Button(
                onClick = { onSave(text, why.ifBlank { null }) },
                enabled = text.isNotBlank(),
            ) { Text("Save") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}
