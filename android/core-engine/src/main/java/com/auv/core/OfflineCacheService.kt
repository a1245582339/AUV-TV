package com.auv.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.Request
import java.io.ByteArrayOutputStream
import java.net.URI
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Process-wide offline cache queue controller shared by Android Mobile & Android TV.
 *
 * - Runs strictly 1 episode download at a time (sequential queue) so `auv-proxy` can saturate
 *   all 24–256 parallel cloud sockets without tripping upstream 429 rate limits.
 * - Executes inside [OfflineCacheService] (`dataSync` Foreground Service + bounded partial wake
 *   lock) so backgrounding or locking the screen keeps full download speed.
 * - Encrypts all chunks into `noBackupFilesDir/auv_vault` with AES-256-CTR + Android Keystore
 *   so zero plaintext `.mp4`/`.mkv`/`.ts` files ever touch the filesystem or Android Gallery.
 */
object OfflineCacheController {
    private const val TAG = "AuvOfflineCache"
    private const val PREFS_NAME = "auv_offline_cache_prefs"
    private const val KEY_WIFI_ONLY = "wifi_only"
    private const val HLS_DOWNLOAD_CONCURRENCY = 4

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val httpClient by lazy { AuvHttpClients.createMediaClient() }
    private val posterClient by lazy { AuvHttpClients.createPosterImageClient() }

    private val vaultRef = AtomicReference<AuvOfflineVault?>(null)
    private val repoRef = AtomicReference<AuvRepository?>(null)
    private val appContextRef = AtomicReference<Context?>(null)
    private val runningServiceRef = AtomicReference<OfflineCacheService?>(null)
    private val workerJobRef = AtomicReference<Job?>(null)
    private val activeEntryIdRef = AtomicReference<String?>(null)
    private val activePlayerEpisodeUrlRef = AtomicReference<String?>(null)
    private val initialized = AtomicBoolean(false)

    private val _entries = MutableStateFlow<List<OfflineCacheEntry>>(emptyList())
    val entries: StateFlow<List<OfflineCacheEntry>> = _entries.asStateFlow()

    private val _vaultUsedBytes = MutableStateFlow(0L)
    val vaultUsedBytes: StateFlow<Long> = _vaultUsedBytes.asStateFlow()

    private val _deviceAvailableBytes = MutableStateFlow(0L)
    val deviceAvailableBytes: StateFlow<Long> = _deviceAvailableBytes.asStateFlow()

    private val _wifiOnly = MutableStateFlow(false)
    val wifiOnly: StateFlow<Boolean> = _wifiOnly.asStateFlow()

    fun init(context: Context, repo: AuvRepository) {
        val appCtx = context.applicationContext
        appContextRef.set(appCtx)
        repoRef.set(repo)
        val vault = AuvOfflineVault.getOrCreate(appCtx)
        vaultRef.set(vault)

        if (initialized.compareAndSet(false, true)) {
            val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            _wifiOnly.value = prefs.getBoolean(KEY_WIFI_ONLY, false)
            // Any entries left in RESOLVING/DOWNLOADING after a process kill become PAUSED so user
            // can explicitly resume or tap "全部开始" without surprise data usage on next boot.
            val loaded = vault.loadEntries().map { entry ->
                if (entry.status == OfflineCacheStatus.DOWNLOADING ||
                    entry.status == OfflineCacheStatus.RESOLVING
                ) {
                    entry.copy(status = OfflineCacheStatus.PAUSED, speedBps = 0L)
                } else {
                    entry
                }
            }
            vault.saveEntries(loaded)
            _entries.value = loaded
            refreshStorageStats()
        }
    }

    fun setActivePlayerEpisodeUrl(episodeUrl: String?) {
        activePlayerEpisodeUrlRef.set(episodeUrl?.takeIf { it.isNotBlank() })
    }

    fun hasActiveDownloads(): Boolean {
        return workerJobRef.get()?.isActive == true || _entries.value.any { it.isActive }
    }

    fun setWifiOnly(enabled: Boolean) {
        _wifiOnly.value = enabled
        appContextRef.get()
            ?.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            ?.edit()
            ?.putBoolean(KEY_WIFI_ONLY, enabled)
            ?.apply()
        if (enabled && !isOnUnmeteredWifi()) {
            pauseActiveIfCellular()
        } else if (!enabled) {
            ensureWorkerRunning()
        }
    }

    fun getVault(): AuvOfflineVault? = vaultRef.get()

    fun refreshStorageStats() {
        val vault = vaultRef.get() ?: return
        scope.launch {
            _vaultUsedBytes.value = vault.getVaultUsedBytes()
            _deviceAvailableBytes.value = vault.getDeviceAvailableBytes()
        }
    }

    fun loadOfflineDanmaku(entryId: String): List<DanmakuComment> =
        vaultRef.get()?.loadDanmaku(entryId).orEmpty()

    fun loadOfflineCoverBytes(entryId: String): ByteArray? =
        vaultRef.get()?.loadCoverBytes(entryId)

    fun buildOfflinePlaybackUri(entry: OfflineCacheEntry): String {
        return when (entry.streamKind) {
            OfflineStreamKind.HLS -> AuvOfflineVault.buildPlaylistUri(entry.entryId)
            OfflineStreamKind.PROGRESSIVE -> AuvOfflineVault.buildStreamUri(entry.entryId)
        }
    }

