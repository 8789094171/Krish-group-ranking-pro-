package com.krish.rankingpro.ui.screens

import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.google.firebase.auth.FirebaseAuth
import com.krish.rankingpro.network.*
import com.krish.rankingpro.ui.theme.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import org.json.JSONObject

enum class KrishModule(val label: String, val icon: ImageVector, val accent: Color) {
    RANKING("Ranking", Icons.Rounded.EmojiEvents, RoyalGold),
    LEADERBOARD("Leaderboard", Icons.Rounded.Leaderboard, CyberBlue),
    GROUP_MANAGEMENT("Group Management", Icons.Rounded.Groups, EmeraldLive),
    PIC_WORK_BOT("PIC WORK BOT", Icons.Rounded.AutoFixHigh, NeonPurple),
    MESSAGE_TOOLS("Message Tools", Icons.Rounded.Forum, NeonPurple),
    AUTO_MODERATION("Auto Moderation", Icons.Rounded.Shield, CyberBlue),
    TAG_SYSTEM("Tag System", Icons.Rounded.Campaign, RoyalGold),
    GAMES("Games", Icons.Rounded.SportsEsports, RoyalGold),
    MUSIC("Music", Icons.Rounded.MusicNote, CyberBlue),
    USER_PROFILE("User Profile", Icons.Rounded.Person, RoyalGold),
    TOOLS("Tools & Systems", Icons.Rounded.Handyman, NeonPurple),
    ADMIN_PANEL("Admin Panel", Icons.Rounded.AdminPanelSettings, NeonPurple),
    SETTINGS("Settings", Icons.Rounded.Settings, TextSecondary),
}

@Composable
fun KrishRootApp(apiClient: KrishApiClient = remember { KrishApiClient() }) {
    val auth = remember { FirebaseAuth.getInstance() }
    var currentUser by remember { mutableStateOf(auth.currentUser) }
    var activeModule by remember { mutableStateOf(KrishModule.RANKING) }
    var overview by remember { mutableStateOf<DashboardOverview?>(null) }
    var statusError by remember { mutableStateOf<String?>(null) }
    var loadingDashboard by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    suspend fun reloadOverview() {
        loadingDashboard = true
        val token = runCatching { currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
        apiClient.fetchDashboard(token)
            .onSuccess {
                overview = it
                statusError = null
            }
            .onFailure { statusError = it.message }
        loadingDashboard = false
    }

    LaunchedEffect(currentUser) {
        if (currentUser != null) {
            reloadOverview()
        }
    }

    if (currentUser == null) {
        FirebaseAuthScreen(onSignedIn = { currentUser = auth.currentUser })
        return
    }

    Scaffold(
        containerColor = ObsidianBlack,
        topBar = {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(Brush.horizontalGradient(listOf(SurfaceGlass, SurfaceGlassElevated)))
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "KRISH GROUP RANKING PRO",
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Bold,
                        color = RoyalGold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = activeModule.label,
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
                if (activeModule != KrishModule.RANKING) {
                    TextButton(onClick = { activeModule = KrishModule.RANKING }) {
                        Text("Hub", color = CyberBlue)
                    }
                }
                IconButton(onClick = { scope.launch { reloadOverview() } }) {
                    Icon(Icons.Rounded.Refresh, contentDescription = "Refresh", tint = RoyalGold)
                }
            }
        },
        bottomBar = {
            NavigationBar(containerColor = SurfaceGlass) {
                listOf(
                    KrishModule.RANKING,
                    KrishModule.LEADERBOARD,
                    KrishModule.PIC_WORK_BOT,
                    KrishModule.MESSAGE_TOOLS,
                    KrishModule.USER_PROFILE
                ).forEach { mod ->
                    NavigationBarItem(
                        selected = activeModule == mod,
                        onClick = { activeModule = mod },
                        icon = { Icon(mod.icon, contentDescription = mod.label) },
                        label = { Text(mod.label.substringBefore(" "), maxLines = 1) },
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = ObsidianBlack,
                            selectedTextColor = RoyalGold,
                            indicatorColor = RoyalGold
                        )
                    )
                }
            }
        }
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(16.dp)
        ) {
            if (loadingDashboard && overview == null) {
                LinearProgressIndicator(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 12.dp),
                    color = RoyalGold
                )
            }

            if (statusError != null) {
                Card(
                    colors = CardDefaults.cardColors(containerColor = Color(0xFF3F1320)),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 12.dp)
                ) {
                    Text(
                        text = statusError.orEmpty(),
                        color = Color(0xFFFCA5A5),
                        modifier = Modifier.padding(12.dp)
                    )
                }
            }

            when (activeModule) {
                KrishModule.LEADERBOARD -> LeaderboardMobileScreen(apiClient)
                KrishModule.PIC_WORK_BOT -> PicWorkStudioMobileScreen(apiClient)
                KrishModule.MESSAGE_TOOLS -> MessageToolsMobileScreen(apiClient)
                KrishModule.TOOLS -> GroupSystemsToolsMobileScreen(apiClient)
                KrishModule.AUTO_MODERATION,
                KrishModule.GROUP_MANAGEMENT -> AutoModerationMobileScreen(apiClient, activeModule)
                KrishModule.ADMIN_PANEL,
                KrishModule.SETTINGS -> SystemAndAdminMobileScreen(apiClient, activeModule)
                KrishModule.USER_PROFILE -> ProfileMobileScreen(
                    email = currentUser?.email ?: "Member",
                    onSignOut = {
                        auth.signOut()
                        currentUser = null
                    }
                )
                else -> Main12ModuleDashboard(
                    activeModule = activeModule,
                    overview = overview,
                    onSelectModule = { activeModule = it }
                )
            }
        }
    }
}

