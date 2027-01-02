package com.auv.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
data class TvBoxSite(
    val key: String = "",
    val name: String = "",
    val siteType: Int = 1,
    val api: String = "",
    val searchable: Boolean = true,
    val quickSearch: Boolean = true,
    val filterable: Boolean = false,
    val ext: String? = null,
    val jar: String? = null,
    val playUrl: String? = null,
    val timeout: Int = 15,
    val categories: List<String> = emptyList(),
    val capability: String? = null,
) {
    val isAggregatePan: Boolean
        get() {
            val s = "$key $name $api".lowercase()
            return s.contains("juhepan") ||
                s.contains("jhpan") ||
                s.contains("pansou") ||
                s.contains("ypanso") ||
                s.contains("bpanso") ||
                s.contains("聚合盘") ||
                s.contains("聚合网盘") ||
                s.contains("全盘") ||
                s.contains("盘搜") ||
                s.contains("四盘")
        }
}

@Serializable
data class TvBoxLiveSource(
    val name: String = "电视直播",
    val sourceType: Int = 0,
    val url: String = "",
    val ua: String? = null,
    val epg: String? = null,
    val logo: String? = null,
)

@Serializable
data class MultiRepoEntry(
    val name: String = "",
    val url: String = "",
)

@Serializable
data class TvBoxSubscription(
    val sourceUrl: String = "",
    val normalizedUrl: String = "",
    val spider: String? = null,
    val wallpaper: String? = null,
    val logo: String? = null,
    val sites: List<TvBoxSite> = emptyList(),
    val lives: List<TvBoxLiveSource> = emptyList(),
    val flags: List<String> = emptyList(),
    val hosts: List<String> = emptyList(),
    val ads: List<String> = emptyList(),
    val unwrapLayers: List<String> = emptyList(),
    val loadedAtMs: Long = 0L,
)

@Serializable
data class LoadedConfigEnvelope(
    val kind: String = "single",
    val subscription: TvBoxSubscription? = null,
    val repos: List<MultiRepoEntry> = emptyList(),
    @SerialName("source_url") val sourceUrl: String? = null,
    @SerialName("unwrap_layers") val unwrapLayers: List<String> = emptyList(),
)

@Serializable
data class VodCategory(
    @SerialName("type_id") val typeId: String = "",
    @SerialName("type_name") val typeName: String = "",
)

@Serializable
data class VodItem(
    @SerialName("vod_id") val vodId: String = "",
    @SerialName("vod_name") val vodName: String = "",
    @SerialName("vod_pic") val vodPic: String = "",
    @SerialName("vod_remarks") val vodRemarks: String? = null,
    @SerialName("vod_year") val vodYear: String? = null,
    @SerialName("vod_score") val vodScore: String? = null,
    @SerialName("vod_tag") val vodTag: String? = null,
    @SerialName("site_key") val siteKey: String = "",
    @SerialName("site_name") val siteName: String = "",
    @SerialName("is_meta_search") val isMetaSearch: Boolean = false,
)

@Serializable
data class HomePayload(
    val categories: List<VodCategory> = emptyList(),
    val recommend: List<VodItem> = emptyList(),
)

@Serializable
data class CategoryPayload(
    val list: List<VodItem> = emptyList(),
    val page: Int = 1,
    @SerialName("page_count") val pageCount: Int = 1,
)

@Serializable
data class VodEpisode(
    val name: String = "",
    val subLabel: String? = null,
    val url: String = "",
    val is4k: Boolean = false,
    val isMkv: Boolean = false,
    val isMagnet: Boolean = false,
    val netdiskType: String? = null,
    val requiresAuth: Boolean = false,
    val headers: Map<String, String> = emptyMap(),
)

@Serializable
data class VodPlayLine(
    val name: String = "",
    val siteKey: String = "",
    val siteName: String = "",
    val upstreamHost: String? = null,
    val streamFingerprint: String? = null,
    val cloudProvider: String? = null,
    val shareUrl: String? = null,
    val episodes: List<VodEpisode> = emptyList(),
)

@Serializable
data class VodDetail(
    @SerialName("vod_id") val vodId: String = "",
    @SerialName("vod_name") val vodName: String = "",
    @SerialName("vod_pic") val vodPic: String = "",
    @SerialName("type_name") val typeName: String? = null,
    @SerialName("vod_year") val vodYear: String? = null,
    @SerialName("vod_area") val vodArea: String? = null,
    @SerialName("vod_remarks") val vodRemarks: String? = null,
    @SerialName("vod_score") val vodScore: String? = null,
    @SerialName("vod_actor") val vodActor: String? = null,
    @SerialName("vod_director") val vodDirector: String? = null,
    @SerialName("vod_content") val vodContent: String? = null,
    @SerialName("site_key") val siteKey: String = "",
    @SerialName("site_name") val siteName: String = "",
    @SerialName("play_lines") val playLines: List<VodPlayLine> = emptyList(),
)

@Serializable
data class AggregatePanResourceItem(
    val provider: String? = null,
    val title: String = "",
    val url: String = "",
    val datetime: String? = null,
    val pic: String? = null,
    val passcode: String? = null,
    val source: String? = null,
)

@Serializable
data class AggregatePanDriveGroup(
    val provider: String? = null,
    val brandName: String = "",
    val alias: String = "",
    val items: List<AggregatePanResourceItem> = emptyList(),
)

@Serializable
data class LiveLine(
    val label: String = "",
    val url: String = "",
    val ua: String? = null,
    val referer: String? = null,
)

@Serializable
data class LiveChannel(
    val id: String = "",
    val name: String = "",
    val group: String = "",
    val logo: String? = null,
    val lines: List<LiveLine> = emptyList(),
)