    fun buildOfflineSubtitles(entry: OfflineCacheEntry): List<ExternalSubtitle> {
        return entry.cachedSubtitles.map { sub ->
            ExternalSubtitle(
                url = AuvOfflineVault.buildSubtitleUri(entry.entryId, sub.index, sub.format),
                name = sub.name,
                lang = sub.lang,
                format = sub.format,
            )
        }
    }

    fun updateOfflineWatchProgress(entryId: String, positionMs: Long, durationMs: Long) {
        val vault = vaultRef.get() ?: return
        val updated = vault.updateEntry(entryId) { cur ->
            cur.copy(
                lastPositionMs = positionMs.coerceAtLeast(0L),
                durationMs = if (durationMs > 0L) durationMs else cur.durationMs,
                updatedAtMs = System.currentTimeMillis(),
            )
        }
        _entries.value = updated
    }

    /**
     * Enqueues selected episodes of a play line into the sequential encrypted cache queue.
     * Skips episodes already completed or currently active. Returns count of newly queued episodes.
     */
    fun enqueue(request: OfflineCacheEnqueueRequest): Int {
        val vault = vaultRef.get() ?: return 0
        val line = request.detail.playLines.getOrNull(request.lineIndex) ?: return 0
        val seriesKey = OfflineCacheFormatting.buildSeriesKey(
            request.detail.vodName,
            request.detail.siteKey,
            request.detail.vodId,
        )
        val totalRealEps = line.episodes.count { MediaTitleNormalizer.isRealEpisodeName(it.name) }
        val existingByDedup = _entries.value.associateBy {
            OfflineCacheFormatting.buildEpisodeDedupKey(it.seriesKey, it.lineName, it.episodeUrl)
        }
        val now = System.currentTimeMillis()
        var added = 0
        var latestEntries = _entries.value

        for (epIdx in request.episodeIndices.distinct().sorted()) {
            val ep = line.episodes.getOrNull(epIdx) ?: continue
            if (ep.url.isBlank()) continue
            val dedupKey = OfflineCacheFormatting.buildEpisodeDedupKey(seriesKey, line.name, ep.url)
            val prev = existingByDedup[dedupKey]
            if (prev != null) {
                if (prev.status == OfflineCacheStatus.COMPLETED || prev.isActive) {
                    continue
                }
                // Re-queue previously paused or failed entry preserving partial blocks!
                latestEntries = vault.updateEntry(prev.entryId) {
                    it.copy(
                        status = OfflineCacheStatus.QUEUED,
                        errorMessage = null,
                        speedBps = 0L,
                        includeDanmaku = request.includeDanmaku,
                        updatedAtMs = now + added,
                    )
                }
                added += 1
                continue
            }

            val effectiveSiteKey = line.siteKey.ifBlank { request.detail.siteKey }
            val preferRaw = !line.name.contains("普画") && !ep.url.contains(":hls:")
            val entryId = "auv_${UUID.randomUUID().toString().replace("-", "").take(16)}"
            val entry = OfflineCacheEntry(
                entryId = entryId,
                seriesKey = seriesKey,
                vodId = request.detail.vodId,
                siteKey = effectiveSiteKey,
                siteName = line.siteName.ifBlank { request.detail.siteName },
                vodName = request.detail.vodName,
                vodPic = request.detail.vodPic,
                vodYear = request.detail.vodYear,
                vodRemarks = request.detail.vodRemarks,
                lineName = line.name,
                episodeIndex = epIdx,
                episodeName = ep.name,
                episodeUrl = ep.url,
                preferRaw = preferRaw,
                totalRealEpisodes = totalRealEps,
                status = OfflineCacheStatus.QUEUED,
                includeDanmaku = request.includeDanmaku,
                createdAtMs = now + added,
                updatedAtMs = now + added,
            )
            latestEntries = vault.upsertEntry(entry)
            added += 1
        }
        _entries.value = latestEntries
        if (added > 0) {
            ensureWorkerRunning()
        }
        return added
    }

    fun pauseEntry(entryId: String) {
        val vault = vaultRef.get() ?: return
        _entries.value = vault.updateEntry(entryId) { cur ->
            if (cur.status == OfflineCacheStatus.COMPLETED) cur
            else cur.copy(status = OfflineCacheStatus.PAUSED, speedBps = 0L, updatedAtMs = System.currentTimeMillis())
        }
        if (activeEntryIdRef.get() == entryId) {
            workerJobRef.getAndSet(null)?.cancel()
            activeEntryIdRef.set(null)
            ensureWorkerRunning()
        }
    }

    fun resumeEntry(entryId: String) {
        val vault = vaultRef.get() ?: return
        _entries.value = vault.updateEntry(entryId) { cur ->
            if (cur.status == OfflineCacheStatus.COMPLETED) cur
            else cur.copy(
                status = OfflineCacheStatus.QUEUED,
                errorMessage = null,
                speedBps = 0L,
                updatedAtMs = System.currentTimeMillis(),
            )
        }
        ensureWorkerRunning()
    }

    fun pauseAll() {
        val vault = vaultRef.get() ?: return
        val updated = vault.loadEntries().map { cur ->
            if (cur.isActive) cur.copy(status = OfflineCacheStatus.PAUSED, speedBps = 0L)
            else cur
        }
        vault.saveEntries(updated)
        _entries.value = updated
        workerJobRef.getAndSet(null)?.cancel()
        activeEntryIdRef.set(null)
        runningServiceRef.get()?.stopSelfSafely()
    }

