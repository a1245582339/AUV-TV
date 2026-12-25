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
    val episodeUrl: String,
    val positionMs: Long,
    val durationMs: Long,
    val updatedAtMs: Long,
)