@Serializable
data class LiveGroup(
    val name: String = "",
    val channels: List<LiveChannel> = emptyList(),
)

@Serializable
data class CustomLiveResolveResult(
    val sources: List<TvBoxLiveSource> = emptyList(),
    val fromSubscription: Boolean = false,
)

@Serializable
data class ExternalSubtitle(
    val url: String = "",
    val name: String = "",
    val lang: String? = null,
    val format: String? = null,
)

@Serializable
data class VodSkipConfig(
    val introSec: Int = 0,
    val outroSec: Int = 0,
    val updatedAtMs: Long = 0L,
)

object VodSkipPolicy {
    const val MAX_SKIP_SEC: Int = 600
    val PRESETS: List<Int> = listOf(0, 30, 60, 90, 120)

    fun clampSec(sec: Int): Int = when {
        sec <= 0 -> 0
        sec > MAX_SKIP_SEC -> MAX_SKIP_SEC
        else -> sec
    }

    fun resolveKey(siteKey: String, vodId: String, vodName: String): String {
        val norm = MediaTitleNormalizer.normalizeTitle(vodName)
        if (norm.isNotBlank()) return "title::$norm"
        val cleanSite = siteKey.trim()
        val cleanVod = vodId.trim()
        if (cleanSite.isNotEmpty() || cleanVod.isNotEmpty()) return "vod::$cleanSite::$cleanVod"
        return ""
    }

    fun resolveStartPositionMs(
        resumeMs: Long,
        introSec: Int,
        durationMs: Long = 0L,
    ): Long {
        if (resumeMs > 2_000L) return resumeMs
        val clampedIntro = clampSec(introSec)
        if (clampedIntro <= 0) return 0L
        val introMs = clampedIntro * 1_000L
        if (durationMs > 0L && introMs >= durationMs - 10_000L) return 0L
        return introMs
    }

    fun shouldAutoSkipOutro(
        outroSec: Int,
        introSec: Int,
        positionMs: Long,
        durationMs: Long,
        hasNextEpisode: Boolean,
    ): Boolean {
        if (!hasNextEpisode || outroSec <= 0) return false
        if (durationMs <= 60_000L) return false
        val outroMs = clampSec(outroSec) * 1_000L
        if (outroMs <= 0L || outroMs >= durationMs - 15_000L) return false
        val minPosMs = maxOf(5_000L, (clampSec(introSec) + 3) * 1_000L)
        if (positionMs <= minPosMs) return false
        return durationMs - positionMs <= outroMs
    }

    fun formatBadgeLabel(sec: Int): String {
        val s = clampSec(sec)
        if (s <= 0) return "关闭"
        if (s < 60 || s in PRESETS) return "${s}秒"
        return "${s / 60}:${(s % 60).toString().padStart(2, '0')}"
    }
}

@Serializable
data class ResolvedStream(
    val streamUrl: String = "",
    val rawUrl: String = "",
    val upstreamHost: String = "",
    val format: String = "hls",
    val resolutionLabel: String? = null,
    val headers: Map<String, String> = emptyMap(),
    val subtitles: List<ExternalSubtitle> = emptyList(),
)

@Serializable
data class CloudCredentials(
    val quarkCookie: String = "",
    val quarkNickname: String? = null,
    val ucCookie: String = "",
    val ucNickname: String? = null,
    val aliRefreshToken: String = "",
    val aliNickname: String? = null,
    val baiduCookie: String = "",
    val baiduNickname: String? = null,
    val pan123Token: String = "",
    val pan123Nickname: String? = null,
    val biliCookie: String = "",
    val biliNickname: String? = null,
)

@Serializable
data class CloudQrSession(
    val provider: String? = null,
    val sessionId: String = "",
    val qrContent: String = "",
    val qrImageUrl: String? = null,
    val extraToken: String? = null,
    val hint: String = "",
)

@Serializable
data class CloudQrPollResult(
    val status: String = "pending",
    val message: String = "",
    val credential: String? = null,
    val nickname: String? = null,
)

@Serializable
data class CloudFileItem(
    val fid: String = "",
    val fileName: String = "",
    val isDir: Boolean = false,
    val sizeBytes: Long = 0L,
    val updatedAtMs: Long = 0L,
    val extraId: String? = null,
    val playUrl: String? = null,
)

@Serializable
data class LanPushPayload(
    val vodSubUrl: String? = null,
    val liveSubUrl: String? = null,
    val quarkCookie: String? = null,
    val ucCookie: String? = null,
    val baiduCookie: String? = null,
    val aliRefreshToken: String? = null,
    val pan123Token: String? = null,
    val biliCookie: String? = null,
)

@Serializable
data class WatchHistoryItem(
    val id: String,
    val vodId: String,
    val vodName: String,
    val vodPic: String,
    val siteKey: String,
    val siteName: String,
    val lineIndex: Int,
    val lineName: String,
    val episodeIndex: Int,
    val episodeName: String,
    val episodeUrl: String = "",
    val lineSiteKey: String = "",
    val positionMs: Long,
    val durationMs: Long,
    val updatedAtMs: Long,
    val normKey: String = "",
    val deleted: Boolean = false,
)

// =========================================================================
// Site Health Patrol, 24h Circuit Breaker & 256KB First-Segment Stream Probe
// =========================================================================

@Serializable
data class SiteProbeOutcome(
    val siteKey: String = "",
    val siteName: String = "",
    val alive: Boolean = true,
    val latencyMs: Long = 0L,
    val score: Int = 100,
    val consecutiveFailures: Int = 0,
    val cooldownUntilMs: Long = 0L,
    val error: String? = null,
)