    fun resumeAll() {
        val vault = vaultRef.get() ?: return
        val updated = vault.loadEntries().map { cur ->
            if (cur.status == OfflineCacheStatus.PAUSED || cur.status == OfflineCacheStatus.FAILED) {
                cur.copy(status = OfflineCacheStatus.QUEUED, errorMessage = null, speedBps = 0L)
            } else {
                cur
            }
        }
        vault.saveEntries(updated)
        _entries.value = updated
        ensureWorkerRunning()
    }

    fun deleteEntries(entryIds: Set<String>) {
        if (entryIds.isEmpty()) return
        val vault = vaultRef.get() ?: return
        val active = activeEntryIdRef.get()
        if (active != null && active in entryIds) {
            workerJobRef.getAndSet(null)?.cancel()
            activeEntryIdRef.set(null)
        }
        val toReleaseUrls = _entries.value
            .filter { it.entryId in entryIds && !it.isCompleted }
            .map { it.episodeUrl }
        _entries.value = vault.deleteEntries(entryIds)
        refreshStorageStats()
        toReleaseUrls.forEach { maybeReleaseNetdiskTemp(it) }
        ensureWorkerRunning()
    }

    fun deleteSeries(seriesKey: String) {
        val ids = _entries.value.filter { it.seriesKey == seriesKey }.map { it.entryId }.toSet()
        deleteEntries(ids)
    }

    internal fun attachService(service: OfflineCacheService) {
        runningServiceRef.set(service)
        launchWorkerLoopIfNeeded()
    }

    internal fun detachService(service: OfflineCacheService) {
        runningServiceRef.compareAndSet(service, null)
    }

    private fun ensureWorkerRunning() {
        val hasQueued = _entries.value.any { it.status == OfflineCacheStatus.QUEUED }
        if (!hasQueued) {
            if (workerJobRef.get()?.isActive != true) {
                runningServiceRef.get()?.stopSelfSafely()
            }
            return
        }
        val ctx = appContextRef.get()
        if (ctx != null && runningServiceRef.get() == null) {
            val intent = Intent(ctx, OfflineCacheService::class.java)
            runCatching { ContextCompat.startForegroundService(ctx, intent) }
                .onFailure {
                    Log.w(TAG, "Foreground service launch fell back to in-process coroutine: ${it.message}")
                    launchWorkerLoopIfNeeded()
                }
        } else {
            launchWorkerLoopIfNeeded()
        }
    }

    private fun launchWorkerLoopIfNeeded() {
        if (workerJobRef.get()?.isActive == true) return
        val job = scope.launch {
            try {
                while (isActive) {
                    val next = _entries.value
                        .filter { it.status == OfflineCacheStatus.QUEUED }
                        .minByOrNull { it.createdAtMs }
                        ?: break

                    if (_wifiOnly.value && !isOnUnmeteredWifi()) {
                        pauseWithMessage(next.entryId, "已开启仅 Wi-Fi 缓存，等待连接 Wi-Fi")
                        break
                    }
                    val vault = vaultRef.get() ?: break
                    if (!vault.hasSufficientFreeSpace()) {
                        failEntry(next.entryId, "手机剩余存储空间不足（需保留至少 500 MB）")
                        break
                    }

                    activeEntryIdRef.set(next.entryId)
                    try {
                        processSingleEntry(next)
                    } catch (ce: CancellationException) {
                        throw ce
                    } catch (t: Throwable) {
                        Log.w(TAG, "Offline cache failed for ${next.vodName} ${next.episodeName}: ${t.message}")
                        val msg = NetdiskSyncErrorFormatter.humanizePlaybackError(
                            t.message ?: "缓存失败，请稍后重试",
                        )
                        failEntry(next.entryId, msg)
                    } finally {
                        activeEntryIdRef.set(null)
                        maybeReleaseNetdiskTemp(next.episodeUrl)
                        refreshStorageStats()
                    }
                }
            } finally {
                workerJobRef.set(null)
                runningServiceRef.get()?.stopSelfSafely()
            }
        }
        workerJobRef.set(job)
    }

