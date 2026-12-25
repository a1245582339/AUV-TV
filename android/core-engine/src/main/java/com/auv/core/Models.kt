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
data class ResolvedStream(
    val streamUrl: String = "",
    val rawUrl: String = "",
    val upstreamHost: String = "",
    val format: String = "hls",
    val resolutionLabel: String? = null,
    val headers: Map<String, String> = emptyMap(),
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
// Zero-Account 6-Digit Pairing & AES-256-GCM E2EE Sync Protocol (SyncStateV1)
// =========================================================================

@Serializable
data class NativeSyncStatus(
    val configured: Boolean = false,
    val apiBase: String = "https://sync.auvtv.ccwu.cc",
    val boxId: String? = null,
    val lastVersion: Long = 0L,
    val lastSyncedAtMs: Long = 0L,
)

@Serializable
data class PairingCodeSession(
    val code: String = "",
    val qrPayload: String = "",
    val expiresAtMs: Long = 0L,
    val boxId: String = "",
    val initialVersion: Long = 0L,
)

@Serializable
data class ClaimedSyncCredentials(
    val boxId: String = "",
    val masterKey: String = "",
)

@Serializable
data class SyncPushAck(
    val version: Long = 0L,
    val updatedAt: Long = 0L,
    val boxId: String = "",
)

@Serializable
data class SyncPullOutcome(
    val found: Boolean = false,
    val notModified: Boolean = false,
    val version: Long = 0L,
    val updatedAt: Long = 0L,
    val state: SyncStateV1? = null,
)

@Serializable
data class SyncPullAndMergeOutcome(
    val mergedState: SyncStateV1,
    val remoteFound: Boolean = false,
    val notModified: Boolean = false,
    val version: Long = 0L,
    val updatedAt: Long = 0L,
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
data class SyncStateV1(
    val schemaVersion: Int = 1,
    val updatedAt: Long = 0L,
    val subscriptions: SyncedSubscriptions? = null,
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
)

enum class PairingConflictBranch {
    ONE_SIDE_EMPTY_AUTO_MERGE,
    SAME_SOURCE_AUTO_MERGE,
    CONFLICT_PROMPT_OVERWRITE,
}

data class PendingPairingOverwriteSession(
    val stagedSyncConfigRaw: String,
    val remoteState: SyncStateV1,
    val remoteVersion: Long,
    val remoteUpdatedAt: Long,
)

sealed interface ClaimPairingOutcome {
    data class AutoSynced(val summary: SyncApplySummary) : ClaimPairingOutcome
    data class RequiresOverwriteConfirm(val pending: PendingPairingOverwriteSession) : ClaimPairingOutcome
}

object SyncSourceMatcher {
    fun normalizeSourceUrl(raw: String?): String =
        raw.orEmpty().trim().trimEnd('/')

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