@Serializable
data class SiteWithHealth(
    val site: TvBoxSite = TvBoxSite(),
    val alive: Boolean = true,
    val inCooldown: Boolean = false,
    val score: Int = 100,
    val avgLatencyMs: Long = 0L,
    val consecutiveFailures: Int = 0,
    val cooldownUntilMs: Long = 0L,
)

@Serializable
data class PlayProbeCandidateInput(
    val candidateId: String,
    val siteKey: String,
    val episodeUrl: String,
    val headers: Map<String, String> = emptyMap(),
)

@Serializable
data class StreamProbeResult(
    val candidateId: String = "",
    val siteKey: String = "",
    val probeUrl: String = "",
    val alive: Boolean = false,
    val ttfbMs: Long = 0L,
    val bytesRead: Long = 0L,
    val elapsedMs: Long = 0L,
    val speedKbps: Long = 0L,
    val speedLabel: String = "不可用",
    val streamKind: String = "",
    val error: String? = null,
)

// =========================================================================
// Series Follow & Real Main-Feature Episode Update Detection
// =========================================================================

@Serializable
data class FollowedSeriesItem(
    val normKey: String = "",
    val title: String = "",
    val poster: String = "",
    val knownMaxEpisode: Int = 0,
    val latestEpisodeCount: Int = 0,
    val latestEpisodeName: String = "",
    val hasUnreadUpdate: Boolean = false,
    val preferredSiteKeys: List<String> = emptyList(),
    val lastBestSiteKey: String? = null,
    val lastBestSiteName: String? = null,
    val lastBestVodId: String? = null,
    val addedAt: Long = 0L,
    val updatedAt: Long = 0L,
    val deleted: Boolean = false,
)

@Serializable
data class FollowCheckInput(
    val normKey: String,
    val title: String,
    val poster: String = "",
    val knownMaxEpisode: Int = 0,
    val preferredSiteKeys: List<String> = emptyList(),
)

@Serializable
data class FollowUpdateCheckItem(
    val normKey: String = "",
    val title: String = "",
    val knownMaxEpisode: Int = 0,
    val latestEpisodeCount: Int = 0,
    val latestEpisodeName: String = "",
    val hasUpdate: Boolean = false,
    val bestSiteKey: String? = null,
    val bestSiteName: String? = null,
    val bestVodId: String? = null,
    val checkedSites: Int = 0,
    val checkedAtMs: Long = 0L,
)

// =========================================================================
// Personal Netdisk Multi-Device Sync Protocol v2 (Zero Third-Party Server)
// =========================================================================

enum class SyncDriveProvider(
    val key: String,
    val displayName: String,
    val shortName: String,
    val usesAccountPassword: Boolean = false,
) {
    QUARK("quark", "夸克网盘", "夸克"),
    UC("uc", "UC 网盘", "UC"),
    ALI("ali", "阿里云盘", "阿里"),
    BAIDU("baidu", "百度网盘", "百度"),
    PAN123("pan123", "123 云盘", "123", usesAccountPassword = true);

    companion object {
        fun fromKey(raw: String?): SyncDriveProvider? =
            entries.firstOrNull { it.key.equals(raw?.trim(), ignoreCase = true) }
    }
}

data class LoggedInSyncDrive(
    val provider: SyncDriveProvider,
    val nickname: String? = null,
)

@Serializable
data class SyncedDeviceInfo(
    val deviceId: String = "",
    val name: String = "",
    val platform: String = "mobile", // "web" | "desktop" | "mobile" | "tv"
    val pairedAt: Long = 0L,
    val lastSeenAt: Long = 0L,
)

@Serializable
data class NetdiskSyncStatus(
    val deviceId: String = "",
    val deviceName: String = "",
    val platform: String = "mobile",
    val syncDriveProvider: String? = null,
    val syncGroupId: String? = null,
    val linkedDevices: List<SyncedDeviceInfo> = emptyList(),
    val lastVersion: Long = 0L,
    val lastSyncedAtMs: Long = 0L,
) {
    val providerEnum: SyncDriveProvider?
        get() = SyncDriveProvider.fromKey(syncDriveProvider)

    val hasSelectedDrive: Boolean
        get() = providerEnum != null

    val isLinked: Boolean
        get() = hasSelectedDrive && !syncGroupId.isNullOrBlank()

    val otherDevices: List<SyncedDeviceInfo>
        get() = linkedDevices.filter { it.deviceId.isNotBlank() && it.deviceId != deviceId }

    val hasOtherDevices: Boolean
        get() = otherDevices.isNotEmpty()
}

@Serializable
data class PairingCodeSession(
    val code: String = "",
    val groupId: String = "",
    val expiresAtMs: Long = 0L,
    val stateVersion: Long = 0L,
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val state: SyncStateV2? = null,
    val syncedDriveProvider: String? = null,
)

@Serializable
data class NetdiskPairingPollResult(
    val status: String = "waiting", // "waiting" | "claimed" | "expired"
    val claimed: Boolean = false,
    val expired: Boolean = false,
    val claimedByDeviceId: String? = null,
    val claimedAt: Long? = null,
    val groupId: String = "",
    val stateVersion: Long = 0L,
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val state: SyncStateV2? = null,
    val syncedDriveProvider: String? = null,
    val credentialsUpdated: Boolean = false,
    val aiConfigUpdated: Boolean = false,
)

@Serializable
data class NetdiskPairingClaimResult(
    val status: String = "paired", // "paired" | "conflict"
    val groupId: String = "",
    val localVodUrl: String? = null,
    val remoteVodUrl: String? = null,
    val localLiveUrl: String? = null,
    val remoteLiveUrl: String? = null,
    val remoteState: SyncStateV2? = null,
    val mergedState: SyncStateV2? = null,
    val stateVersion: Long = 0L,
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val overwroteLocal: Boolean = false,
    val syncedDriveProvider: String? = null,
    val credentialsUpdated: Boolean = false,
    val aiConfigUpdated: Boolean = false,
)