    private suspend fun processSingleEntry(initial: OfflineCacheEntry) {
        val vault = vaultRef.get() ?: error("离线仓库未初始化")
        val repo = repoRef.get() ?: error("播放引擎未就绪")

        updateAndNotify(initial.entryId) {
            it.copy(status = OfflineCacheStatus.RESOLVING, errorMessage = null, speedBps = 0L)
        }

        // Kick off cover thumbnail + full-episode danmaku concurrently with stream resolution
        coroutineScope {
            val coverJob = async(Dispatchers.IO) {
                if (!initial.coverReady && initial.vodPic.isNotBlank()) {
                    downloadCover(vault, repo, initial.entryId, initial.vodPic)
                } else {
                    initial.coverReady
                }
            }
            val danmakuJob = async(Dispatchers.IO) {
                if (initial.includeDanmaku && !initial.danmakuReady) {
                    downloadFullDanmaku(vault, initial)
                } else {
                    initial.danmakuCount to initial.danmakuReady
                }
            }

            // 1) Resolve stream (reuses local auv-proxy full multi-socket acceleration!)
            val stream = repo.resolvePlayableStream(initial.episodeUrl, initial.siteKey, initial.preferRaw)
            val isHls = isHlsStream(stream)
            val streamKind = if (isHls) OfflineStreamKind.HLS else OfflineStreamKind.PROGRESSIVE
            val mimeType = if (isHls) "application/vnd.apple.mpegurl" else inferProgressiveMime(stream)

            val manifest = vault.initOrLoadManifest(initial.entryId, streamKind, mimeType)

            // Wait for cover thumbnail quickly (non-blocking if slow)
            val coverOk = runCatching { coverJob.await() }.getOrDefault(false)

            // 2) Download & encrypt external subtitles if any
            val cachedSubs = if (stream.subtitles.isNotEmpty()) {
                downloadAndEncryptSubtitles(vault, initial.entryId, stream.subtitles)
            } else {
                manifest.subtitles
            }

            updateAndNotify(initial.entryId) {
                it.copy(
                    status = OfflineCacheStatus.DOWNLOADING,
                    streamKind = streamKind,
                    mimeType = mimeType,
                    resolutionLabel = stream.resolutionLabel ?: it.resolutionLabel,
                    coverReady = coverOk || it.coverReady,
                    cachedSubtitles = cachedSubs,
                )
            }

            // 3) Download & encrypt media chunks (progressive 2 MiB blocks OR HLS segments)
            val (finalBytes, finalBlocks) = if (isHls) {
                downloadHlsEncrypted(vault, initial.entryId, manifest.copy(subtitles = cachedSubs), stream)
            } else {
                downloadProgressiveEncrypted(vault, initial.entryId, manifest.copy(subtitles = cachedSubs), stream)
            }

            // 4) Collect full-episode danmaku result
            val (danmakuCount, danmakuReady) = runCatching { danmakuJob.await() }
                .getOrDefault(initial.danmakuCount to initial.danmakuReady)

            updateAndNotify(initial.entryId) {
                it.copy(
                    status = OfflineCacheStatus.COMPLETED,
                    downloadedBytes = finalBytes,
                    totalBytes = finalBytes,
                    completedBlocks = finalBlocks,
                    totalBlocks = finalBlocks,
                    speedBps = 0L,
                    errorMessage = null,
                    danmakuCount = danmakuCount,
                    danmakuReady = danmakuReady,
                    coverReady = coverOk || it.coverReady,
                    cachedSubtitles = cachedSubs,
                    updatedAtMs = System.currentTimeMillis(),
                )
            }
        }
    }

    private suspend fun downloadProgressiveEncrypted(
        vault: AuvOfflineVault,
        entryId: String,
        initialManifest: OfflineCacheManifest,
        stream: ResolvedStream,
    ): Pair<Long, Int> {
        val blockSize = initialManifest.blockSizeBytes.coerceAtLeast(AuvOfflineVault.BLOCK_SIZE_BYTES)
        val resumeBlocks = if (initialManifest.totalBlocks > 0 && initialManifest.totalBytes > 0L) {
            vault.countExistingCompleteBlocks(
                entryId,
                initialManifest.totalBlocks,
                blockSize,
                initialManifest.totalBytes,
            )
        } else {
            0
        }
        val resumeOffset = resumeBlocks.toLong() * blockSize

        val reqBuilder = Request.Builder()
            .url(stream.streamUrl)
            .header("Accept", "*/*")
        if (resumeOffset > 0L) {
            reqBuilder.header("Range", "bytes=$resumeOffset-")
        }
        val call = httpClient.newCall(reqBuilder.build())
        call.execute().use { resp ->
            if (!resp.isSuccessful) {
                error("视频下载失败（HTTP ${resp.code}）")
            }
            val body = resp.body ?: error("视频源返回空响应")
            val contentLen = body.contentLength()
            val totalBytes = when {
                resp.code == 206 -> {
                    parseTotalFromContentRange(resp.header("Content-Range"))
                        ?: if (contentLen > 0L) resumeOffset + contentLen else 0L
                }
                contentLen > 0L -> contentLen
                else -> 0L
            }
            val actualStartOffset = if (resp.code == 206) resumeOffset else 0L
            val startBlockIdx = (actualStartOffset / blockSize).toInt()

            if (totalBytes > 0L && !vault.hasSufficientFreeSpace(totalBytes - actualStartOffset)) {
                error("手机剩余存储空间不足，无法缓存该视频")
            }

            val estTotalBlocks = if (totalBytes > 0L) {
                ((totalBytes + blockSize - 1L) / blockSize).toInt()
            } else {
                0
            }
            val effectiveMime = resp.header("Content-Type")
                ?.substringBefore(';')
                ?.trim()
                ?.takeIf { it.startsWith("video/") && it != "video/octet-stream" }
                ?: initialManifest.mimeType

            var manifest = initialManifest.copy(
                streamKind = OfflineStreamKind.PROGRESSIVE,
                mimeType = effectiveMime,
                totalBytes = totalBytes,
                totalBlocks = estTotalBlocks,
                completedBlocks = startBlockIdx,
            )
            vault.saveManifest(manifest)

            val input = body.byteStream()
            val blockBuf = ByteArray(blockSize.toInt())
            var blockFill = 0
            var curBlockIdx = startBlockIdx
            var totalDownloaded = actualStartOffset
            var windowBytes = 0L
            var lastTickMs = System.currentTimeMillis()
            var lastSpaceCheckBytes = 0L
            val readBuf = ByteArray(64 * 1024)

            while (true) {
                checkPausedOrWifi(entryId)
                val n = input.read(readBuf)
                if (n <= 0) break

                var srcOff = 0
                var remaining = n
                while (remaining > 0) {
                    val space = blockBuf.size - blockFill
                    val take = minOf(space, remaining)
                    System.arraycopy(readBuf, srcOff, blockBuf, blockFill, take)
                    blockFill += take
                    srcOff += take
                    remaining -= take

                    if (blockFill == blockBuf.size) {
                        vault.writeEncryptedBlock(entryId, curBlockIdx, blockBuf, blockFill)
                        curBlockIdx += 1
                        blockFill = 0
                        manifest = manifest.copy(completedBlocks = curBlockIdx)
                        vault.saveManifest(manifest)
                    }
                }

                totalDownloaded += n.toLong()
                windowBytes += n.toLong()
                lastSpaceCheckBytes += n.toLong()

                if (lastSpaceCheckBytes >= 8L * 1024L * 1024L) {
                    lastSpaceCheckBytes = 0L
                    if (!vault.hasSufficientFreeSpace()) {
                        error("手机剩余存储空间不足，已暂停缓存")
                    }
                }

                val now = System.currentTimeMillis()
                val elapsed = now - lastTickMs
                if (elapsed >= 500L) {
                    val bps = (windowBytes * 1000L) / elapsed.coerceAtLeast(1L)
                    lastTickMs = now
                    windowBytes = 0L
                    updateAndNotify(entryId) {
                        it.copy(
                            downloadedBytes = totalDownloaded,
                            totalBytes = if (totalBytes > 0L) totalBytes else totalDownloaded,
                            completedBlocks = curBlockIdx,
                            totalBlocks = estTotalBlocks.coerceAtLeast(curBlockIdx),
                            speedBps = bps,
                            mimeType = effectiveMime,
                        )
                    }
                }
            }

            if (blockFill > 0) {
                vault.writeEncryptedBlock(entryId, curBlockIdx, blockBuf, blockFill)
                curBlockIdx += 1
            }

            if (totalBytes > 0L && totalDownloaded < totalBytes) {
                error("视频流提前中断（已下载 ${OfflineCacheFormatting.formatBytes(totalDownloaded)} / ${OfflineCacheFormatting.formatBytes(totalBytes)}）")
            }

            val finalTotal = if (totalBytes > 0L) totalBytes else totalDownloaded
            manifest = manifest.copy(
                totalBytes = finalTotal,
                totalBlocks = curBlockIdx,
                completedBlocks = curBlockIdx,
            )
            vault.saveManifest(manifest)
            return finalTotal to curBlockIdx
        }
    }

