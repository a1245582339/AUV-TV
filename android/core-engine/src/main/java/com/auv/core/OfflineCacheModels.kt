package com.auv.core

import kotlinx.serialization.Serializable

@Serializable
enum class OfflineCacheStatus {
    QUEUED,
    RESOLVING,
    DOWNLOADING,
    PAUSED,
    COMPLETED,
    FAILED,
}

@Serializable
enum class OfflineStreamKind {
    PROGRESSIVE,
    HLS,
}

@Serializable
data class CachedSubtitleMeta(
    val index: Int,
    val name: String,
    val lang: String? = null,
    val format: String? = null,
    val fileName: String,
)

@Serializable
data class WrappedEntryKey(
    val wrappedKeyB64: String,
    val gcmIvB64: String,
    val saltB64: String,
)

@Serializable
data class OfflineCacheManifest(
    val version: Int = 1,
    val entryId: String,
    val wrappedKey: WrappedEntryKey,
    val streamKind: OfflineStreamKind = OfflineStreamKind.PROGRESSIVE,
    val mimeType: String = "video/mp4",
    val totalBytes: Long = 0L,
    val blockSizeBytes: Long = AuvOfflineVault.BLOCK_SIZE_BYTES,
    val totalBlocks: Int = 0,
    val completedBlocks: Int = 0,
    val hlsKeyCount: Int = 0,
    val hlsMapCount: Int = 0,
    val subtitles: List<CachedSubtitleMeta> = emptyList(),
)

@Serializable
data class OfflineCacheEntry(
    val entryId: String,
    val seriesKey: String,
    val vodId: String,
    val siteKey: String,
    val siteName: String = "",
    val vodName: String,
    val vodPic: String = "",
    val vodYear: String? = null,
    val vodRemarks: String? = null,
    val lineName: String = "",
    val episodeIndex: Int = 0,
    val episodeName: String,
    val episodeUrl: String,
    val preferRaw: Boolean = true,
    val totalRealEpisodes: Int = 0,
    val streamKind: OfflineStreamKind = OfflineStreamKind.PROGRESSIVE,
    val mimeType: String = "video/mp4",
    val resolutionLabel: String? = null,
    val isHdr: Boolean = false,
    val status: OfflineCacheStatus = OfflineCacheStatus.QUEUED,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val completedBlocks: Int = 0,
    val totalBlocks: Int = 0,
    val speedBps: Long = 0L,
    val errorMessage: String? = null,
    val createdAtMs: Long = System.currentTimeMillis(),
    val updatedAtMs: Long = System.currentTimeMillis(),
    val includeDanmaku: Boolean = true,
    val danmakuCount: Int = 0,
    val danmakuReady: Boolean = false,
    val cachedSubtitles: List<CachedSubtitleMeta> = emptyList(),
    val lastPositionMs: Long = 0L,
    val durationMs: Long = 0L,
    val coverReady: Boolean = false,
) {
    val isActive: Boolean
        get() = status == OfflineCacheStatus.QUEUED ||
            status == OfflineCacheStatus.RESOLVING ||
            status == OfflineCacheStatus.DOWNLOADING

    val isCompleted: Boolean
        get() = status == OfflineCacheStatus.COMPLETED

    val progressFraction: Float
        get() = when {
            status == OfflineCacheStatus.COMPLETED -> 1f
            totalBytes > 0L -> (downloadedBytes.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f)
            totalBlocks > 0 -> (completedBlocks.toFloat() / totalBlocks.toFloat()).coerceIn(0f, 1f)
            else -> 0f
        }
}

@Serializable
data class OfflineCacheIndex(
    val version: Int = 1,
    val entries: List<OfflineCacheEntry> = emptyList(),
)

data class OfflineSeriesGroup(
    val seriesKey: String,
    val vodName: String,
    val vodPic: String,
    val vodYear: String?,
    val siteName: String,
    val coverEntryId: String?,
    val completedEpisodes: List<OfflineCacheEntry>,
    val activeEpisodes: List<OfflineCacheEntry>,
    val totalBytes: Long,
    val totalDanmakuCount: Int,
    val lastWatchedEntry: OfflineCacheEntry?,
    val updatedAtMs: Long,
)

data class OfflineCacheEnqueueRequest(
    val detail: VodDetail,
    val lineIndex: Int,
    val episodeIndices: List<Int>,
    val includeDanmaku: Boolean = true,
)

@Serializable
data class SerializedDanmakuItem(
    val t: Long,
    val s: String,
    val c: Int = 0xFFFFFFFF.toInt(),
    val m: Int = DanmakuComment.MODE_SCROLL,
)

object OfflineCacheFormatting {
    fun buildSeriesKey(vodName: String, siteKey: String, vodId: String): String {
        val norm = MediaTitleNormalizer.normalizeTitle(vodName).ifBlank { vodName.trim().lowercase() }
        return if (norm.isNotBlank()) norm else "${siteKey.trim()}::${vodId.trim()}"
    }

    fun buildEpisodeDedupKey(seriesKey: String, lineName: String, episodeUrl: String): String {
        return "${seriesKey.trim()}|${lineName.trim()}|${episodeUrl.trim()}"
    }

    fun formatBytes(bytes: Long): String {
        val b = bytes.coerceAtLeast(0L)
        return when {
            b >= 1024L * 1024L * 1024L -> String.format(java.util.Locale.US, "%.2f GB", b / (1024.0 * 1024.0 * 1024.0))
            b >= 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f MB", b / (1024.0 * 1024.0))
            b >= 1024L -> String.format(java.util.Locale.US, "%.0f KB", b / 1024.0)
            else -> "${b} B"
        }
    }

    fun formatSpeed(bps: Long): String {
        val b = bps.coerceAtLeast(0L)
        return when {
            b <= 0L -> ""
            b >= 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f MB/s", b / (1024.0 * 1024.0))
            b >= 1024L -> String.format(java.util.Locale.US, "%.0f KB/s", b / 1024.0)
            else -> "${b} B/s"
        }
    }

    fun groupEntriesBySeries(entries: List<OfflineCacheEntry>): List<OfflineSeriesGroup> {
        return entries
            .groupBy { it.seriesKey }
            .map { (seriesKey, items) ->
                val completed = items
                    .filter { it.status == OfflineCacheStatus.COMPLETED }
                    .sortedWith(compareBy<OfflineCacheEntry> { it.episodeIndex }.thenBy { it.createdAtMs })
                val active = items
                    .filter { it.status != OfflineCacheStatus.COMPLETED }
                    .sortedByDescending { it.updatedAtMs }
                val representative = completed.firstOrNull() ?: items.maxByOrNull { it.updatedAtMs } ?: items.first()
                val coverOwner = items.firstOrNull { it.coverReady }
                val lastWatched = completed
                    .filter { it.lastPositionMs > 0L }
                    .maxByOrNull { it.updatedAtMs }
                val used = items.sumOf { maxOf(it.downloadedBytes, if (it.isCompleted) it.totalBytes else 0L) }
                OfflineSeriesGroup(
                    seriesKey = seriesKey,
                    vodName = representative.vodName,
                    vodPic = representative.vodPic,
                    vodYear = representative.vodYear,
                    siteName = representative.siteName,
                    coverEntryId = coverOwner?.entryId,
                    completedEpisodes = completed,
                    activeEpisodes = active,
                    totalBytes = used,
                    totalDanmakuCount = completed.sumOf { it.danmakuCount },
                    lastWatchedEntry = lastWatched,
                    updatedAtMs = items.maxOfOrNull { it.updatedAtMs } ?: 0L,
                )
            }
            .sortedByDescending { it.updatedAtMs }
    }
}