@Serializable
data class NetdiskSyncResult(
    val removed: Boolean = false,
    val pushed: Boolean = false,
    val remoteFound: Boolean = false,
    val groupId: String = "",
    val version: Long = 0L,
    val updatedAt: Long = 0L,
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val mergedState: SyncStateV2 = SyncStateV2(),
)

@Serializable
data class NetdiskRemoveDeviceResult(
    val removed: Boolean = false,
    val groupId: String = "",
    val version: Long = 0L,
    val devices: List<SyncedDeviceInfo> = emptyList(),
)

// =========================================================================
// Multi-Device E2EE AI Provider Configuration & Trust-Chain Status
// =========================================================================

const val MAX_AI_DISCOVER_BATCH_SIZE: Int = 9

enum class AiProviderPresetOption(
    val id: String,
    val label: String,
    val shortLabel: String,
    val defaultBaseUrl: String,
    val defaultModel: String,
    val placeholderKey: String,
) {
    DEEPSEEK(
        id = "deepseek",
        label = "DeepSeek（深度求索）",
        shortLabel = "DeepSeek",
        defaultBaseUrl = "https://api.deepseek.com/v1",
        defaultModel = "deepseek-v4-pro",
        placeholderKey = "sk-...",
    ),
    OPENAI(
        id = "openai",
        label = "OpenAI",
        shortLabel = "OpenAI",
        defaultBaseUrl = "https://api.openai.com/v1",
        defaultModel = "gpt-6.3-astra",
        placeholderKey = "sk-proj-...",
    ),
    GEMINI(
        id = "gemini",
        label = "Google Gemini",
        shortLabel = "Gemini",
        defaultBaseUrl = "https://generativelanguage.googleapis.com/v1beta/openai",
        defaultModel = "gemini-3.1-pro-preview",
        placeholderKey = "AIza...",
    ),
    ANTHROPIC(
        id = "anthropic",
        label = "Anthropic Claude",
        shortLabel = "Claude",
        defaultBaseUrl = "https://api.anthropic.com/v1",
        defaultModel = "claude-opus-5-6",
        placeholderKey = "sk-ant-...",
    ),
    XAI(
        id = "xai",
        label = "xAI（Grok）",
        shortLabel = "xAI Grok",
        defaultBaseUrl = "https://api.x.ai/v1",
        defaultModel = "grok-4.7",
        placeholderKey = "xai-...",
    ),
    DOUBAO(
        id = "doubao",
        label = "火山方舟（豆包 Doubao）",
        shortLabel = "火山方舟",
        defaultBaseUrl = "https://ark.cn-beijing.volces.com/api/v3",
        defaultModel = "doubao-seed-2-2-turbo-261215",
        placeholderKey = "ark-...",
    ),
    KIMI(
        id = "kimi",
        label = "月之暗面（Kimi）",
        shortLabel = "Kimi",
        defaultBaseUrl = "https://api.moonshot.cn/v1",
        defaultModel = "kimi-k3.1-pro",
        placeholderKey = "sk-...",
    ),
    ZHIPU(
        id = "zhipu",
        label = "智谱清言（GLM）",
        shortLabel = "智谱 GLM",
        defaultBaseUrl = "https://open.bigmodel.cn/api/paas/v4",
        defaultModel = "glm-5.3",
        placeholderKey = "...",
    ),
    MINIMAX(
        id = "minimax",
        label = "MiniMax（海螺 AI）",
        shortLabel = "MiniMax",
        defaultBaseUrl = "https://api.minimaxi.com/v1",
        defaultModel = "MiniMax-M4",
        placeholderKey = "eyJ...",
    ),
    STEPFUN(
        id = "stepfun",
        label = "阶跃星辰（StepFun）",
        shortLabel = "阶跃星辰",
        defaultBaseUrl = "https://api.stepfun.com/v1",
        defaultModel = "step-5",
        placeholderKey = "...",
    ),
    SILICONFLOW(
        id = "siliconflow",
        label = "硅基流动（SiliconFlow）",
        shortLabel = "硅基流动",
        defaultBaseUrl = "https://api.siliconflow.cn/v1",
        defaultModel = "deepseek-ai/DeepSeek-V4-Pro",
        placeholderKey = "sk-...",
    ),
    OPENROUTER(
        id = "openrouter",
        label = "OpenRouter",
        shortLabel = "OpenRouter",
        defaultBaseUrl = "https://openrouter.ai/api/v1",
        defaultModel = "anthropic/claude-opus-5-6",
        placeholderKey = "sk-or-...",
    ),
    GROQ(
        id = "groq",
        label = "Groq",
        shortLabel = "Groq",
        defaultBaseUrl = "https://api.groq.com/openai/v1",
        defaultModel = "openai/gpt-oss-120b",
        placeholderKey = "gsk_...",
    ),
    MISTRAL(
        id = "mistral",
        label = "Mistral AI",
        shortLabel = "Mistral",
        defaultBaseUrl = "https://api.mistral.ai/v1",
        defaultModel = "mistral-large-latest",
        placeholderKey = "...",
    ),
    OLLAMA(
        id = "ollama",
        label = "Ollama",
        shortLabel = "Ollama",
        defaultBaseUrl = "http://127.0.0.1:11434/v1",
        defaultModel = "qwen3:32b",
        placeholderKey = "ollama",
    ),
    CUSTOM(
        id = "custom",
        label = "自定义",
        shortLabel = "自定义",
        defaultBaseUrl = "",
        defaultModel = "",
        placeholderKey = "sk-...",
    );

    companion object {
        fun fromId(raw: String?): AiProviderPresetOption =
            entries.firstOrNull { it.id.equals(raw?.trim(), ignoreCase = true) } ?: DEEPSEEK
    }
}