@Composable
private fun FirebaseAuthScreen(onSignedIn: () -> Unit) {
    val auth = remember { FirebaseAuth.getInstance() }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(ObsidianBlack)
            .padding(24.dp),
        contentAlignment = Alignment.Center
    ) {
        Card(
            colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
            border = BorderStroke(1.dp, RoyalGold.copy(alpha = 0.35f)),
            shape = RoundedCornerShape(24.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    "KRISH GROUP RANKING PRO",
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.ExtraBold,
                    color = RoyalGold
                )
                Text(
                    "Sign in with your Firebase account to access all 12 Telegram Ranking, Moderation, and PIC WORK BOT modules.",
                    style = MaterialTheme.typography.bodySmall,
                    color = TextSecondary
                )
                OutlinedTextField(
                    value = email,
                    onValueChange = { email = it },
                    label = { Text("Email") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = password,
                    onValueChange = { password = it },
                    label = { Text("Password") },
                    visualTransformation = PasswordVisualTransformation(),
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                if (errorMsg != null) {
                    Text(errorMsg.orEmpty(), color = Color(0xFFFCA5A5), style = MaterialTheme.typography.bodySmall)
                }
                Button(
                    onClick = {
                        loading = true
                        errorMsg = null
                        scope.launch {
                            runCatching { auth.signInWithEmailAndPassword(email.trim(), password).await() }
                                .onSuccess { onSignedIn() }
                                .onFailure { errorMsg = it.message ?: "Authentication failed." }
                            loading = false
                        }
                    },
                    enabled = !loading && email.isNotBlank() && password.length >= 6,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(48.dp)
                ) {
                    Text(if (loading) "Signing in..." else "Sign In")
                }
            }
        }
    }
}

