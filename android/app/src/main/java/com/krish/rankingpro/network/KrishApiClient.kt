package com.krish.rankingpro.network

import com.krish.rankingpro.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class DashboardOverview(
    val registeredGroups: Int,
    val verifiedUsers: Int,
    val todayMessages: Int,
    val totalVerifiedEvents: Int,
    val botStatus: String,
    val topGroups: List<GroupRankItem>
)

data class GroupRankItem(
    val id: Int,
    val title: String,
    val username: String,
    val memberCount: Int,
    val score: Double,
    val level: Int = 1,
    val rank: Int = 0
)

data class PicWorkUsageInfo(
    val dailyUsed: Int,
    val dailyLimit: Int,
    val remainingToday: Int,
    val allTimeEdits: Int = 0
)

data class PicWorkToolMeta(
    val id: String,
    val label: String,
    val section: String,
    val description: String,
    val requiresImage: Boolean,
    val usesAi: Boolean
)

data class PicWorkHistoryItem(
    val id: Int,
    val tool: String,
    val studioSection: String,
    val outputFormat: String,
    val outputWidth: Int,
    val outputHeight: Int,
    val summary: String,
    val createdAt: String
)

data class PicWorkResultPayload(
    val ok: Boolean,
    val editId: Int? = null,
    val imageDataUrl: String,
    val summary: String,
    val width: Int,
    val height: Int,
    val paletteColors: List<String> = emptyList(),
    val usage: PicWorkUsageInfo? = null,
    val error: String? = null
)

data class QrCodeResult(
    val pngDataUrl: String,
    val svg: String,
    val themeLabel: String
)

data class TranslateResult(
    val translated: String,
    val targetLang: String,
    val detectedSourceLang: String?
)

data class GroupEventLogItem(
    val id: Int,
    val eventType: String,
    val actorName: String,
    val summary: String,
    val createdAt: String
)

data class ReminderItem(
    val id: Int,
    val messageText: String,
    val runAt: String,
    val status: String
)

data class GroupSystemsOverviewPayload(
    val selectedGroupId: Int?,
    val selectedGroupTitle: String?,
    val events: List<GroupEventLogItem>,
    val reminders: List<ReminderItem>,
    val openReportsCount: Int
)

data class MessagePolicyState(
    val antiSpamEnabled: Boolean = false,
    val antiLinkEnabled: Boolean = false,
    val antiFloodEnabled: Boolean = false,
    val cleanService: Boolean = false,
    val cleanEdited: Boolean = false,
    val cleanLinks: Boolean = false,
    val protectAdmins: Boolean = true,
    val messagesLocked: Boolean = false,
    val slowModeSeconds: Int = 0
)

data class ManagedGroupSummary(
    val id: Int,
    val telegramChatId: String,
    val title: String,
    val username: String,
    val memberCount: Int,
    val canDeleteMessages: Boolean,
    val canRestrictMembers: Boolean,
    val retainedMessagesCount: Int,
    val keywordRulesCount: Int,
    val moderationLogsCount: Int,
    val policy: MessagePolicyState
)

data class RetainedMessageItem(
    val id: Int,
    val telegramMessageId: Long,
    val senderName: String,
    val textContent: String,
    val sentByBot: Boolean,
    val isEdited: Boolean,
    val createdAt: String
)

data class KeywordRuleItem(
    val id: Int,
    val kind: String,
    val triggerText: String,
    val responseText: String,
    val action: String,
    val matchCount: Int
)

data class ModLogItem(
    val id: Int,
    val action: String,
    val actorName: String,
    val reason: String,
    val createdAt: String
)