@Serializable
data class AiProviderConfig(
    val providerId: String = "deepseek",
    val providerLabel: String = "DeepSeek（深度求索）",
    val baseUrl: String = "https://api.deepseek.com/v1",
    val model: String = "deepseek-v4-pro",
    val apiKey: String = "",
    val updatedAt: Long = 0L,
)

@Serializable
data class AiVaultStatusSummary(
    val configured: Boolean = false,
    val config: AiProviderConfig? = null,
    val maskedApiKey: String = "",
    val publicKeyShortId: String = "",
    val signPublicKey: String = "",
    val encPublicKey: String = "",
    val trustedDeviceCount: Int = 1,
    val trustedDeviceIds: List<String> = emptyList(),
    val syncedWithNetdisk: Boolean = false,
)

@Serializable
data class AiConnectionTestResult(
    val ok: Boolean = false,
    val latencyMs: Long = 0L,
    val model: String = "",
    val replyPreview: String = "",
    val error: String? = null,
)

@Serializable
data class AiSmartSearchCandidate(
    val title: String = "",
    val year: String = "",
    val category: String = "",
    val reason: String = "",
    val poster: String = "",
    val score: String = "",
)

@Serializable
data class AiSmartSearchResult(
    val summary: String = "",
    val candidates: List<AiSmartSearchCandidate> = emptyList(),
    val hasMore: Boolean = false,
    val model: String = "",
    val latencyMs: Long = 0L,
)

@Serializable
data class LanAiSearchCandidateView(
    val title: String = "",
    val year: String = "",
    val category: String = "",
    val reason: String = "",
)

@Serializable
data class LanAiSearchStatus(
    val seq: Long = 0L,
    val phase: String = "idle", // "idle" | "thinking" | "ready" | "error"
    val prompt: String = "",
    val summary: String = "",
    val hasMore: Boolean = false,
    val noMoreNotice: Boolean = false,
    val error: String? = null,
    val selectedTitle: String? = null,
    val candidates: List<LanAiSearchCandidateView> = emptyList(),
)

@Serializable
data class SyncedSubscriptions(
    val vodUrl: String = "",
    val liveUrl: String = "",
    val updatedAt: Long = 0L,
)

@Serializable
data class SyncedHistoryItem(
    val normKey: String = "",
    val title: String = "",
    val poster: String = "",
    val siteKey: String = "",
    val siteName: String = "",
    val vodId: String = "",
    val lineIndex: Int = 0,
    val lineName: String = "",
    val episodeIndex: Int = 0,
    val episodeName: String = "",
    val episodeUrl: String = "",
    val lineSiteKey: String = "",
    val positionSec: Double = 0.0,
    val durationSec: Double = 0.0,
    val updatedAt: Long = 0L,
    val deleted: Boolean = false,
)

@Serializable
data class SyncedFollowItem(
    val normKey: String = "",
    val title: String = "",
    val poster: String = "",
    val knownMaxEpisode: Int = 0,
    val latestEpisodeCount: Int = 0,
    val latestEpisodeName: String = "",
    val hasUnreadUpdate: Boolean = false,
    val preferredSiteKeys: List<String> = emptyList(),
    val lastBestSiteKey: String? = null,
    val lastBestSiteName: String? = null,
    val lastBestVodId: String? = null,
    val addedAt: Long = 0L,
    val updatedAt: Long = 0L,
    val deleted: Boolean = false,
)

@Serializable
data class SyncedSiteHealth(
    val score: Int = 100,
    val avgLatencyMs: Long = 0L,
    val cooldownUntil: Long = 0L,
    val updatedAt: Long = 0L,
)

@Serializable
data class SyncStateV2(
    val schemaVersion: Int = 2,
    val groupId: String = "",
    val version: Long = 0L,
    val updatedAt: Long = 0L,
    val subscriptions: SyncedSubscriptions? = null,
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val history: List<SyncedHistoryItem> = emptyList(),
    val follows: List<SyncedFollowItem> = emptyList(),
    val siteHealth: Map<String, SyncedSiteHealth> = emptyMap(),
)

data class SyncApplySummary(
    val vodUrlToReload: String? = null,
    val liveUrlToReload: String? = null,
    val historyCount: Int = 0,
    val followCount: Int = 0,
    val version: Long = 0L,
    val syncedAtMs: Long = 0L,
    val groupId: String = "",
    val devices: List<SyncedDeviceInfo> = emptyList(),
    val removedFromGroup: Boolean = false,
)

enum class PairingConflictBranch {
    ONE_SIDE_EMPTY_AUTO_MERGE,
    SAME_SOURCE_AUTO_MERGE,
    CONFLICT_PROMPT_OVERWRITE,
}

data class PendingPairingOverwriteSession(
    val code: String,
    val provider: String,
    val groupId: String,
    val localVodUrl: String,
    val remoteVodUrl: String,
    val localLiveUrl: String,
    val remoteLiveUrl: String,
    val remoteState: SyncStateV2,
    val stateVersion: Long,
    val devices: List<SyncedDeviceInfo>,
)

sealed interface ClaimPairingOutcome {
    data class Paired(val summary: SyncApplySummary) : ClaimPairingOutcome
    data class RequiresOverwriteConfirm(val pending: PendingPairingOverwriteSession) : ClaimPairingOutcome
}