    private suspend fun downloadHlsEncrypted(
        vault: AuvOfflineVault,
        entryId: String,
        initialManifest: OfflineCacheManifest,
        stream: ResolvedStream,
    ): Pair<Long, Int> {
        val (mediaPlaylistUrl, playlistText) = fetchResolvedMediaPlaylist(stream.streamUrl)
        val parsed = parseAndRewriteHlsPlaylist(entryId, mediaPlaylistUrl, playlistText)
        if (parsed.segmentUrls.isEmpty()) {
            error("未解析到可缓存的 HLS 视频分片")
        }

        // 1) Download & encrypt AES-128 keys & init maps first
        parsed.keyUrls.forEachIndexed { idx, keyUrl ->
            val keyFile = vault.keyFile(entryId, idx)
            if (!keyFile.exists() || keyFile.length() == 0L) {
                val rawKey = fetchSmallBytes(keyUrl) ?: error("HLS 解密密钥下载失败")
                vault.writeEncryptedBlob(entryId, "key_$idx.auvk", rawKey)
            }
        }
        parsed.mapUrls.forEachIndexed { idx, mapUrl ->
            val mapFile = vault.mapFile(entryId, idx)
            if (!mapFile.exists() || mapFile.length() == 0L) {
                val rawMap = fetchSmallBytes(mapUrl) ?: error("HLS 初始化分片下载失败")
                vault.writeEncryptedBlob(entryId, "map_$idx.auvc", rawMap)
            }
        }

        // 2) Write encrypted rewritten playlist (`playlist.auvp`) pointing strictly to `auvcache://`
        vault.writeEncryptedBlob(
            entryId,
            AuvOfflineVault.PLAYLIST_FILE_NAME,
            parsed.rewrittenPlaylist.toByteArray(Charsets.UTF_8),
        )

        val totalSegs = parsed.segmentUrls.size
        val manifest = initialManifest.copy(
            streamKind = OfflineStreamKind.HLS,
            mimeType = "application/vnd.apple.mpegurl",
            totalBlocks = totalSegs,
            hlsKeyCount = parsed.keyUrls.size,
            hlsMapCount = parsed.mapUrls.size,
        )
        vault.saveManifest(manifest)

        // 3) Download missing segments with 4-way concurrency (skips already downloaded on resume!)
        val completedCount = AtomicLong(0L)
        val totalDownloadedBytes = AtomicLong(0L)
        for (i in 0 until totalSegs) {
            val f = vault.blockFile(entryId, i)
            if (f.exists() && f.length() > 0L) {
                completedCount.incrementAndGet()
                totalDownloadedBytes.addAndGet(f.length())
            }
        }

        val sem = Semaphore(HLS_DOWNLOAD_CONCURRENCY)
        val windowBytes = AtomicLong(0L)
        val lastTickMs = AtomicLong(System.currentTimeMillis())

        coroutineScope {
            val jobs = parsed.segmentUrls.mapIndexed { segIdx, segUrl ->
                async(Dispatchers.IO) {
                    val existing = vault.blockFile(entryId, segIdx)
                    if (existing.exists() && existing.length() > 0L) {
                        return@async
                    }
                    sem.withPermit {
                        checkPausedOrWifi(entryId)
                        if (!vault.hasSufficientFreeSpace()) {
                            error("手机剩余存储空间不足，已暂停缓存")
                        }
                        var segBytes: ByteArray? = null
                        var lastErr: Throwable? = null
                        for (attempt in 0 until 3) {
                            try {
                                segBytes = fetchSmallBytes(segUrl)
                                if (segBytes != null && segBytes.isNotEmpty()) break
                            } catch (t: Throwable) {
                                lastErr = t
                            }
                        }
                        val raw = segBytes ?: throw (lastErr ?: IllegalStateException("分片 #$segIdx 下载失败"))
                        vault.writeEncryptedBlock(entryId, segIdx, raw, raw.size)
                        val done = completedCount.incrementAndGet().toInt()
                        val bytesNow = totalDownloadedBytes.addAndGet(raw.size.toLong())
                        val win = windowBytes.addAndGet(raw.size.toLong())
                        val now = System.currentTimeMillis()
                        val prev = lastTickMs.get()
                        if ((now - prev >= 500L && lastTickMs.compareAndSet(prev, now)) || done == totalSegs) {
                            val bps = (win * 1000L) / (now - prev).coerceAtLeast(1L)
                            windowBytes.set(0L)
                            val estTotal = if (done > 0) (bytesNow * totalSegs) / done else 0L
                            updateAndNotify(entryId) {
                                it.copy(
                                    downloadedBytes = bytesNow,
                                    totalBytes = maxOf(estTotal, bytesNow),
                                    completedBlocks = done,
                                    totalBlocks = totalSegs,
                                    speedBps = bps,
                                )
                            }
                        }
                    }
                }
            }
            jobs.awaitAll()
        }

        val finalBytes = totalDownloadedBytes.get()
        vault.saveManifest(
            manifest.copy(
                totalBytes = finalBytes,
                completedBlocks = totalSegs,
                totalBlocks = totalSegs,
            ),
        )
        return finalBytes to totalSegs
    }