class KrishApiClient(
    private val baseUrl: String = BuildConfig.API_BASE_URL.trimEnd('/')
) {
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS)
        .writeTimeout(45, TimeUnit.SECONDS)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    private fun buildRequest(path: String, firebaseIdToken: String? = null): Request.Builder {
        val builder = Request.Builder().url("$baseUrl$path")
        if (!firebaseIdToken.isNullOrBlank()) {
            builder.addHeader("Authorization", "Bearer $firebaseIdToken")
        }
        return builder
    }

    suspend fun fetchDashboard(firebaseIdToken: String? = null): Result<DashboardOverview> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/dashboard", firebaseIdToken).get().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) {
                        error("Dashboard HTTP ${resp.code}: $raw")
                    }
                    val json = JSONObject(raw)
                    val kpis = json.optJSONObject("kpis") ?: JSONObject()
                    val groupsArr = json.optJSONArray("top10")
                        ?: json.optJSONArray("topGroups")
                        ?: JSONArray()
                    val list = buildList {
                        for (i in 0 until groupsArr.length()) {
                            val item = groupsArr.getJSONObject(i)
                            add(
                                GroupRankItem(
                                    id = item.optInt("id"),
                                    title = item.optString("title", "Group"),
                                    username = item.optString("username", ""),
                                    memberCount = item.optInt("memberCount", 0),
                                    score = item.optDouble("totalScore", item.optDouble("allTimeScore", 0.0)),
                                    level = item.optInt("level", 1),
                                    rank = item.optInt("rank", i + 1)
                                )
                            )
                        }
                    }
                    DashboardOverview(
                        registeredGroups = kpis.optInt("registeredGroups", 0),
                        verifiedUsers = kpis.optInt("totalGroupMembers", kpis.optInt("trackedMembers", 0)),
                        todayMessages = kpis.optInt("todayMessages", 0),
                        totalVerifiedEvents = kpis.optInt("totalVerifiedEventsAllTime", 0),
                        botStatus = kpis.optString("botStatus", "ONLINE"),
                        topGroups = list
                    )
                }
            }
        }

    suspend fun fetchLeaderboard(
        period: String = "all_time",
        firebaseIdToken: String? = null
    ): Result<List<GroupRankItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val req = buildRequest("/api/leaderboard?period=$period&tier=top50", firebaseIdToken).get().build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    error("Leaderboard HTTP ${resp.code}: $raw")
                }
                val json = JSONObject(raw)
                val arr = json.optJSONArray("entries") ?: JSONArray()
                buildList {
                    for (i in 0 until arr.length()) {
                        val item = arr.getJSONObject(i)
                        add(
                            GroupRankItem(
                                id = item.optInt("id"),
                                title = item.optString("title", "Group"),
                                username = item.optString("username", ""),
                                memberCount = item.optInt("memberCount", 0),
                                score = item.optDouble("totalScore", 0.0),
                                level = item.optInt("level", 1),
                                rank = item.optInt("rank", i + 1)
                            )
                        )
                    }
                }
            }
        }
    }

    suspend fun fetchMessageGroups(firebaseIdToken: String?): Result<List<ManagedGroupSummary>> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/messages/groups", firebaseIdToken).get().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "Groups HTTP ${resp.code}"))
                    }
                    val arr = json.optJSONArray("groups") ?: JSONArray()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val g = arr.getJSONObject(i)
                            val p = g.optJSONObject("policy") ?: JSONObject()
                            val st = g.optJSONObject("stats") ?: JSONObject()
                            add(
                                ManagedGroupSummary(
                                    id = g.optInt("id"),
                                    telegramChatId = g.optString("telegramChatId", ""),
                                    title = g.optString("title", "Group"),
                                    username = g.optString("username", ""),
                                    memberCount = g.optInt("memberCount", 0),
                                    canDeleteMessages = g.optBoolean("canDeleteMessages", false),
                                    canRestrictMembers = g.optBoolean("canRestrictMembers", false),
                                    retainedMessagesCount = st.optInt("retainedMessages", 0),
                                    keywordRulesCount = st.optInt("keywordRules", 0),
                                    moderationLogsCount = st.optInt("moderationLogs", 0),
                                    policy = MessagePolicyState(
                                        antiSpamEnabled = p.optBoolean("antiSpamEnabled", false),
                                        antiLinkEnabled = p.optBoolean("antiLinkEnabled", false),
                                        antiFloodEnabled = p.optBoolean("antiFloodEnabled", false),
                                        cleanService = p.optBoolean("cleanService", false),
                                        cleanEdited = p.optBoolean("cleanEdited", false),
                                        cleanLinks = p.optBoolean("cleanLinks", false),
                                        protectAdmins = p.optBoolean("protectAdmins", true),
                                        messagesLocked = p.optBoolean("messagesLocked", false),
                                        slowModeSeconds = p.optInt("slowModeSeconds", 0)
                                    )
                                )
                            )
                        }
                    }
                }
            }
        }

    suspend fun fetchRetainedMessages(
        groupId: Int,
        firebaseIdToken: String?
    ): Result<List<RetainedMessageItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val req = buildRequest("/api/messages/history?groupId=$groupId&limit=30", firebaseIdToken)
                .get()
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "History HTTP ${resp.code}"))
                }
                val arr = json.optJSONArray("messages") ?: JSONArray()
                buildList {
                    for (i in 0 until arr.length()) {
                        val m = arr.getJSONObject(i)
                        add(
                            RetainedMessageItem(
                                id = m.optInt("id"),
                                telegramMessageId = m.optLong("telegramMessageId"),
                                senderName = m.optString("senderName", "Member"),
                                textContent = m.optString("textContent", ""),
                                sentByBot = m.optBoolean("sentByBot", false),
                                isEdited = m.optBoolean("isEdited", false),
                                createdAt = m.optString("createdAt", "")
                            )
                        )
                    }
                }
            }
        }
    }

    suspend fun sendMessage(
        groupId: Int,
        text: String,
        firebaseIdToken: String?
    ): Result<Long> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                put("groupId", groupId)
                put("text", text)
            }
            val req = buildRequest("/api/messages/send", firebaseIdToken)
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Send HTTP ${resp.code}"))
                }
                json.optLong("telegramMessageId", 0L)
            }
        }
    }

    suspend fun updateGroupPolicy(
        groupId: Int,
        policyJson: JSONObject,
        firebaseIdToken: String?
    ): Result<Boolean> = withContext(Dispatchers.IO) {
        runCatching {
            val req = buildRequest("/api/messages/policy/$groupId", firebaseIdToken)
                .put(policyJson.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Policy HTTP ${resp.code}"))
                }
                json.optBoolean("ok", true)
            }
        }
    }

    suspend fun fetchKeywords(
        groupId: Int,
        firebaseIdToken: String?
    ): Result<List<KeywordRuleItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val req = buildRequest("/api/messages/keywords?groupId=$groupId", firebaseIdToken)
                .get()
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Keywords HTTP ${resp.code}"))
                }
                val arr = json.optJSONArray("rules") ?: JSONArray()
                buildList {
                    for (i in 0 until arr.length()) {
                        val r = arr.getJSONObject(i)
                        add(
                            KeywordRuleItem(
                                id = r.optInt("id"),
                                kind = r.optString("kind", "keyword"),
                                triggerText = r.optString("triggerText", ""),
                                responseText = r.optString("responseText", ""),
                                action = r.optString("action", "reply"),
                                matchCount = r.optInt("matchCount", 0)
                            )
                        )
                    }
                }
            }
        }
    }

    suspend fun fetchModLogs(
        groupId: Int,
        firebaseIdToken: String?
    ): Result<List<ModLogItem>> = withContext(Dispatchers.IO) {
        runCatching {
            val req = buildRequest("/api/messages/mod-logs?groupId=$groupId&limit=30", firebaseIdToken)
                .get()
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "ModLogs HTTP ${resp.code}"))
                }
                val arr = json.optJSONArray("logs") ?: JSONArray()
                buildList {
                    for (i in 0 until arr.length()) {
                        val l = arr.getJSONObject(i)
                        add(
                            ModLogItem(
                                id = l.optInt("id"),
                                action = l.optString("action", "event"),
                                actorName = l.optString("actorName", "System"),
                                reason = l.optString("reason", ""),
                                createdAt = l.optString("createdAt", "")
                            )
                        )
                    }
                }
            }
        }
    }

    suspend fun fetchPicWorkTools(firebaseIdToken: String? = null): Result<List<PicWorkToolMeta>> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/picwork/tools", firebaseIdToken).get().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "PicWork tools HTTP ${resp.code}"))
                    }
                    val arr = json.optJSONArray("tools") ?: JSONArray()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val t = arr.getJSONObject(i)
                            add(
                                PicWorkToolMeta(
                                    id = t.optString("id"),
                                    label = t.optString("label"),
                                    section = t.optString("section"),
                                    description = t.optString("description"),
                                    requiresImage = t.optBoolean("requiresImage", true),
                                    usesAi = t.optBoolean("usesAi", false)
                                )
                            )
                        }
                    }
                }
            }
        }

    suspend fun fetchPicWorkUsage(firebaseIdToken: String? = null): Result<PicWorkUsageInfo> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/picwork/usage", firebaseIdToken).get().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "PicWork usage HTTP ${resp.code}"))
                    }
                    PicWorkUsageInfo(
                        dailyUsed = json.optInt("dailyUsed", 0),
                        dailyLimit = json.optInt("dailyLimit", 50),
                        remainingToday = json.optInt("remainingToday", 50),
                        allTimeEdits = json.optInt("allTimeEdits", 0)
                    )
                }
            }
        }

    suspend fun fetchPicWorkHistory(firebaseIdToken: String? = null): Result<List<PicWorkHistoryItem>> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/picwork/history?limit=20", firebaseIdToken).get().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "PicWork history HTTP ${resp.code}"))
                    }
                    val arr = json.optJSONArray("history") ?: JSONArray()
                    buildList {
                        for (i in 0 until arr.length()) {
                            val h = arr.getJSONObject(i)
                            add(
                                PicWorkHistoryItem(
                                    id = h.optInt("id"),
                                    tool = h.optString("tool"),
                                    studioSection = h.optString("studioSection", "studio"),
                                    outputFormat = h.optString("outputFormat", "png"),
                                    outputWidth = h.optInt("outputWidth", 0),
                                    outputHeight = h.optInt("outputHeight", 0),
                                    summary = h.optString("summary", ""),
                                    createdAt = h.optString("createdAt", "")
                                )
                            )
                        }
                    }
                }
            }
        }

    suspend fun deletePicWorkHistory(id: Int, firebaseIdToken: String? = null): Result<Boolean> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = buildRequest("/api/picwork/history/$id", firebaseIdToken).delete().build()
                http.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "Delete history HTTP ${resp.code}"))
                    }
                    json.optBoolean("ok", true)
                }
            }
        }

    suspend fun processPicWork(
        imageBase64: String?,
        tool: String,
        options: Map<String, Any> = emptyMap(),
        firebaseIdToken: String? = null
    ): Result<PicWorkResultPayload> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                if (!imageBase64.isNullOrBlank()) {
                    put("imageBase64", imageBase64)
                }
                put("tool", tool)
                put("source", "android")
                put("options", JSONObject(options))
            }
            val req = buildRequest("/api/picwork/process", firebaseIdToken)
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    val msg = json.optString("error", "PIC WORK HTTP ${resp.code}")
                    error(msg)
                }
                val paletteArr = json.optJSONArray("paletteColors")
                val colors = buildList {
                    if (paletteArr != null) {
                        for (i in 0 until paletteArr.length()) {
                            add(paletteArr.optString(i))
                        }
                    }
                }
                val usageObj = json.optJSONObject("usage")
                val usageInfo = if (usageObj != null) {
                    PicWorkUsageInfo(
                        dailyUsed = usageObj.optInt("dailyUsed", 0),
                        dailyLimit = usageObj.optInt("dailyLimit", 50),
                        remainingToday = usageObj.optInt("remainingToday", 0),
                        allTimeEdits = usageObj.optInt("totalCount", 0)
                    )
                } else null

                PicWorkResultPayload(
                    ok = json.optBoolean("ok", true),
                    editId = if (json.has("editId") && !json.isNull("editId")) json.optInt("editId") else null,
                    imageDataUrl = json.optString("imageDataUrl"),
                    summary = json.optString("summary"),
                    width = json.optInt("width"),
                    height = json.optInt("height"),
                    paletteColors = colors,
                    usage = usageInfo
                )
            }
        }
    }

    suspend fun generateQrCode(
        text: String,
        theme: String = "gold",
        firebaseIdToken: String? = null
    ): Result<QrCodeResult> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                put("text", text)
                put("theme", theme)
            }
            val req = buildRequest("/api/group-systems/tools/qr", firebaseIdToken)
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "QR HTTP ${resp.code}"))
                }
                QrCodeResult(
                    pngDataUrl = json.optString("pngDataUrl"),
                    svg = json.optString("svg"),
                    themeLabel = json.optString("themeLabel", theme)
                )
            }
        }
    }

    suspend fun translateText(
        text: String,
        targetLang: String = "en",
        firebaseIdToken: String? = null
    ): Result<TranslateResult> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                put("text", text)
                put("targetLang", targetLang)
            }
            val req = buildRequest("/api/group-systems/tools/translate", firebaseIdToken)
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Translate HTTP ${resp.code}"))
                }
                TranslateResult(
                    translated = json.optString("translated"),
                    targetLang = json.optString("targetLang", targetLang),
                    detectedSourceLang = json.optString("detectedSourceLang").takeIf { it.isNotBlank() && it != "null" }
                )
            }
        }
    }

    suspend fun fetchGroupSystemsOverview(
        groupId: Int? = null,
        firebaseIdToken: String? = null
    ): Result<GroupSystemsOverviewPayload> = withContext(Dispatchers.IO) {
        runCatching {
            val suffix = if (groupId != null) "?groupId=$groupId" else ""
            val req = buildRequest("/api/group-systems/overview$suffix", firebaseIdToken).get().build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Group systems HTTP ${resp.code}"))
                }
                val sel = json.optJSONObject("selectedGroup")
                val eventsArr = json.optJSONArray("events") ?: JSONArray()
                val remindersArr = json.optJSONArray("reminders") ?: JSONArray()
                val reportsArr = json.optJSONArray("reports") ?: JSONArray()

                val events = buildList {
                    for (i in 0 until eventsArr.length()) {
                        val e = eventsArr.getJSONObject(i)
                        add(
                            GroupEventLogItem(
                                id = e.optInt("id"),
                                eventType = e.optString("eventType", "event"),
                                actorName = e.optString("actorName", "System"),
                                summary = e.optString("summary", ""),
                                createdAt = e.optString("createdAt", "")
                            )
                        )
                    }
                }
                val reminders = buildList {
                    for (i in 0 until remindersArr.length()) {
                        val r = remindersArr.getJSONObject(i)
                        add(
                            ReminderItem(
                                id = r.optInt("id"),
                                messageText = r.optString("messageText", ""),
                                runAt = r.optString("runAt", ""),
                                status = r.optString("status", "pending")
                            )
                        )
                    }
                }
                var openReports = 0
                for (i in 0 until reportsArr.length()) {
                    if (reportsArr.getJSONObject(i).optString("status") == "open") {
                        openReports++
                    }
                }

                GroupSystemsOverviewPayload(
                    selectedGroupId = sel?.optInt("id"),
                    selectedGroupTitle = sel?.optString("title"),
                    events = events,
                    reminders = reminders,
                    openReportsCount = openReports
                )
            }
        }
    }

    suspend fun createReminder(
        groupId: Int,
        delayMinutes: Int,
        messageText: String,
        firebaseIdToken: String?
    ): Result<ReminderItem> = withContext(Dispatchers.IO) {
        runCatching {
            val payload = JSONObject().apply {
                put("groupId", groupId)
                put("delayMinutes", delayMinutes)
                put("messageText", messageText)
            }
            val req = buildRequest("/api/group-systems/reminders", firebaseIdToken)
                .post(payload.toString().toRequestBody(jsonMediaType))
                .build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = JSONObject(raw)
                if (!resp.isSuccessful) {
                    error(json.optString("error", "Reminder HTTP ${resp.code}"))
                }
                val r = json.getJSONObject("reminder")
                ReminderItem(
                    id = r.optInt("id"),
                    messageText = r.optString("messageText"),
                    runAt = r.optString("runAt"),
                    status = r.optString("status", "pending")
                )
            }
        }
    }

    suspend fun fetchSystemHealth(): Result<JSONObject> = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder().url("$baseUrl/api/health").get().build()
            http.newCall(req).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) error("Health HTTP ${resp.code}")
                JSONObject(raw)
            }
        }
    }
}