object SyncClockAnchor {
    const val PAIR_TTL_SECONDS: Long = 300L
    const val PAIR_TTL_MS: Long = PAIR_TTL_SECONDS * 1000L
    private const val SKEW_TOLERANCE_MS: Long = 30_000L

    fun anchorExpiresAtMs(rawExpiresAtMs: Long, localNowMs: Long = System.currentTimeMillis()): Long {
        val localExpected = localNowMs + PAIR_TTL_MS
        val candidate = if (rawExpiresAtMs > 0L && kotlin.math.abs(rawExpiresAtMs - localExpected) <= SKEW_TOLERANCE_MS) {
            rawExpiresAtMs
        } else {
            localExpected
        }
        return candidate.coerceIn(localNowMs + 1_000L, localExpected)
    }

    fun remainingSeconds(expiresAtMs: Long, localNowMs: Long = System.currentTimeMillis()): Long =
        ((expiresAtMs - localNowMs) / 1000L).coerceIn(0L, PAIR_TTL_SECONDS)
}

object SyncSourceMatcher {
    fun normalizeSourceUrl(raw: String?): String {
        val trimmed = raw.orEmpty().trim().trimEnd('/')
        if (trimmed.isEmpty()) return ""
        return runCatching {
            val uri = java.net.URI(trimmed)
            val scheme = uri.scheme?.lowercase() ?: return@runCatching trimmed
            val rawHost = uri.rawAuthority?.substringAfter('@')?.substringBefore(':')
                ?: uri.host
                ?: return@runCatching trimmed
            val asciiHost = java.net.IDN.toASCII(rawHost).lowercase()
            val portPart = if (uri.port != -1) ":${uri.port}" else ""
            val pathPart = (uri.rawPath ?: "").trimEnd('/')
            val queryPart = uri.rawQuery?.let { "?$it" }.orEmpty()
            "$scheme://$asciiHost$portPart$pathPart$queryPart"
        }.getOrElse {
            // Fallback for non-ASCII hostnames rejected by java.net.URI (e.g. http://www.饭太硬.cc/tv)
            val match = Regex("^(https?)://([^/?#]+)(.*)$", RegexOption.IGNORE_CASE).matchEntire(trimmed)
                ?: return@getOrElse trimmed
            val scheme = match.groupValues[1].lowercase()
            val authority = match.groupValues[2]
            val rest = match.groupValues[3].trimEnd('/')
            val hostPart = authority.substringBefore(':')
            val portPart = authority.substringAfter(':', "").let { if (it.isNotEmpty()) ":$it" else "" }
            val asciiHost = runCatching { java.net.IDN.toASCII(hostPart).lowercase() }.getOrDefault(hostPart.lowercase())
            "$scheme://$asciiHost$portPart$rest"
        }
    }

    fun isSameSourceUrl(a: String?, b: String?): Boolean =
        normalizeSourceUrl(a) == normalizeSourceUrl(b)

    fun classifyPairing(
        localVodUrl: String?,
        localLiveUrl: String?,
        remoteSubs: SyncedSubscriptions?,
    ): PairingConflictBranch {
        val lVod = normalizeSourceUrl(localVodUrl)
        val lLive = normalizeSourceUrl(localLiveUrl)
        val rVod = normalizeSourceUrl(remoteSubs?.vodUrl)
        val rLive = normalizeSourceUrl(remoteSubs?.liveUrl)

        val localEmpty = lVod.isEmpty() && lLive.isEmpty()
        val remoteEmpty = rVod.isEmpty() && rLive.isEmpty()
        if (localEmpty || remoteEmpty) {
            return PairingConflictBranch.ONE_SIDE_EMPTY_AUTO_MERGE
        }
        val vodSame = lVod == rVod
        val liveCompatible = (lLive == rLive) || lLive.isEmpty() || rLive.isEmpty()
        return if (vodSame && liveCompatible) {
            PairingConflictBranch.SAME_SOURCE_AUTO_MERGE
        } else {
            PairingConflictBranch.CONFLICT_PROMPT_OVERWRITE
        }
    }
}

data class LiveSelectionTarget(
    val groupIdx: Int,
    val channelIdx: Int,
    val channel: LiveChannel,
)

/**
 * Deterministic live source fallback & channel preservation policy shared by Mobile and TV.
 * - Explicit user source switches (`allowFallback = false`) NEVER silently snap back to source 0.
 * - Cold bootstrap (`allowFallback = true`) tries remaining sources only when no playlist is loaded yet.
 * - Background/sync reloads preserve the user's currently playing channel whenever it still exists.
 */
object LiveSourceLoadPolicy {
    fun candidateIndices(requestedIdx: Int, totalSources: Int, allowFallback: Boolean): List<Int> {
        if (totalSources <= 0 || requestedIdx !in 0 until totalSources) return emptyList()
        if (!allowFallback) return listOf(requestedIdx)
        return listOf(requestedIdx) + (0 until totalSources).filter { it != requestedIdx }
    }

    fun findGroupIndexForChannel(
        groups: List<LiveGroup>,
        channel: LiveChannel,
        preferredGroupIdx: Int = 0,
    ): Int {
        if (groups.isEmpty()) return 0
        if (preferredGroupIdx in groups.indices) {
            val preferred = groups[preferredGroupIdx]
            if (preferred.channels.any { it.id == channel.id || (it.name == channel.name && it.group == channel.group) }) {
                return preferredGroupIdx
            }
        }
        val byId = groups.indexOfFirst { g -> g.channels.any { it.id == channel.id } }
        if (byId >= 0) return byId
        val byGroupAndName = groups.indexOfFirst { g ->
            g.name == channel.group && g.channels.any { it.name == channel.name }
        }
        if (byGroupAndName >= 0) return byGroupAndName
        return preferredGroupIdx.coerceIn(0, groups.lastIndex)
    }