    private fun fetchResolvedMediaPlaylist(startUrl: String): Pair<String, String> {
        var curUrl = startUrl
        for (depth in 0 until 3) {
            val raw = fetchSmallBytes(curUrl)?.toString(Charsets.UTF_8)
                ?: error("无法获取播放列表")
            if (!raw.contains("#EXT-X-STREAM-INF")) {
                return curUrl to raw
            }
            // Pick highest-bandwidth variant from master playlist
            val lines = raw.lines()
            var bestBw = -1L
            var bestUri: String? = null
            var i = 0
            while (i < lines.size) {
                val line = lines[i].trim()
                if (line.startsWith("#EXT-X-STREAM-INF")) {
                    val bw = Regex("""BANDWIDTH=(\d+)""").find(line)?.groupValues?.get(1)?.toLongOrNull() ?: 0L
                    var nextIdx = i + 1
                    while (nextIdx < lines.size && (lines[nextIdx].trim().isEmpty() || lines[nextIdx].trim().startsWith("#"))) {
                        nextIdx += 1
                    }
                    if (nextIdx < lines.size && bw >= bestBw) {
                        bestBw = bw
                        bestUri = lines[nextIdx].trim()
                    }
                }
                i += 1
            }
            val next = bestUri ?: return curUrl to raw
            curUrl = resolveRelativeUrl(curUrl, next)
        }
        error("播放列表层级过深")
    }

    internal data class RewrittenHlsPlan(
        val rewrittenPlaylist: String,
        val segmentUrls: List<String>,
        val keyUrls: List<String>,
        val mapUrls: List<String>,
    )