@Composable
private fun Main12ModuleDashboard(
    activeModule: KrishModule,
    overview: DashboardOverview?,
    onSelectModule: (KrishModule) -> Unit
) {
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Card(
            colors = CardDefaults.cardColors(containerColor = SurfaceGlassElevated),
            border = BorderStroke(1.dp, NeonPurple.copy(alpha = 0.35f)),
            shape = RoundedCornerShape(20.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                MetricCol("Groups", "${overview?.registeredGroups ?: 0}", RoyalGold)
                MetricCol("Members", "${overview?.verifiedUsers ?: 0}", CyberBlue)
                MetricCol("Today Msgs", "${overview?.todayMessages ?: 0}", NeonPurple)
                MetricCol("Bot", overview?.botStatus ?: "LIVE", EmeraldLive)
            }
        }

        if (activeModule in listOf(KrishModule.TAG_SYSTEM, KrishModule.GAMES, KrishModule.MUSIC)) {
            val guideText = when (activeModule) {
                KrishModule.TAG_SYSTEM -> "Telegram Commands: /tagall, /tagadmins, /admintag, /ownertag, /tagstop, /tagpause, /tagresume, /tagstatus — enforced with live admin checks & rate-limit batches."
                KrishModule.GAMES -> "Group Games: /mines, /quiz, /trivia, /wordgame, /dice, /rps, /gamestats — backed by live PostgreSQL game points and anti-spam cooldowns."
                KrishModule.MUSIC -> "Music & Voice Queue: /play, /pause, /resume, /skip, /stop, /queue, /nowplaying, /volume, /shuffle, /loop — synced with NTgCalls/PyTgCalls worker status."
                else -> ""
            }
            Card(
                colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                border = BorderStroke(1.dp, RoyalGold.copy(alpha = 0.35f)),
                shape = RoundedCornerShape(16.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(activeModule.label, color = RoyalGold, fontWeight = FontWeight.Bold)
                    Text(guideText, color = TextSecondary, style = MaterialTheme.typography.bodySmall)
                }
            }
        }

        Text(
            "All 12 Dashboard Modules",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            color = TextPrimary
        )

        LazyVerticalGrid(
            columns = GridCells.Fixed(2),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.weight(1f)
        ) {
            items(KrishModule.entries) { mod ->
                val selected = activeModule == mod
                Card(
                    onClick = { onSelectModule(mod) },
                    colors = CardDefaults.cardColors(
                        containerColor = if (selected) SurfaceGlassElevated else SurfaceGlass
                    ),
                    border = BorderStroke(
                        1.dp,
                        if (selected) RoyalGold else Color.White.copy(alpha = 0.1f)
                    ),
                    shape = RoundedCornerShape(18.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Icon(mod.icon, contentDescription = mod.label, tint = mod.accent)
                        Text(
                            text = mod.label,
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = FontWeight.SemiBold,
                            color = TextPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }
        }

        if ((overview?.topGroups?.isNotEmpty()) == true) {
            Text(
                "Top Ranked Groups",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.Bold,
                color = RoyalGold
            )
            LazyColumn(modifier = Modifier.heightIn(max = 160.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(overview.topGroups.take(5)) { idx, g ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                        shape = RoundedCornerShape(14.dp)
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 10.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "#${idx + 1} ${g.title}",
                                color = TextPrimary,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text("${g.score.toInt()} pts", color = RoyalGold, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun LeaderboardMobileScreen(apiClient: KrishApiClient) {
    var period by remember { mutableStateOf("all_time") }
    var entries by remember { mutableStateOf<List<GroupRankItem>>(emptyList()) }
    var loading by remember { mutableStateOf(true) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(period) {
        loading = true
        errorMsg = null
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchLeaderboard(period, token)
            .onSuccess { entries = it }
            .onFailure { errorMsg = it.message ?: "Unable to load leaderboard." }
        loading = false
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Global Leaderboard", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = RoyalGold)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("daily" to "Daily", "weekly" to "Weekly", "monthly" to "Monthly", "all_time" to "All-Time")
                .forEach { (key, label) ->
                    FilterChip(
                        selected = period == key,
                        onClick = { period = key },
                        label = { Text(label) }
                    )
                }
        }
        if (loading) {
            LinearProgressIndicator(modifier = Modifier.fillMaxWidth(), color = CyberBlue)
        }
        if (errorMsg != null) {
            Text(errorMsg.orEmpty(), color = Color(0xFFFCA5A5), style = MaterialTheme.typography.bodySmall)
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(entries) { g ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                    border = BorderStroke(1.dp, Color.White.copy(alpha = 0.08f)),
                    shape = RoundedCornerShape(14.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text("#${g.rank} ${g.title}", color = TextPrimary, fontWeight = FontWeight.Bold)
                            Text("${g.memberCount} members · Lv.${g.level}", color = TextSecondary, style = MaterialTheme.typography.bodySmall)
                        }
                        Text("${g.score.toInt()} pts", color = RoyalGold, fontWeight = FontWeight.ExtraBold)
                    }
                }
            }
        }
    }
}

@Composable
private fun MessageToolsMobileScreen(apiClient: KrishApiClient) {
    val scope = rememberCoroutineScope()
    var groups by remember { mutableStateOf<List<ManagedGroupSummary>>(emptyList()) }
    var selectedGroup by remember { mutableStateOf<ManagedGroupSummary?>(null) }
    var messages by remember { mutableStateOf<List<RetainedMessageItem>>(emptyList()) }
    var keywords by remember { mutableStateOf<List<KeywordRuleItem>>(emptyList()) }
    var messageText by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchMessageGroups(token)
            .onSuccess { list ->
                groups = list
                if (list.isNotEmpty()) selectedGroup = list.first()
            }
            .onFailure { feedback = it.message }
    }

    LaunchedEffect(selectedGroup?.id) {
        val gid = selectedGroup?.id ?: return@LaunchedEffect
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchRetainedMessages(gid, token).onSuccess { messages = it }
        apiClient.fetchKeywords(gid, token).onSuccess { keywords = it }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Message Tools & Retention", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = NeonPurple)
        if (selectedGroup == null) {
            Text(feedback ?: "No authorized groups connected yet.", color = TextSecondary)
            return@Column
        }
        Text(
            "Group: ${selectedGroup?.title} · ${messages.size} retained · ${keywords.size} rules",
            color = TextSecondary,
            style = MaterialTheme.typography.bodySmall
        )
        OutlinedTextField(
            value = messageText,
            onValueChange = { messageText = it },
            label = { Text("Send message as bot to group") },
            modifier = Modifier.fillMaxWidth()
        )
        Button(
            onClick = {
                val gid = selectedGroup?.id ?: return@Button
                busy = true
                scope.launch {
                    val token = runCatching {
                        FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                    }.getOrNull()
                    apiClient.sendMessage(gid, messageText.trim(), token)
                        .onSuccess { msgId ->
                            feedback = "Sent Telegram message #$msgId"
                            messageText = ""
                            apiClient.fetchRetainedMessages(gid, token).onSuccess { messages = it }
                        }
                        .onFailure { feedback = it.message }
                    busy = false
                }
            },
            enabled = !busy && messageText.isNotBlank(),
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(if (busy) "Sending..." else "Send & Retain Message")
        }
        if (feedback != null) {
            Text(feedback.orEmpty(), color = RoyalGold, style = MaterialTheme.typography.bodySmall)
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(messages) { m ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Column(modifier = Modifier.padding(12.dp)) {
                        Text(
                            "${m.senderName} (#${m.telegramMessageId})${if (m.sentByBot) " · BOT" else ""}",
                            color = CyberBlue,
                            style = MaterialTheme.typography.labelMedium
                        )
                        Text(m.textContent.ifBlank { "[Non-text message]" }, color = TextPrimary, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

@Composable
private fun AutoModerationMobileScreen(apiClient: KrishApiClient, module: KrishModule) {
    val scope = rememberCoroutineScope()
    var groups by remember { mutableStateOf<List<ManagedGroupSummary>>(emptyList()) }
    var selectedGroup by remember { mutableStateOf<ManagedGroupSummary?>(null) }
    var modLogs by remember { mutableStateOf<List<ModLogItem>>(emptyList()) }
    var feedback by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchMessageGroups(token)
            .onSuccess { list ->
                groups = list
                if (list.isNotEmpty()) selectedGroup = list.first()
            }
            .onFailure { feedback = it.message }
    }

    LaunchedEffect(selectedGroup?.id) {
        val gid = selectedGroup?.id ?: return@LaunchedEffect
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchModLogs(gid, token).onSuccess { modLogs = it }
    }

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(module.label, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = CyberBlue)
        val group = selectedGroup
        if (group == null) {
            Text(feedback ?: "No authorized groups loaded.", color = TextSecondary)
            return@Column
        }
        Card(
            colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
            shape = RoundedCornerShape(16.dp)
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("${group.title} (${group.memberCount} members)", color = RoyalGold, fontWeight = FontWeight.Bold)
                PolicyToggleRow(
                    label = "Anti-Spam Engine",
                    checked = group.policy.antiSpamEnabled,
                    onToggle = { next ->
                        scope.launch {
                            val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                            apiClient.updateGroupPolicy(group.id, JSONObject().put("antiSpamEnabled", next), token)
                                .onSuccess {
                                    selectedGroup = group.copy(policy = group.policy.copy(antiSpamEnabled = next))
                                    feedback = "Updated Anti-Spam"
                                }
                                .onFailure { feedback = it.message }
                        }
                    }
                )
                PolicyToggleRow(
                    label = "Anti-Link Protection",
                    checked = group.policy.antiLinkEnabled,
                    onToggle = { next ->
                        scope.launch {
                            val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                            apiClient.updateGroupPolicy(group.id, JSONObject().put("antiLinkEnabled", next), token)
                                .onSuccess {
                                    selectedGroup = group.copy(policy = group.policy.copy(antiLinkEnabled = next))
                                    feedback = "Updated Anti-Link"
                                }
                                .onFailure { feedback = it.message }
                        }
                    }
                )
                PolicyToggleRow(
                    label = "Anti-Flood Guard",
                    checked = group.policy.antiFloodEnabled,
                    onToggle = { next ->
                        scope.launch {
                            val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                            apiClient.updateGroupPolicy(group.id, JSONObject().put("antiFloodEnabled", next), token)
                                .onSuccess {
                                    selectedGroup = group.copy(policy = group.policy.copy(antiFloodEnabled = next))
                                    feedback = "Updated Anti-Flood"
                                }
                                .onFailure { feedback = it.message }
                        }
                    }
                )
            }
        }
        if (feedback != null) {
            Text(feedback.orEmpty(), color = EmeraldLive, style = MaterialTheme.typography.bodySmall)
        }
        Text("Recent Moderation Logs", color = TextPrimary, fontWeight = FontWeight.Bold)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            items(modLogs) { log ->
                Card(colors = CardDefaults.cardColors(containerColor = SurfaceGlass), shape = RoundedCornerShape(10.dp)) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text("${log.action} · ${log.actorName}", color = RoyalGold, style = MaterialTheme.typography.labelMedium)
                        Text(log.reason, color = TextSecondary, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

@Composable
private fun PolicyToggleRow(label: String, checked: Boolean, onToggle: (Boolean) -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = TextPrimary)
        Switch(checked = checked, onCheckedChange = onToggle)
    }
}

@Composable
private fun SystemAndAdminMobileScreen(apiClient: KrishApiClient, module: KrishModule) {
    var health by remember { mutableStateOf<JSONObject?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(Unit) {
        apiClient.fetchSystemHealth()
            .onSuccess { health = it }
            .onFailure { errorMsg = it.message }
    }

    Card(
        colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
        border = BorderStroke(1.dp, NeonPurple.copy(alpha = 0.35f)),
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(module.label, style = MaterialTheme.typography.titleMedium, color = RoyalGold, fontWeight = FontWeight.Bold)
            if (errorMsg != null) {
                Text(errorMsg.orEmpty(), color = Color(0xFFFCA5A5))
            } else if (health == null) {
                Text("Checking /api/health...", color = TextSecondary)
            } else {
                Text("API Online: ${health?.optBoolean("ok")}", color = EmeraldLive)
                Text("Uptime: ${health?.optInt("uptimeSeconds")}s", color = TextPrimary)
                Text("Bot Connected: ${health?.optBoolean("botConnected")}", color = CyberBlue)
            }
        }
    }
}

@Composable
private fun PicWorkStudioMobileScreen(apiClient: KrishApiClient) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var pickedBase64 by remember { mutableStateOf<String?>(null) }
    var pickedOriginalBytes by remember { mutableStateOf<ByteArray?>(null) }
    var selectedTool by remember { mutableStateOf("enhance") }
    var promptOrText by remember { mutableStateOf("") }
    var bgColor by remember { mutableStateOf("#180C2E") }
    var showOriginal by remember { mutableStateOf(false) }
    var outputBytes by remember { mutableStateOf<ByteArray?>(null) }
    var paletteColors by remember { mutableStateOf<List<String>>(emptyList()) }
    var usageInfo by remember { mutableStateOf<PicWorkUsageInfo?>(null) }
    var history by remember { mutableStateOf<List<PicWorkHistoryItem>>(emptyList()) }
    var toolsCatalog by remember {
        mutableStateOf(
            listOf(
                PicWorkToolMeta("remove_bg", "Remove BG", "background", "Remove background", true, false),
                PicWorkToolMeta("bg_blur", "BG Blur", "background", "Portrait depth blur", true, false),
                PicWorkToolMeta("bg_color", "BG Color", "background", "Solid backdrop fill", true, false),
                PicWorkToolMeta("upscale", "AI Upscale", "ai_enhance", "2x-4x Lanczos upscale", true, false),
                PicWorkToolMeta("denoise", "Denoise", "ai_enhance", "Remove sensor grain", true, false),
                PicWorkToolMeta("sharpen", "Sharpen", "ai_enhance", "Crisp edge boost", true, false),
                PicWorkToolMeta("restore", "Restore", "ai_enhance", "Old photo repair", true, false),
                PicWorkToolMeta("colorize", "Colorize", "ai_enhance", "Vibrant tone grade", true, false),
                PicWorkToolMeta("cartoon", "Cartoon", "ai_studio", "Cel-shaded ink style", true, false),
                PicWorkToolMeta("avatar", "Avatar", "logo_thumbnail", "512px Luxury Ring", true, false),
                PicWorkToolMeta("logo", "Logo Crest", "logo_thumbnail", "1024px brand crest", false, false),
                PicWorkToolMeta("thumbnail", "Thumbnail", "logo_thumbnail", "1280x720 HD cover", false, false),
                PicWorkToolMeta("collage", "Collage", "collage", "2x2 studio remix", true, false),
                PicWorkToolMeta("meme", "Meme Maker", "collage", "Top | Bottom text", true, false),
                PicWorkToolMeta("watermark", "Watermark", "logo_thumbnail", "Brand protection mark", true, false),
                PicWorkToolMeta("compress", "Compress", "converter", "Smart JPEG/WebP size", true, false),
                PicWorkToolMeta("rotate", "Rotate 90", "converter", "Clean lossless rotate", true, false),
                PicWorkToolMeta("flip", "Flip", "converter", "Mirror horizontally", true, false),
                PicWorkToolMeta("border", "Border", "filter_studio", "Custom studio border", true, false),
                PicWorkToolMeta("frame", "Photo Frame", "filter_studio", "Royal Gold frame", true, false),
                PicWorkToolMeta("shadow", "Drop Shadow", "filter_studio", "Floating studio canvas", true, false),
                PicWorkToolMeta("brightness", "Brightness", "filter_studio", "Exposure boost", true, false),
                PicWorkToolMeta("contrast", "Contrast", "filter_studio", "Dynamic range boost", true, false),
                PicWorkToolMeta("saturation", "Saturation", "filter_studio", "Vivid color boost", true, false),
                PicWorkToolMeta("palette", "Palette HEX", "ai_studio", "Extract 6 colors", true, false),
                PicWorkToolMeta("img_info", "Image Info", "converter", "EXIF & specs card", true, false),
                PicWorkToolMeta("ai_edit", "AI Prompt", "ai_studio", "Gemini Vision edit", true, true),
                PicWorkToolMeta("to_sticker", "Sticker", "converter", "512px Telegram WebP", true, false),
                PicWorkToolMeta("enhance", "Auto Enhance", "ai_enhance", "One-tap balance", true, false),
                PicWorkToolMeta("filter", "Royal Gold", "filter_studio", "Gold studio filter", true, false),
                PicWorkToolMeta("convert", "To WebP", "converter", "WebP format export", true, false)
            )
        )
    }
    var summary by remember { mutableStateOf<String?>(null) }
    var errorMsg by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    suspend fun refreshStudioMetadata() {
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchPicWorkTools(token).onSuccess { list ->
            if (list.isNotEmpty()) toolsCatalog = list
        }
        apiClient.fetchPicWorkUsage(token).onSuccess { usageInfo = it }
        apiClient.fetchPicWorkHistory(token).onSuccess { history = it }
    }

    LaunchedEffect(Unit) {
        refreshStudioMetadata()
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
        if (uri != null) {
            runCatching {
                context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            }.onSuccess { bytes ->
                if (bytes != null) {
                    pickedOriginalBytes = bytes
                    pickedBase64 = "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
                    outputBytes = null
                    showOriginal = false
                    paletteColors = emptyList()
                    errorMsg = null
                }
            }.onFailure { errorMsg = it.message }
        }
    }

    val activeMeta = toolsCatalog.firstOrNull { it.id == selectedTool }
    val requiresImage = activeMeta?.requiresImage ?: true

    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        "PIC WORK AI PHOTO STUDIO",
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        color = RoyalGold
                    )
                    Text(
                        "${toolsCatalog.size} studio tools synced with Telegram & Web",
                        style = MaterialTheme.typography.bodySmall,
                        color = TextSecondary
                    )
                }
                if (usageInfo != null) {
                    Card(
                        colors = CardDefaults.cardColors(containerColor = SurfaceGlassElevated),
                        border = BorderStroke(1.dp, RoyalGold.copy(alpha = 0.45f)),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Text(
                            "${usageInfo!!.dailyUsed}/${usageInfo!!.dailyLimit} today",
                            color = RoyalGold,
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                        )
                    }
                }
            }
        }

        item {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(210.dp)
            ) {
                items(toolsCatalog) { tool ->
                    val selected = selectedTool == tool.id
                    Card(
                        onClick = { selectedTool = tool.id },
                        colors = CardDefaults.cardColors(
                            containerColor = if (selected) SurfaceGlassElevated else SurfaceGlass
                        ),
                        border = BorderStroke(
                            1.dp,
                            if (selected) RoyalGold else Color.White.copy(alpha = 0.12f)
                        ),
                        shape = RoundedCornerShape(12.dp)
                    ) {
                        Column(modifier = Modifier.padding(8.dp)) {
                            Text(
                                tool.label,
                                color = if (selected) RoyalGold else TextPrimary,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                if (tool.usesAi) "AI Vision" else tool.section,
                                color = if (tool.usesAi) NeonPurple else TextSecondary,
                                style = MaterialTheme.typography.labelSmall,
                                maxLines = 1
                            )
                        }
                    }
                }
            }
        }

        if (selectedTool in listOf("ai_edit", "ai_tools", "logo", "thumbnail", "meme", "watermark", "text_overlay")) {
            item {
                OutlinedTextField(
                    value = promptOrText,
                    onValueChange = { promptOrText = it },
                    label = {
                        Text(
                            when (selectedTool) {
                                "logo" -> "Brand Name (e.g. KRISH PRO)"
                                "thumbnail" -> "Thumbnail Headline"
                                "meme" -> "Meme Text (Top | Bottom)"
                                "watermark", "text_overlay" -> "Overlay / Watermark Text"
                                else -> "AI Edit Prompt (Gemini Vision)"
                            }
                        )
                    },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        if (selectedTool in listOf("bg_color", "border")) {
            item {
                OutlinedTextField(
                    value = bgColor,
                    onValueChange = { bgColor = it },
                    label = { Text("HEX Color (e.g. #180C2E or #F5C451)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

        item {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = { picker.launch("image/*") }, modifier = Modifier.weight(1f)) {
                    Text(if (pickedBase64 != null) "Change Photo" else "Select Photo")
                }
                Button(
                    onClick = {
                        busy = true
                        errorMsg = null
                        scope.launch {
                            val token = runCatching {
                                FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                            }.getOrNull()
                            val opts = mutableMapOf<String, Any>(
                                "filter" to "royal_gold",
                                "frameStyle" to "royal_gold",
                                "avatarTheme" to "gold",
                                "bgColor" to bgColor,
                                "borderColor" to bgColor,
                                "format" to if (selectedTool == "convert") "webp" else "png"
                            )
                            if (promptOrText.isNotBlank()) {
                                opts["prompt"] = promptOrText.trim()
                                opts["text"] = promptOrText.trim()
                                opts["brandName"] = promptOrText.trim()
                            }
                            apiClient.processPicWork(
                                imageBase64 = pickedBase64,
                                tool = selectedTool,
                                options = opts,
                                firebaseIdToken = token
                            ).onSuccess { res ->
                                summary = res.summary
                                paletteColors = res.paletteColors
                                if (res.usage != null) usageInfo = res.usage
                                val pureB64 = res.imageDataUrl.substringAfter("base64,")
                                outputBytes = Base64.decode(pureB64, Base64.DEFAULT)
                                showOriginal = false
                                apiClient.fetchPicWorkHistory(token).onSuccess { history = it }
                            }.onFailure { err ->
                                errorMsg = err.message ?: "PIC WORK BOT error"
                            }
                            busy = false
                        }
                    },
                    enabled = (!requiresImage || pickedBase64 != null) && !busy,
                    modifier = Modifier.weight(1f)
                ) {
                    Text(if (busy) "Working..." else "Run Studio")
                }
            }
        }

        if (errorMsg != null) {
            item { Text(errorMsg.orEmpty(), color = Color(0xFFFCA5A5)) }
        }
        if (summary != null) {
            item { Text(summary.orEmpty(), color = EmeraldLive, style = MaterialTheme.typography.bodySmall) }
        }

        if (paletteColors.isNotEmpty()) {
            item {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    paletteColors.take(6).forEach { hex ->
                        Card(
                            colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                            shape = RoundedCornerShape(8.dp)
                        ) {
                            Text(
                                hex,
                                color = RoyalGold,
                                style = MaterialTheme.typography.labelSmall,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                            )
                        }
                    }
                }
            }
        }

        val activeBytes = if (showOriginal && pickedOriginalBytes != null) pickedOriginalBytes else outputBytes ?: pickedOriginalBytes
        if (activeBytes != null) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (outputBytes != null && pickedOriginalBytes != null) {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            FilterChip(
                                selected = !showOriginal,
                                onClick = { showOriginal = false },
                                label = { Text("After (Processed)") }
                            )
                            FilterChip(
                                selected = showOriginal,
                                onClick = { showOriginal = true },
                                label = { Text("Before (Original)") }
                            )
                        }
                    }
                    val bmp = remember(activeBytes) { BitmapFactory.decodeByteArray(activeBytes, 0, activeBytes.size) }
                    if (bmp != null) {
                        Image(
                            bitmap = bmp.asImageBitmap(),
                            contentDescription = "Studio Preview",
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(250.dp)
                        )
                    }
                }
            }
        }

        if (history.isNotEmpty()) {
            item {
                Text(
                    "Editing History (${history.size})",
                    color = TextPrimary,
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.titleSmall
                )
            }
            items(history.take(8)) { h ->
                Card(
                    colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(10.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                "${h.tool.uppercase()} · ${h.outputWidth}x${h.outputHeight} ${h.outputFormat.uppercase()}",
                                color = RoyalGold,
                                style = MaterialTheme.typography.labelMedium,
                                fontWeight = FontWeight.Bold
                            )
                            Text(
                                h.summary,
                                color = TextSecondary,
                                style = MaterialTheme.typography.bodySmall,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                        IconButton(onClick = {
                            scope.launch {
                                val token = runCatching {
                                    FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
                                }.getOrNull()
                                apiClient.deletePicWorkHistory(h.id, token).onSuccess {
                                    history = history.filterNot { it.id == h.id }
                                }
                            }
                        }) {
                            Icon(Icons.Rounded.Delete, contentDescription = "Delete", tint = Color(0xFFF87171))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun GroupSystemsToolsMobileScreen(apiClient: KrishApiClient) {
    val scope = rememberCoroutineScope()
    var qrInput by remember { mutableStateOf("https://t.me/") }
    var qrTheme by remember { mutableStateOf("gold") }
    var qrBytes by remember { mutableStateOf<ByteArray?>(null) }
    var trInput by remember { mutableStateOf("") }
    var trLang by remember { mutableStateOf("hi") }
    var trOutput by remember { mutableStateOf<String?>(null) }
    var overview by remember { mutableStateOf<GroupSystemsOverviewPayload?>(null) }
    var reminderMsg by remember { mutableStateOf("") }
    var reminderMins by remember { mutableStateOf("30") }
    var feedback by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        val token = runCatching {
            FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token
        }.getOrNull()
        apiClient.fetchGroupSystemsOverview(null, token)
            .onSuccess { overview = it }
            .onFailure { feedback = it.message }
    }

    LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Text(
                "Group Systems & Utilities",
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = NeonPurple
            )
            Text(
                "QR Code Studio, Translation Engine, Group Event Logs & Scheduled Reminders",
                style = MaterialTheme.typography.bodySmall,
                color = TextSecondary
            )
        }

        // QR Code Generator Card
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                border = BorderStroke(1.dp, RoyalGold.copy(alpha = 0.3f)),
                shape = RoundedCornerShape(16.dp)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("QR Code Generator", color = RoyalGold, fontWeight = FontWeight.Bold)
                    OutlinedTextField(
                        value = qrInput,
                        onValueChange = { qrInput = it },
                        label = { Text("URL or text for QR") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("gold", "purple", "dark", "classic").forEach { theme ->
                            FilterChip(
                                selected = qrTheme == theme,
                                onClick = { qrTheme = theme },
                                label = { Text(theme.uppercase()) }
                            )
                        }
                    }
                    Button(
                        onClick = {
                            busy = true
                            scope.launch {
                                val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                                apiClient.generateQrCode(qrInput.trim(), qrTheme, token)
                                    .onSuccess { res ->
                                        val pure = res.pngDataUrl.substringAfter("base64,")
                                        qrBytes = Base64.decode(pure, Base64.DEFAULT)
                                        feedback = "Generated ${res.themeLabel} QR Code"
                                    }
                                    .onFailure { feedback = it.message }
                                busy = false
                            }
                        },
                        enabled = !busy && qrInput.isNotBlank(),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Generate Styled QR PNG")
                    }
                    qrBytes?.let { bytes ->
                        val bmp = remember(bytes) { BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
                        if (bmp != null) {
                            Image(
                                bitmap = bmp.asImageBitmap(),
                                contentDescription = "QR Code",
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(180.dp)
                            )
                        }
                    }
                }
            }
        }

        // Translation Tool Card
        item {
            Card(
                colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                border = BorderStroke(1.dp, CyberBlue.copy(alpha = 0.3f)),
                shape = RoundedCornerShape(16.dp)
            ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("Multi-Language Translator", color = CyberBlue, fontWeight = FontWeight.Bold)
                    OutlinedTextField(
                        value = trInput,
                        onValueChange = { trInput = it },
                        label = { Text("Text to translate") },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        listOf("en", "hi", "es", "fr", "ar", "ja").forEach { code ->
                            FilterChip(
                                selected = trLang == code,
                                onClick = { trLang = code },
                                label = { Text(code.uppercase()) }
                            )
                        }
                    }
                    Button(
                        onClick = {
                            busy = true
                            scope.launch {
                                val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                                apiClient.translateText(trInput.trim(), trLang, token)
                                    .onSuccess { trOutput = it.translated }
                                    .onFailure { feedback = it.message }
                                busy = false
                            }
                        },
                        enabled = !busy && trInput.isNotBlank(),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text("Translate Text")
                    }
                    if (trOutput != null) {
                        Text(trOutput.orEmpty(), color = EmeraldLive, style = MaterialTheme.typography.bodyMedium)
                    }
                }
            }
        }

        // Group Reminder Creator & Event Logs
        if (overview?.selectedGroupId != null) {
            item {
                Card(
                    colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
                    shape = RoundedCornerShape(16.dp)
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            "Schedule Reminder — ${overview?.selectedGroupTitle ?: "Group"}",
                            color = RoyalGold,
                            fontWeight = FontWeight.Bold
                        )
                        OutlinedTextField(
                            value = reminderMsg,
                            onValueChange = { reminderMsg = it },
                            label = { Text("Reminder message") },
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = reminderMins,
                            onValueChange = { reminderMins = it.filter { ch -> ch.isDigit() } },
                            label = { Text("Delay in minutes") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = {
                                val gid = overview?.selectedGroupId ?: return@Button
                                val mins = reminderMins.toIntOrNull()?.coerceIn(1, 43200) ?: 30
                                busy = true
                                scope.launch {
                                    val token = runCatching { FirebaseAuth.getInstance().currentUser?.getIdToken(false)?.await()?.token }.getOrNull()
                                    apiClient.createReminder(gid, mins, reminderMsg.trim(), token)
                                        .onSuccess { rem ->
                                            feedback = "Scheduled reminder #${rem.id}"
                                            reminderMsg = ""
                                            apiClient.fetchGroupSystemsOverview(gid, token).onSuccess { overview = it }
                                        }
                                        .onFailure { feedback = it.message }
                                    busy = false
                                }
                            },
                            enabled = !busy && reminderMsg.isNotBlank(),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text("Create Group Reminder")
                        }
                    }
                }
            }
        }

        if (feedback != null) {
            item { Text(feedback.orEmpty(), color = RoyalGold, style = MaterialTheme.typography.bodySmall) }
        }

        val events = overview?.events.orEmpty()
        if (events.isNotEmpty()) {
            item {
                Text(
                    "Recent Group Event Logs (${events.size})",
                    color = TextPrimary,
                    fontWeight = FontWeight.Bold
                )
            }
            items(events.take(10)) { ev ->
                Card(colors = CardDefaults.cardColors(containerColor = SurfaceGlass), shape = RoundedCornerShape(10.dp)) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text("${ev.eventType.uppercase()} · ${ev.actorName}", color = CyberBlue, style = MaterialTheme.typography.labelMedium)
                        Text(ev.summary, color = TextSecondary, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

@Composable
private fun ProfileMobileScreen(email: String, onSignOut: () -> Unit) {
    Card(
        colors = CardDefaults.cardColors(containerColor = SurfaceGlass),
        shape = RoundedCornerShape(20.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Signed-in Account", style = MaterialTheme.typography.titleMedium, color = RoyalGold)
            Text(email, color = TextPrimary, fontWeight = FontWeight.Bold)
            Button(onClick = onSignOut) {
                Text("Sign Out")
            }
        }
    }
}

@Composable
private fun MetricCol(label: String, value: String, color: Color) {
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(value, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = color)
        Text(label, style = MaterialTheme.typography.labelSmall, color = TextSecondary)
    }
}