    fun resolveSelection(
        groups: List<LiveGroup>,
        currentChannel: LiveChannel?,
        currentGroupIdx: Int = 0,
        preserveSelection: Boolean = false,
    ): LiveSelectionTarget? {
        if (groups.isEmpty()) return null
        if (preserveSelection && currentChannel != null) {
            val gIdx = findGroupIndexForChannel(groups, currentChannel, currentGroupIdx)
            val grp = groups.getOrNull(gIdx)
            if (grp != null) {
                val cIdx = grp.channels.indexOfFirst { it.id == currentChannel.id }
                    .takeIf { it >= 0 }
                    ?: grp.channels.indexOfFirst { it.name == currentChannel.name }
                if (cIdx >= 0) {
                    return LiveSelectionTarget(gIdx, cIdx, grp.channels[cIdx])
                }
            }
            for ((idx, grpItem) in groups.withIndex()) {
                val cIdx = grpItem.channels.indexOfFirst { it.id == currentChannel.id || it.name == currentChannel.name }
                if (cIdx >= 0) {
                    return LiveSelectionTarget(idx, cIdx, grpItem.channels[cIdx])
                }
            }
        }
        for ((idx, grp) in groups.withIndex()) {
            val first = grp.channels.firstOrNull()
            if (first != null) {
                return LiveSelectionTarget(idx, 0, first)
            }
        }
        return null
    }
}

data class SearchSiteFilterOption(
    val siteKey: String,
    val displayName: String,
    val count: Int,
)

data class StreamingSearchUpdate(
    val results: List<VodItem>,
    val completedSites: Int,
    val totalSites: Int,
)

/**
 * Strips leading/trailing emojis and noisy TVBox decorators (`┃不卡`, `┃4K弹幕`, `┃秒播`, etc.)
 * so source badges and filter pills stay clean and compact across Mobile and TV.
 */