    internal fun parseAndRewriteHlsPlaylist(
        entryId: String,
        baseUrl: String,
        rawPlaylist: String,
    ): RewrittenHlsPlan {
        val segUrls = ArrayList<String>()
        val keyUrls = ArrayList<String>()
        val mapUrls = ArrayList<String>()
        val keyMap = HashMap<String, Int>()
        val mapIndexByUrl = HashMap<String, Int>()
        val outLines = ArrayList<String>()

        fun rewriteUriAttr(line: String, isKey: Boolean): String {
            val uriRe = Regex("""URI="([^"]+)"""")
            return uriRe.replace(line) { m ->
                val rawUri = m.groupValues[1].trim()
                if (rawUri.isEmpty() || rawUri.startsWith("data:")) {
                    m.value
                } else {
                    val resolved = resolveRelativeUrl(baseUrl, rawUri)
                    if (isKey) {
                        val idx = keyMap.getOrPut(resolved) {
                            keyUrls.add(resolved)
                            keyUrls.size - 1
                        }
                        """URI="${AuvOfflineVault.buildKeyUri(entryId, idx)}""""
                    } else {
                        val idx = mapIndexByUrl.getOrPut(resolved) {
                            mapUrls.add(resolved)
                            mapUrls.size - 1
                        }
                        """URI="${AuvOfflineVault.buildMapUri(entryId, idx)}""""
                    }
                }
            }
        }

        for (rawLine in rawPlaylist.lines()) {
            val trimmed = rawLine.trim()
            if (trimmed.isEmpty()) continue
            when {
                trimmed.startsWith("#EXT-X-KEY") -> outLines.add(rewriteUriAttr(trimmed, isKey = true))
                trimmed.startsWith("#EXT-X-MAP") -> outLines.add(rewriteUriAttr(trimmed, isKey = false))
                trimmed.startsWith("#") -> outLines.add(trimmed)
                else -> {
                    val resolved = resolveRelativeUrl(baseUrl, trimmed)
                    val idx = segUrls.size
                    segUrls.add(resolved)
                    outLines.add(AuvOfflineVault.buildSegmentUri(entryId, idx))
                }
            }
        }
        return RewrittenHlsPlan(
            rewrittenPlaylist = outLines.joinToString("\n"),
            segmentUrls = segUrls,
            keyUrls = keyUrls,
            mapUrls = mapUrls,
        )
    }

    private fun downloadAndEncryptSubtitles(
        vault: AuvOfflineVault,
        entryId: String,
        subtitles: List<ExternalSubtitle>,
    ): List<CachedSubtitleMeta> {
        val out = ArrayList<CachedSubtitleMeta>()
        subtitles.forEachIndexed { idx, sub ->
            if (sub.url.isBlank()) return@forEachIndexed
            val bytes = runCatching { fetchSmallBytes(sub.url) }.getOrNull()
            if (bytes != null && bytes.isNotEmpty()) {
                val fname = "sub_$idx.auvs"
                vault.writeEncryptedBlob(entryId, fname, bytes)
                out.add(
                    CachedSubtitleMeta(
                        index = idx,
                        name = sub.name,
                        lang = sub.lang,
                        format = sub.format,
                        fileName = fname,
                    ),
                )
            }
        }
        return out
    }

    private fun downloadCover(
        vault: AuvOfflineVault,
        repo: AuvRepository,
        entryId: String,
        vodPic: String,
    ): Boolean {
        val url = repo.buildPosterProxyUrl(vodPic)
        if (!PosterFallbackResolver.hasUsablePosterUrl(url)) return false
        return runCatching {
            val req = Request.Builder().url(url).build()
            posterClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return@use false
                val bytes = resp.body?.bytes() ?: return@use false
                if (bytes.size > 4 * 1024 * 1024) return@use false
                vault.saveCoverBytes(entryId, bytes)
            }
        }.getOrDefault(false)
    }

    private suspend fun downloadFullDanmaku(
        vault: AuvOfflineVault,
        entry: OfflineCacheEntry,
    ): Pair<Int, Boolean> {
        return runCatching {
            val session = DanmakuRepository.shared.resolveSession(
                query = DanmakuQuery(
                    title = entry.vodName,
                    episodeName = entry.episodeName,
                    episodeIndex = entry.episodeIndex,
                    totalRealEpisodes = entry.totalRealEpisodes,
                    year = entry.vodYear.orEmpty(),
                    durationSec = (entry.durationMs / 1000L).toInt(),
                ),
                initialPositionMs = 0L,
            ) ?: return@runCatching 0 to false
            val all = session.fetchAllComments((entry.durationMs / 1000L).toInt())
            if (all.isEmpty()) return@runCatching 0 to false
            val saved = vault.saveDanmaku(entry.entryId, all)
            saved to true
        }.getOrDefault(0 to false)
    }

    private fun fetchSmallBytes(url: String): ByteArray? {
        val req = Request.Builder().url(url).header("Accept", "*/*").build()
        return httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) return@use null
            val body = resp.body ?: return@use null
            val out = ByteArrayOutputStream()
            body.byteStream().use { it.copyTo(out) }
            out.toByteArray()
        }
    }

    private fun checkPausedOrWifi(entryId: String) {
        val cur = _entries.value.firstOrNull { it.entryId == entryId }
            ?: throw CancellationException("Entry removed")
        if (cur.status == OfflineCacheStatus.PAUSED) {
            throw CancellationException("Entry paused")
        }
        if (_wifiOnly.value && !isOnUnmeteredWifi()) {
            pauseWithMessage(entryId, "已切换至移动网络，仅 Wi-Fi 缓存已暂停")
            throw CancellationException("Paused by Wi-Fi only policy")
        }
    }

    private fun pauseActiveIfCellular() {
        val activeId = activeEntryIdRef.get() ?: return
        pauseWithMessage(activeId, "已开启仅 Wi-Fi 缓存，等待连接 Wi-Fi")
        workerJobRef.getAndSet(null)?.cancel()
        activeEntryIdRef.set(null)
    }

    private fun pauseWithMessage(entryId: String, msg: String) {
        val vault = vaultRef.get() ?: return
        _entries.value = vault.updateEntry(entryId) {
            it.copy(
                status = OfflineCacheStatus.PAUSED,
                speedBps = 0L,
                errorMessage = msg,
                updatedAtMs = System.currentTimeMillis(),
            )
        }
    }

    private fun failEntry(entryId: String, msg: String) {
        val vault = vaultRef.get() ?: return
        _entries.value = vault.updateEntry(entryId) {
            it.copy(
                status = OfflineCacheStatus.FAILED,
                speedBps = 0L,
                errorMessage = msg,
                updatedAtMs = System.currentTimeMillis(),
            )
        }
    }

    private fun updateAndNotify(entryId: String, transform: (OfflineCacheEntry) -> OfflineCacheEntry) {
        val vault = vaultRef.get() ?: return
        val updated = vault.updateEntry(entryId, transform)
        _entries.value = updated
        val current = updated.firstOrNull { it.entryId == entryId }
        val activeCount = updated.count { it.isActive }
        if (current != null) {
            runningServiceRef.get()?.updateNotification(current, activeCount)
        }
    }

    private fun maybeReleaseNetdiskTemp(episodeUrl: String) {
        val repo = repoRef.get() ?: return
        if (episodeUrl.isBlank()) return
        if (activePlayerEpisodeUrlRef.get() == episodeUrl) return
        scope.launch {
            runCatching { repo.releaseNetdiskTempForEpisode(episodeUrl) }
        }
    }

    private fun isOnUnmeteredWifi(): Boolean {
        val ctx = appContextRef.get() ?: return true
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return true
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    private fun isHlsStream(stream: ResolvedStream): Boolean {
        val fmt = stream.format.lowercase()
        val raw = stream.rawUrl.lowercase()
        val proxied = stream.streamUrl.lowercase()
        return fmt == "hls" ||
            fmt == "m3u8" ||
            raw.contains(".m3u8") ||
            raw.contains("/hls/") ||
            proxied.contains(".m3u8")
    }

    private fun inferProgressiveMime(stream: ResolvedStream): String {
        val fmt = stream.format.lowercase()
        val raw = stream.rawUrl.lowercase()
        return when {
            fmt == "mkv" || raw.contains(".mkv") -> "video/x-matroska"
            fmt == "webm" || raw.contains(".webm") -> "video/webm"
            fmt == "mov" || raw.contains(".mov") -> "video/quicktime"
            else -> "video/mp4"
        }
    }

    private fun parseTotalFromContentRange(header: String?): Long? {
        if (header.isNullOrBlank()) return null
        val slash = header.lastIndexOf('/')
        if (slash < 0 || slash + 1 >= header.length) return null
        return header.substring(slash + 1).trim().toLongOrNull()?.takeIf { it > 0L }
    }

    private fun resolveRelativeUrl(baseUrl: String, target: String): String {
        if (target.startsWith("http://") || target.startsWith("https://")) return target
        return runCatching { URI(baseUrl).resolve(target).toString() }.getOrDefault(target)
    }
}

class OfflineCacheService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null
    private var notifMgr: NotificationManager? = null

    override fun onCreate() {
        super.onCreate()
        notifMgr = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ensureChannel()
        acquireWakeLock()
        promoteForeground(buildNotification("准备离线缓存…", "正在连接视频源", 0, indeterminate = true))
        OfflineCacheController.attachService(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        OfflineCacheController.attachService(this)
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        OfflineCacheController.detachService(this)
        releaseWakeLock()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    internal fun updateNotification(entry: OfflineCacheEntry, remainingCount: Int) {
        val pct = (entry.progressFraction * 100f).toInt().coerceIn(0, 100)
        val speed = OfflineCacheFormatting.formatSpeed(entry.speedBps)
        val title = "正在缓存：${entry.vodName} · ${entry.episodeName}"
        val content = buildString {
            when (entry.status) {
                OfflineCacheStatus.RESOLVING -> append("正在解析高速通道…")
                OfflineCacheStatus.DOWNLOADING -> {
                    append("$pct%")
                    if (speed.isNotEmpty()) append(" · $speed")
                    if (entry.downloadedBytes > 0L) {
                        append(" · ${OfflineCacheFormatting.formatBytes(entry.downloadedBytes)}")
                    }
                    if (remainingCount > 1) append("（队列剩余 $remainingCount 集）")
                }
                else -> append("排队等待中…")
            }
        }
        val n = buildNotification(
            title = title,
            content = content,
            progress = pct,
            indeterminate = entry.status == OfflineCacheStatus.RESOLVING || pct == 0,
        )
        notifMgr?.notify(NOTIFICATION_ID, n)
    }

    internal fun stopSelfSafely() {
        runCatching {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        }
        stopSelf()
    }

    private fun promoteForeground(notification: Notification) {
        runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                "离线视频缓存",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "后台离线缓存视频与弹幕进度"
                setShowBadge(false)
            }
            notifMgr?.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(
        title: String,
        content: String,
        progress: Int,
        indeterminate: Boolean,
    ): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)
        val pending = if (launchIntent != null) {
            PendingIntent.getActivity(
                this,
                0,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        } else {
            null
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setContentText(content)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, progress, indeterminate)
            .setContentIntent(pending)
            .build()
    }

    private fun acquireWakeLock() {
        runCatching {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "auv:offline-cache").apply {
                setReferenceCounted(false)
                acquire(2L * 60L * 60L * 1000L) // 2 hours max bounded wake lock
            }
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        }
    }

    companion object {
        private const val CHANNEL_ID = "auv_offline_cache_channel"
        private const val NOTIFICATION_ID = 4027
    }
}