fun cleanSiteDisplayName(raw: String?, compact: Boolean = true): String {
    val strippedHtml = raw.orEmpty()
        .replace("\uFFFD", "")
        .replace(Regex("<[^>]*>"), "")
        .trim()
    if (strippedHtml.isEmpty()) return ""

    fun isLeadingOrTrailingDecor(cp: Int): Boolean {
        if (Character.isWhitespace(cp)) return true
        return cp in 0x1F100..0x1FAFF ||
            cp in 0x2600..0x27BF ||
            cp in 0x2300..0x23FF ||
            cp == 0xFE0F ||
            cp == 0x200D ||
            cp == '┃'.code ||
            cp == '|'.code ||
            cp == '丨'.code ||
            cp == '•'.code ||
            cp == '·'.code ||
            cp == '【'.code ||
            cp == '】'.code ||
            cp == '['.code ||
            cp == ']'.code
    }

    var start = 0
    while (start < strippedHtml.length) {
        val cp = strippedHtml.codePointAt(start)
        if (!isLeadingOrTrailingDecor(cp)) break
        start += Character.charCount(cp)
    }
    var end = strippedHtml.length
    while (end > start) {
        val cp = strippedHtml.codePointBefore(end)
        if (!isLeadingOrTrailingDecor(cp)) break
        end -= Character.charCount(cp)
    }

    var cleaned = strippedHtml.substring(start, end).trim()
    if (compact) {
        cleaned = cleaned
            .replace(
                Regex("\\s*(?:[┃|丨•·]\\s*(?:4K[^┃|丨•·]*|直连|网盘|云盘|APP|影视|官方|弹幕|不卡|秒播|多线|磁力|搜搜|四盘|夸父|嘟嘟|港剧|外剧|动漫)|\\s*\\[[^\\]]*\\])\\s*$", RegexOption.IGNORE_CASE),
                "",
            )
            .replace(Regex("^(?:影视|官源|动漫|网盘)\\s*[┃|丨•·]\\s*", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\s*[┃|丨•·]\\s*"), " · ")
            .trim()
    } else {
        cleaned = cleaned.replace(Regex("\\s*[┃|丨•·]\\s*"), " · ").trim()
    }
    return cleaned.ifBlank { strippedHtml }
}

/**
 * Shared site prioritization, source-filter aggregation, poster enrichment, and relevance ranking
 * for streaming multi-site VOD search on Android Mobile & TV.
 */
object SearchSiteCandidatePlanner {
    const val ALL_SITES_KEY = "__all__"

    private val noiseKeywords = listOf(
        "虎牙", "斗鱼", "直播", "MV", "演唱会", "听书", "相声", "小品", "戏曲",
        "少儿", "儿童", "小学", "初中", "高中", "课堂", "兔小贝", "贝乐虎",
        "蜻蜓", "DJ", "急救", "看球", "回放", "音乐", "易听", "有声", "小说", "教学",
    )

    private val flagshipKeywords = listOf(
        "厂长", "czsapp", "newcz", "立播", "libvio", "瓜子", "appgz", "光影",
        "文采", "jpys", "糯米", "nmys", "花生", "huashu", "比特", "bttwoo",
        "奶酪", "热播", "apptt", "橘猫", "jumi", "荐片", "风云", "皮蛋",
        "低端", "苹果", "南瓜",
    )

    fun isNoiseSite(site: TvBoxSite): Boolean {
        if (!site.searchable) return true
        if (site.capability == "config" || site.capability == "notice") return true
        if (site.api.contains("DouDou", ignoreCase = true)) return true
        val label = "${site.key} ${site.name} ${site.api}"
        return noiseKeywords.any { label.contains(it, ignoreCase = true) }
    }

    fun isFlagshipDramaSite(site: TvBoxSite): Boolean {
        val label = "${site.key} ${site.name} ${site.api}".lowercase()
        return flagshipKeywords.any { label.contains(it) }
    }

    fun planSearchSites(sites: List<TvBoxSite>, maxSites: Int = 26): List<TvBoxSite> {
        if (sites.isEmpty() || maxSites <= 0) return emptyList()
        val eligible = sites.filter { !isNoiseSite(it) }
        if (eligible.isEmpty()) return emptyList()

        val directCms = mutableListOf<TvBoxSite>()
        val flagshipDrama = mutableListOf<TvBoxSite>()
        val otherDrama = mutableListOf<TvBoxSite>()
        val netdiskSites = mutableListOf<TvBoxSite>()

        for (site in eligible) {
            when {
                site.siteType in setOf(0, 1, 4) && site.api.startsWith("http") -> directCms.add(site)
                site.capability == "netdisk" || site.isAggregatePan -> netdiskSites.add(site)
                isFlagshipDramaSite(site) -> flagshipDrama.add(site)
                else -> otherDrama.add(site)
            }
        }

        val allDrama = flagshipDrama + otherDrama
        val ordered = mutableListOf<TvBoxSite>()
        ordered.addAll(directCms)

        val maxLen = maxOf(allDrama.size, netdiskSites.size)
        for (i in 0 until maxLen) {
            if (i < allDrama.size) ordered.add(allDrama[i])
            if (i < netdiskSites.size && i < 8) ordered.add(netdiskSites[i])
        }

        val seen = HashSet<String>()
        val deduped = mutableListOf<TvBoxSite>()
        for (site in ordered) {
            if (seen.add(site.key)) {
                deduped.add(site)
                if (deduped.size >= maxSites) break
            }
        }
        return deduped
    }

    fun computeSiteHitCounts(results: List<VodItem>): List<SearchSiteFilterOption> {
        if (results.isEmpty()) return emptyList()
        val counts = LinkedHashMap<String, Pair<String, Int>>()
        for (item in results) {
            val key = item.siteKey.ifBlank { item.siteName.ifBlank { "unknown" } }
            val existing = counts[key]
            if (existing != null) {
                counts[key] = existing.first to (existing.second + 1)
            } else {
                val label = cleanSiteDisplayName(item.siteName.ifBlank { item.siteKey }, compact = true)
                    .ifBlank { key }
                counts[key] = label to 1
            }
        }
        return counts.entries
            .map { (k, pair) -> SearchSiteFilterOption(siteKey = k, displayName = pair.first, count = pair.second) }
    }

    fun filterResultsBySite(results: List<VodItem>, siteFilter: String): List<VodItem> {
        if (siteFilter.isBlank() || siteFilter == ALL_SITES_KEY) return results
        val filtered = results.filter { it.siteKey == siteFilter }
        return filtered.ifEmpty { results }
    }

    fun scoreRelevance(item: VodItem, keyword: String): Int {
        val q = MediaTitleNormalizer.normalizeTitle(keyword)
        val title = MediaTitleNormalizer.normalizeTitle(item.vodName)
        if (q.isEmpty() || title.isEmpty()) return 0
        var score = when {
            title == q -> 100
            title.startsWith(q) -> 90
            title.contains(q) -> 80
            q.contains(title) -> 68
            else -> {
                val matched = q.count { title.contains(it) }
                (matched * 60) / q.length.coerceAtLeast(1)
            }
        }
        if (item.vodPic.isNotBlank()) score += 4
        if (item.vodTag == "folder") score += 2
        return score
    }

    /**
     * Strictly append-only streaming merge: preserves the exact order of already-displayed
     * [existing] results (never prepending or reshuffling cards under the user's finger), ranks
     * only the newly arrived [incoming] batch by relevance, appends it to the tail, and backfills
     * missing covers in-place without moving any item's position.
     */
    fun mergeAndRankSearchResults(
        existing: List<VodItem>,
        incoming: List<VodItem>,
        keyword: String,
    ): List<VodItem> {
        val seen = HashSet<String>(existing.size + incoming.size)
        val preserved = ArrayList<VodItem>(existing.size)
        for (item in existing) {
            val k = "${item.siteKey}::${item.vodId}::${item.vodName}"
            if (seen.add(k)) preserved.add(item)
        }

        val freshUnique = ArrayList<VodItem>(incoming.size)
        for (item in incoming) {
            val k = "${item.siteKey}::${item.vodId}::${item.vodName}"
            if (seen.add(k)) freshUnique.add(item)
        }

        val rankedFresh = if (freshUnique.size > 1) {
            freshUnique.sortedWith(
                compareByDescending<VodItem> { scoreRelevance(it, keyword) }
                    .thenByDescending { it.vodPic.isNotBlank() },
            )
        } else {
            freshUnique
        }

        val merged = ArrayList<VodItem>(preserved.size + rankedFresh.size)
        merged.addAll(preserved)
        merged.addAll(rankedFresh)

        val coverByNorm = HashMap<String, String>()
        for (item in merged) {
            if (item.vodPic.isNotBlank()) {
                val norm = MediaTitleNormalizer.normalizeTitle(item.vodName)
                if (norm.isNotEmpty() && !coverByNorm.containsKey(norm)) {
                    coverByNorm[norm] = item.vodPic
                }
            }
        }
        return if (coverByNorm.isEmpty()) {
            merged
        } else {
            merged.map { item ->
                if (item.vodPic.isBlank()) {
                    val norm = MediaTitleNormalizer.normalizeTitle(item.vodName)
                    val cover = coverByNorm[norm]
                    if (!cover.isNullOrBlank()) item.copy(vodPic = cover) else item
                } else {
                    item
                }
            }
        }
    }
}
