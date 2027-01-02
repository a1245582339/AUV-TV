package com.auv.core

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.RandomAccessFile
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.nio.ByteBuffer
import java.util.Locale
import java.util.concurrent.ConcurrentLinkedDeque
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@Serializable
data class AndroidUpdateArtifact(
    val url: String = "",
    val sha256: String? = null,
    val mirrors: List<String> = emptyList(),
)

@Serializable
data class PlatformVersionRef(
    val version: String = "",
    val tag: String = "",
)

@Serializable
data class VersionsIndexManifest(
    val android: PlatformVersionRef? = null,
)

@Serializable
data class LatestUpdateManifest(
    val version: String = "",
    val tag: String = "",
    val notes: String = "",
    val pub_date: String = "",
    val android: Map<String, AndroidUpdateArtifact> = emptyMap(),
)

data class AvailableApkUpdate(
    val version: String,
    val notes: String,
    val downloadUrl: String,
    val mirrors: List<String> = emptyList(),
)

data class ApkDownloadProgress(
    val fraction: Float = 0f,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = -1L,
    val speedBytesPerSec: Long = 0L,
    val stageLabel: String = "",
)

sealed interface UpdateCheckResult {
    data class Available(val update: AvailableApkUpdate) : UpdateCheckResult
    data class UpToDate(val latestVersion: String) : UpdateCheckResult
    data object Failed : UpdateCheckResult
}

enum class ApkInstallLaunchResult {
    LAUNCHED,
    NEEDS_UNKNOWN_SOURCES_PERMISSION,
    FAILED,
}

internal object Ipv4FirstDns : Dns {
    fun prioritize(addresses: List<InetAddress>): List<InetAddress> {
        val v4 = addresses.filterIsInstance<Inet4Address>()
        if (v4.isEmpty()) return addresses
        val v6 = addresses.filterIsInstance<Inet6Address>()
        val other = addresses.filter { it !is Inet4Address && it !is Inet6Address }
        return v4 + v6 + other
    }

    override fun lookup(hostname: String): List<InetAddress> {
        return prioritize(Dns.SYSTEM.lookup(hostname))
    }
}

/**
 * Thread-safe sliding-window transfer speed meter (1.6s rolling window).
 */
internal class TransferSpeedMeter(
    private val windowMs: Long = 1_600L,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
) {
    private data class Sample(val atMs: Long, val bytes: Long)

    private val samples = ConcurrentLinkedDeque<Sample>()
    private val windowBytes = AtomicLong(0L)
    private val firstSampleAt = AtomicLong(0L)
    private val lastSampleAt = AtomicLong(0L)

    fun record(bytes: Long) {
        if (bytes <= 0L) return
        val now = nowMs()
        firstSampleAt.compareAndSet(0L, now)
        lastSampleAt.set(now)
        samples.addLast(Sample(now, bytes))
        windowBytes.addAndGet(bytes)
        prune(now)
    }

    fun bytesPerSecond(): Long {
        val now = nowMs()
        prune(now)
        val last = lastSampleAt.get()
        if (last == 0L || now - last > 2_800L) return 0L
        val bytes = windowBytes.get()
        if (bytes <= 0L) return 0L
        val oldest = samples.peekFirst()?.atMs ?: firstSampleAt.get()
        val elapsedMs = max(250L, min(windowMs, now - oldest))
        return (bytes * 1_000L) / elapsedMs
    }

    private fun prune(now: Long) {
        val cutoff = now - windowMs
        while (true) {
            val head = samples.peekFirst() ?: break
            if (head.atMs >= cutoff) break
            if (samples.removeFirstOccurrence(head)) {
                windowBytes.addAndGet(-head.bytes)
            }
        }
    }
}

object ApkUpdater {
    const val AUTO_UPDATE_CHECK_INTERVAL_MS: Long = 2L * 24 * 60 * 60 * 1000L // 48 hours (2 days)
    private const val DEFAULT_GITHUB_REPO = "a1245582339/AUV-TV"
    private const val PROBE_SAMPLE_BYTES = 128 * 1024L // 128 KB body sample (reused as initial APK bytes; fast on TV Wi-Fi)
    private const val RANGE_CHUNK_BYTES = 2_048 * 1024L // 2 MB chunks minimize per-request GitHub redirect TTFB while enabling 2.5s slow-chunk failover
    private const val MAX_PARALLEL_WORKERS = 8
    private const val MAX_CONNS_PER_MIRROR = 4
    private const val MIN_ACCEPTABLE_CHUNK_BPS = 90 * 1024L
    private const val SLOW_CHUNK_GRACE_MS = 2_500L

    fun shouldRunScheduledAutoCheck(
        autoCheckEnabled: Boolean,
        lastCheckedAtMs: Long,
        nowMs: Long = System.currentTimeMillis(),
        intervalMs: Long = AUTO_UPDATE_CHECK_INTERVAL_MS,
    ): Boolean {
        if (!autoCheckEnabled) return false
        if (lastCheckedAtMs <= 0L) return true
        return nowMs - lastCheckedAtMs >= intervalMs
    }

    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val sharedPool = ConnectionPool(18, 5, TimeUnit.MINUTES)

    private val checkHttp = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val probeHttp = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .callTimeout(8, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val chunkHttp = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val streamHttp = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(12, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val proxyHosts = listOf(
        "auvtv.bbroot.com",
        "auvbox.bbroot.com",
        "auvtv.ccwu.cc",
        "tvbox-web-87r.pages.dev",
    )

    internal val chinaMirrorPrefixes = listOf(
        "https://wget.la/",
        "https://edgeone.gh-proxy.org/",
        "https://hk.gh-proxy.org/",
        "https://gh-proxy.org/",
        "https://ghproxy.io/",
    )

    @Volatile
    private var lastFastestHost: String? = null

    private fun orderedProxyHosts(): List<String> {
        val fastest = lastFastestHost
        if (fastest == null || fastest !in proxyHosts) return proxyHosts
        return listOf(fastest) + proxyHosts.filter { it != fastest }
    }

    fun formatDownloadSpeed(bytesPerSec: Long): String {
        if (bytesPerSec <= 0L) return "0 KB/s"
        if (bytesPerSec >= 1_048_576L) {
            return String.format(Locale.US, "%.1f MB/s", bytesPerSec / 1_048_576.0)
        }
        val kb = max(1, (bytesPerSec / 1024.0).roundToInt())
        return "$kb KB/s"
    }

    fun formatByteSize(bytes: Long): String {
        if (bytes <= 0L) return "0.0 MB"
        if (bytes >= 102_400L) {
            return String.format(Locale.US, "%.1f MB", bytes / 1_048_576.0)
        }
        val kb = max(1, (bytes / 1024.0).roundToInt())
        return "$kb KB"
    }

    internal suspend fun raceEndpoints(
        endpoints: List<String>,
        fetchOne: suspend (String) -> LatestUpdateManifest?,
        onCancelPending: (() -> Unit)? = null,
        graceWindowMs: Long = 0L,
        preferProxyOverMirror: Boolean = true,
    ): Pair<String, LatestUpdateManifest>? = supervisorScope {
        if (endpoints.isEmpty()) return@supervisorScope null
        if (graceWindowMs <= 0L) {
            val winner = CompletableDeferred<Pair<String, LatestUpdateManifest>?>()
            val remaining = AtomicInteger(endpoints.size)
            val jobs = endpoints.map { ep ->
                launch {
                    val manifest = runCatching { fetchOne(ep) }.getOrNull()
                    if (manifest != null && manifest.version.trim().isNotEmpty()) {
                        if (winner.complete(ep to manifest)) {
                            onCancelPending?.invoke()
                        }
                    }
                    if (remaining.decrementAndGet() == 0) {
                        winner.complete(null)
                    }
                }
            }
            val result = winner.await()
            jobs.forEach { it.cancel() }
            return@supervisorScope result
        }

        val firstArrival = CompletableDeferred<Unit>()
        val allDone = CompletableDeferred<Unit>()
        val collected = CopyOnWriteArrayList<Pair<String, LatestUpdateManifest>>()
        val remaining = AtomicInteger(endpoints.size)
        val jobs = endpoints.map { ep ->
            launch {
                val manifest = runCatching { fetchOne(ep) }.getOrNull()
                if (manifest != null && manifest.version.trim().isNotEmpty()) {
                    collected.add(ep to manifest)
                    firstArrival.complete(Unit)
                }
                if (remaining.decrementAndGet() == 0) {
                    firstArrival.complete(Unit)
                    allDone.complete(Unit)
                }
            }
        }
        firstArrival.await()
        if (collected.isNotEmpty() && remaining.get() > 0) {
            withTimeoutOrNull(graceWindowMs) {
                allDone.await()
            }
        }
        onCancelPending?.invoke()
        jobs.forEach { it.cancel() }
        if (collected.isEmpty()) return@supervisorScope null

        collected.reduce { best, candidate ->
            val cmp = compareSemVer(candidate.second.version, best.second.version)
            when {
                cmp > 0 -> candidate
                cmp < 0 -> best
                preferProxyOverMirror && best.first.startsWith("mirror://") && !candidate.first.startsWith("mirror://") ->
                    candidate
                else -> best
            }
        }
    }

    private fun fetchJsonManifest(
        url: String,
        activeCalls: CopyOnWriteArrayList<Call>,
        forceRefresh: Boolean = false,
    ): LatestUpdateManifest? {
        val reqBuilder = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
        if (forceRefresh) {
            reqBuilder
                .cacheControl(okhttp3.CacheControl.FORCE_NETWORK)
                .header("Cache-Control", "no-cache")
                .header("Pragma", "no-cache")
        }
        val call = checkHttp.newCall(reqBuilder.build())
        activeCalls.add(call)
        return try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) return null
                val body = resp.body?.string() ?: return null
                json.decodeFromString<LatestUpdateManifest>(body)
            }
        } finally {
            activeCalls.remove(call)
        }
    }

    /**
     * Resolves Android's independent latest release via `versions.json` on a fast China GitHub mirror,
     * then fetches `android-latest.json` (or legacy `latest.json` for unified `v*` tags) so desktop-only
     * releases (`macos-v*`, `windows-v*`, `linux-v*`) never cause false Android update prompts.
     */
    private fun fetchAndroidManifestViaMirrorVersions(
        mirrorPrefix: String,
        activeCalls: CopyOnWriteArrayList<Call>,
    ): LatestUpdateManifest? {
        val versionsUrl = "${mirrorPrefix}https://raw.githubusercontent.com/$DEFAULT_GITHUB_REPO/main/versions.json"
        val req = Request.Builder()
            .url(versionsUrl)
            .header("Accept", "application/json")
            .build()
        val call = checkHttp.newCall(req)
        activeCalls.add(call)
        val androidRef = try {
            call.execute().use { resp ->
                if (!resp.isSuccessful) return null
                val body = resp.body?.string() ?: return null
                json.decodeFromString<VersionsIndexManifest>(body).android
            }
        } finally {
            activeCalls.remove(call)
        } ?: return null

        val tag = androidRef.tag.trim()
        if (tag.isEmpty()) return null
        val assetCandidates = if (tag.startsWith("android-v")) {
            listOf("android-latest.json")
        } else {
            listOf("android-latest.json", "latest.json")
        }
        for (asset in assetCandidates) {
            val url = "${mirrorPrefix}https://github.com/$DEFAULT_GITHUB_REPO/releases/download/$tag/$asset"
            val manifest = runCatching { fetchJsonManifest(url, activeCalls) }.getOrNull()
            if (manifest != null && manifest.version.trim().isNotEmpty()) {
                return if (manifest.tag.isBlank()) manifest.copy(tag = tag) else manifest
            }
        }
        return null
    }

    suspend fun checkForUpdateDetailed(
        currentVersion: String,
        variantKey: String, // e.g. "mobile-arm64", "tv-arm64", "tv-armv7"
        forceRefresh: Boolean = false,
    ): UpdateCheckResult = withContext(Dispatchers.IO) {
        val refreshSuffix = if (forceRefresh) "&refresh=1" else ""
        val proxyEndpoints = orderedProxyHosts().map { "https://$it/api/desktop/latest.json?target=android$refreshSuffix" }
        val mirrorTargets = listOf(
            "mirror://https://wget.la/",
            "mirror://https://edgeone.gh-proxy.org/",
            "mirror://https://ghproxy.io/",
        )
        val endpoints = proxyEndpoints + mirrorTargets
        val activeCalls = CopyOnWriteArrayList<Call>()

        val winningPair = raceEndpoints(
            endpoints = endpoints,
            fetchOne = { ep ->
                if (ep.startsWith("mirror://")) {
                    fetchAndroidManifestViaMirrorVersions(ep.removePrefix("mirror://"), activeCalls)
                } else {
                    fetchJsonManifest(ep, activeCalls, forceRefresh = forceRefresh)
                }
            },
            onCancelPending = {
                activeCalls.forEach { runCatching { it.cancel() } }
            },
            graceWindowMs = if (forceRefresh) 650L else 350L,
        ) ?: return@withContext UpdateCheckResult.Failed

        val (winningEndpoint, res) = winningPair
        runCatching { Uri.parse(winningEndpoint).host }
            .getOrNull()
            ?.takeIf { it.isNotBlank() && it in proxyHosts }
            ?.let { lastFastestHost = it }

        val cleanVersion = res.version.trim()
        if (cleanVersion.isEmpty()) return@withContext UpdateCheckResult.Failed

        val artifactUrl = resolveAndroidArtifactUrl(res, winningEndpoint, variantKey)
        val mirrors = res.android[variantKey]?.mirrors
            ?.map { it.trim() }
            ?.filter { it.startsWith("https://") || it.startsWith("http://") }
            .orEmpty()
        if (artifactUrl.isNotBlank() && isNewerSemVer(cleanVersion, currentVersion)) {
            UpdateCheckResult.Available(
                AvailableApkUpdate(
                    version = cleanVersion,
                    notes = res.notes,
                    downloadUrl = artifactUrl,
                    mirrors = mirrors,
                ),
            )
        } else {
            UpdateCheckResult.UpToDate(cleanVersion)
        }
    }

    suspend fun checkForUpdate(
        currentVersion: String,
        variantKey: String,
    ): AvailableApkUpdate? = when (val result = checkForUpdateDetailed(currentVersion, variantKey)) {
        is UpdateCheckResult.Available -> result.update
        else -> null
    }

    internal fun resolveAndroidArtifactUrl(
        manifest: LatestUpdateManifest,
        endpointUrl: String,
        variantKey: String,
    ): String {
        val explicit = manifest.android[variantKey]?.url?.trim().orEmpty()
        if (explicit.isNotBlank()) return explicit

        val rawTag = manifest.tag.trim()
        // Never synthesize an Android APK URL from a desktop-only release tag.
        if (rawTag.startsWith("macos-") || rawTag.startsWith("windows-") || rawTag.startsWith("linux-") || rawTag.startsWith("desktop-")) {
            return ""
        }
        val cleanVer = manifest.version.trim().replace(Regex("^(?:android-)?v", RegexOption.IGNORE_CASE), "")
        val tag = rawTag.ifBlank { if (cleanVer.isNotBlank()) "v$cleanVer" else "" }
        val assetTag = if (cleanVer.isNotBlank()) {
            "v$cleanVer"
        } else {
            "v" + tag.replace(Regex("^(?:android-)?v", RegexOption.IGNORE_CASE), "")
        }
        if (tag.isBlank() || assetTag == "v") return ""
        val assetName = when (variantKey) {
            "mobile-arm64" -> "AUV-$assetTag-Android-Phone-Tablet-arm64.apk"
            "tv-arm64" -> "AUV-$assetTag-AndroidTV-64bit-arm64.apk"
            "tv-armv7" -> "AUV-$assetTag-AndroidTV-32bit-armv7.apk"
            else -> return ""
        }
        val host = runCatching { Uri.parse(endpointUrl).host }.getOrNull()
            ?.takeIf { it.isNotBlank() && it in proxyHosts }
            ?: orderedProxyHosts().first()
        return "https://$host/api/desktop/download/$tag/$assetName"
    }

    internal fun extractReleaseTagAndAsset(url: String): Pair<String, String>? {
        val clean = url.trim()
        if (clean.isEmpty()) return null
        val proxyMatch = Regex("/api/(?:desktop|release)/download/([^/?#]+)/([^/?#]+)").find(clean)
        if (proxyMatch != null) {
            return proxyMatch.groupValues[1] to proxyMatch.groupValues[2]
        }
        val ghMatch = Regex("github\\.com/[^/]+/[^/]+/releases/download/([^/?#]+)/([^/?#]+)").find(clean)
        if (ghMatch != null) {
            return ghMatch.groupValues[1] to ghMatch.groupValues[2]
        }
        return null
    }

    internal fun expandMirrorDownloadUrls(
        primaryUrl: String,
        explicitMirrors: List<String> = emptyList(),
    ): List<String> {
        val clean = primaryUrl.trim()
        val fastCandidates = LinkedHashSet<String>()
        val fallbackProxyCandidates = LinkedHashSet<String>()

        fun classifyAndAdd(raw: String) {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) return
            val isCfProxy = proxyHosts.any { host ->
                trimmed.startsWith("https://$host/", ignoreCase = true) ||
                    trimmed.startsWith("http://$host/", ignoreCase = true)
            }
            if (isCfProxy) {
                fallbackProxyCandidates.add(trimmed)
            } else {
                fastCandidates.add(trimmed)
            }
        }

        for (m in explicitMirrors) classifyAndAdd(m)

        val tagAsset = extractReleaseTagAndAsset(clean)
            ?: explicitMirrors.firstNotNullOfOrNull { extractReleaseTagAndAsset(it) }

        if (tagAsset != null) {
            val (tag, asset) = tagAsset
            val githubRaw = "https://github.com/$DEFAULT_GITHUB_REPO/releases/download/$tag/$asset"
            for (prefix in chinaMirrorPrefixes) {
                fastCandidates.add("$prefix$githubRaw")
            }
            fastCandidates.add(githubRaw)

            val proxyPath = "/api/desktop/download/$tag/$asset?proxy=1"
            lastFastestHost?.let { fallbackProxyCandidates.add("https://$it$proxyPath") }
            for (host in orderedProxyHosts()) {
                fallbackProxyCandidates.add("https://$host$proxyPath")
            }
        }

        if (clean.isNotEmpty()) {
            classifyAndAdd(clean)
        }

        return fastCandidates.toList() + fallbackProxyCandidates.toList()
    }

    internal fun parseContentRangeTotal(contentRange: String?): Long {
        if (contentRange.isNullOrBlank()) return -1L
        val slash = contentRange.lastIndexOf('/')
        if (slash < 0 || slash >= contentRange.length - 1) return -1L
        val totalPart = contentRange.substring(slash + 1).trim()
        return totalPart.toLongOrNull()?.takeIf { it > 0L } ?: -1L
    }

    internal fun isZipMagic(bytes: ByteArray, length: Int = bytes.size): Boolean {
        return length >= 4 &&
            bytes[0] == 0x50.toByte() &&
            bytes[1] == 0x4B.toByte() &&
            bytes[2] == 0x03.toByte() &&
            bytes[3] == 0x04.toByte()
    }

    private data class MirrorProbeResult(
        val url: String,
        val supportsRange: Boolean,
        val totalBytes: Long,
        val speedBytesPerSec: Long,
        val initialBytes: ByteArray,
    )

    private data class ChunkRange(
        val start: Long,
        val end: Long,
        var attempts: Int = 0,
    )

    private class MirrorSlot(
        val url: String,
        val supportsRange: Boolean,
        @Volatile var scoreBps: Long,
    ) {
        val semaphore = Semaphore(MAX_CONNS_PER_MIRROR)
        val cooldownUntilMs = AtomicLong(0L)
        val failures = AtomicInteger(0)

        fun isAvailable(now: Long): Boolean = now >= cooldownUntilMs.get() && failures.get() < 4

        fun penalize(cooldownMs: Long, severe: Boolean = false) {
            cooldownUntilMs.set(System.currentTimeMillis() + cooldownMs)
            scoreBps = max(10_000L, scoreBps / 2)
            if (severe) failures.incrementAndGet()
        }

        fun reward(observedBps: Long) {
            if (observedBps > 0L) {
                scoreBps = ((scoreBps * 2L) + observedBps) / 3L
                failures.set(0)
            }
        }
    }

    internal fun computeBlendedProbeScore(
        bytesRead: Long,
        totalElapsedMs: Long,
        bodyElapsedMs: Long,
    ): Long {
        if (bytesRead <= 0L) return 0L
        val bodyBps = (bytesRead * 1_000L) / max(30L, bodyElapsedMs)
        val totalBps = (bytesRead * 1_000L) / max(50L, totalElapsedMs)
        return ((bodyBps * 7L) + (totalBps * 3L)) / 10L
    }

    private suspend fun probeFastestMirrors(
        candidates: List<String>,
    ): List<MirrorProbeResult> = supervisorScope {
        if (candidates.isEmpty()) return@supervisorScope emptyList()
        val probeTargets = candidates.take(10)
        val results = CopyOnWriteArrayList<MirrorProbeResult>()
        val activeCalls = CopyOnWriteArrayList<Call>()
        val aborted = AtomicBoolean(false)
        val doneSignal = CompletableDeferred<Unit>()
        val remaining = AtomicInteger(probeTargets.size)
        val firstWinnerAt = AtomicLong(0L)

        // Immediately cancel all blocking probe sockets when parent download job is cancelled.
        val cancelHandle = currentCoroutineContext()[Job]?.invokeOnCompletion {
            aborted.set(true)
            doneSignal.complete(Unit)
            activeCalls.forEach { runCatching { it.cancel() } }
        }

        val jobs = probeTargets.map { url ->
            launch(Dispatchers.IO) {
                if (aborted.get() || !isActive) return@launch
                val startNs = System.nanoTime()
                val req = Request.Builder()
                    .url(url)
                    .header("Range", "bytes=0-${PROBE_SAMPLE_BYTES - 1}")
                    .header("Accept-Encoding", "identity")
                    .build()
                val call = probeHttp.newCall(req)
                activeCalls.add(call)
                if (aborted.get() || !isActive) {
                    runCatching { call.cancel() }
                    activeCalls.remove(call)
                    return@launch
                }
                try {
                    call.execute().use { resp ->
                        if (aborted.get() || !isActive) return@use
                        if (resp.code != 206 && resp.code != 200) return@use
                        val body = resp.body ?: return@use
                        val supportsRange = resp.code == 206 ||
                            resp.header("Accept-Ranges")?.contains("bytes", ignoreCase = true) == true
                        val totalBytes = if (resp.code == 206) {
                            parseContentRangeTotal(resp.header("Content-Range"))
                        } else {
                            body.contentLength().takeIf { it > 0L } ?: -1L
                        }
                        val bodyStartNs = System.nanoTime()
                        val sample = ByteArray(PROBE_SAMPLE_BYTES.toInt())
                        var readTotal = 0
                        body.byteStream().use { input ->
                            while (readTotal < sample.size && !aborted.get() && isActive) {
                                val n = input.read(sample, readTotal, sample.size - readTotal)
                                if (n < 0) break
                                readTotal += n
                            }
                        }
                        if (resp.code == 200 || aborted.get()) {
                            runCatching { call.cancel() }
                        }
                        if (aborted.get() || !isActive) return@use
                        if (readTotal < 4 || !isZipMagic(sample, readTotal)) return@use
                        val endNs = System.nanoTime()
                        val totalElapsedMs = max(50L, (endNs - startNs) / 1_000_000L)
                        val bodyElapsedMs = max(30L, (endNs - bodyStartNs) / 1_000_000L)
                        val bps = computeBlendedProbeScore(readTotal.toLong(), totalElapsedMs, bodyElapsedMs)
                        val trimmedSample = if (readTotal == sample.size) sample else sample.copyOf(readTotal)
                        results.add(
                            MirrorProbeResult(
                                url = url,
                                supportsRange = supportsRange,
                                totalBytes = totalBytes,
                                speedBytesPerSec = bps,
                                initialBytes = trimmedSample,
                            ),
                        )
                        firstWinnerAt.compareAndSet(0L, System.currentTimeMillis())
                        val fastWinners = results.count { it.supportsRange && it.totalBytes > 0L && it.speedBytesPerSec >= 600_000L }
                        if (fastWinners >= 2) {
                            doneSignal.complete(Unit)
                        }
                    }
                } catch (t: Throwable) {
                    if (t is CancellationException) throw t
                    // Ignore failed mirror probe
                } finally {
                    activeCalls.remove(call)
                    if (remaining.decrementAndGet() == 0) {
                        doneSignal.complete(Unit)
                    }
                }
            }
        }

        // Wait until 2 fast winners (>= 600 KB/s) arrive, or 1.4s after first winner, or 5.5s max probe window.
        val watchdog = launch {
            val deadline = System.currentTimeMillis() + 5_500L
            while (isActive && !aborted.get() && !doneSignal.isCompleted) {
                val now = System.currentTimeMillis()
                val first = firstWinnerAt.get()
                if (first > 0L && now - first >= 1_400L) {
                    doneSignal.complete(Unit)
                    break
                }
                if (now >= deadline) {
                    doneSignal.complete(Unit)
                    break
                }
                delay(80L)
            }
        }

        try {
            doneSignal.await()
        } finally {
            cancelHandle?.dispose()
            aborted.set(true)
            watchdog.cancel()
            activeCalls.forEach { runCatching { it.cancel() } }
            jobs.forEach { it.cancel() }
        }

        currentCoroutineContext().ensureActive()
        results.sortedByDescending { it.speedBytesPerSec }
    }

    private suspend fun downloadParallelRange(
        apkFile: File,
        totalBytes: Long,
        probed: List<MirrorProbeResult>,
        fallbackUrls: List<String>,
        onProgress: (ApkDownloadProgress) -> Unit,
    ): Boolean = coroutineScope {
        val slots = LinkedHashMap<String, MirrorSlot>()
        for (p in probed) {
            if (p.supportsRange) {
                slots[p.url] = MirrorSlot(p.url, true, max(50_000L, p.speedBytesPerSec))
            }
        }
        for (u in fallbackUrls) {
            if (!slots.containsKey(u)) {
                slots[u] = MirrorSlot(u, true, 30_000L)
            }
        }
        val mirrorList = slots.values.toList()
        if (mirrorList.isEmpty()) return@coroutineScope false

        val raf = RandomAccessFile(apkFile, "rw")
        val channel = raf.channel
        val activeCalls = CopyOnWriteArrayList<Call>()
        val aborted = AtomicBoolean(false)
        val downloaded = AtomicLong(0L)
        val speedMeter = TransferSpeedMeter()

        var tickerJob: Job? = null
        var workerJobs: List<kotlinx.coroutines.Deferred<Boolean>> = emptyList()

        // Immediately interrupt every active blocking OkHttp socket & stop progress ticks on cancellation.
        val cancelHandle = currentCoroutineContext()[Job]?.invokeOnCompletion {
            aborted.set(true)
            activeCalls.forEach { runCatching { it.cancel() } }
        }

        try {
            raf.setLength(totalBytes)

            // Persist the already-downloaded initial 64 KB probe block immediately so progress starts fast.
            val seed = probed.firstOrNull { it.initialBytes.isNotEmpty() && isZipMagic(it.initialBytes) }
            val startOffset = if (seed != null && seed.initialBytes.size.toLong() < totalBytes) {
                val seedBuf = ByteBuffer.wrap(seed.initialBytes)
                var pos = 0L
                while (seedBuf.hasRemaining()) {
                    pos += channel.write(seedBuf, pos)
                }
                downloaded.addAndGet(seed.initialBytes.size.toLong())
                speedMeter.record(seed.initialBytes.size.toLong())
                seed.initialBytes.size.toLong()
            } else {
                0L
            }

            val queue = ConcurrentLinkedQueue<ChunkRange>()
            var off = startOffset
            while (off < totalBytes) {
                val end = min(totalBytes - 1L, off + RANGE_CHUNK_BYTES - 1L)
                queue.add(ChunkRange(off, end))
                off = end + 1L
            }

            // Smooth ~6 Hz progress emitter with real-time sliding-window speed.
            tickerJob = launch(Dispatchers.IO) {
                while (isActive && !aborted.get()) {
                    val cur = downloaded.get().coerceAtMost(totalBytes)
                    if (!aborted.get() && isActive) {
                        onProgress(
                            ApkDownloadProgress(
                                fraction = (cur.toFloat() / totalBytes.toFloat()).coerceIn(0f, 0.999f),
                                downloadedBytes = cur,
                                totalBytes = totalBytes,
                                speedBytesPerSec = speedMeter.bytesPerSecond(),
                                stageLabel = "",
                            ),
                        )
                    }
                    delay(150L)
                }
            }

            fun pickMirror(exclude: Set<String>): MirrorSlot? {
                val now = System.currentTimeMillis()
                val ready = mirrorList.filter { it.isAvailable(now) && it.url !in exclude }
                    .sortedByDescending { it.scoreBps }
                if (ready.isNotEmpty()) {
                    val top = ready.first()
                    // Aggregate bandwidth across multiple fast mirrors instead of queueing all workers behind 1 mirror.
                    val idleFast = ready.firstOrNull {
                        it.semaphore.availablePermits > 0 &&
                            (it === top || it.scoreBps >= max(250_000L, (top.scoreBps * 35L) / 100L))
                    }
                    return idleFast ?: top
                }
                val anyAvailable = mirrorList.filter { it.isAvailable(now) }.sortedByDescending { it.scoreBps }
                if (anyAvailable.isNotEmpty()) {
                    val top = anyAvailable.first()
                    val idleFast = anyAvailable.firstOrNull {
                        it.semaphore.availablePermits > 0 &&
                            (it === top || it.scoreBps >= max(250_000L, (top.scoreBps * 35L) / 100L))
                    }
                    return idleFast ?: top
                }
                return mirrorList.minByOrNull { it.cooldownUntilMs.get() }
            }

            val workerCount = min(MAX_PARALLEL_WORKERS, max(1, queue.size))
            workerJobs = (0 until workerCount).map {
                async(Dispatchers.IO) {
                    val buf = ByteArray(32 * 1024)
                    while (isActive && !aborted.get()) {
                        val chunk = queue.poll() ?: break
                        val triedMirrors = HashSet<String>()
                        var chunkPos = chunk.start
                        var chunkDone = false

                        while (isActive && !aborted.get() && !chunkDone && chunk.attempts < 10) {
                            chunk.attempts++
                            val slot = pickMirror(triedMirrors) ?: break
                            triedMirrors.add(slot.url)
                            if (triedMirrors.size >= mirrorList.size) {
                                triedMirrors.clear()
                            }

                            slot.semaphore.acquire()
                            var call: Call? = null
                            var hadError = false
                            try {
                                if (aborted.get() || !isActive) {
                                    throw CancellationException("Download cancelled")
                                }
                                val expected = chunk.end - chunkPos + 1L
                                val req = Request.Builder()
                                    .url(slot.url)
                                    .header("Range", "bytes=$chunkPos-${chunk.end}")
                                    .header("Accept-Encoding", "identity")
                                    .build()
                                call = chunkHttp.newCall(req)
                                activeCalls.add(call)
                                if (aborted.get() || !isActive) {
                                    runCatching { call.cancel() }
                                    throw CancellationException("Download cancelled")
                                }
                                val chunkStartMs = System.currentTimeMillis()
                                var attemptWritten = 0L

                                call.execute().use { resp ->
                                    if (aborted.get() || !isActive) {
                                        throw CancellationException("Download cancelled")
                                    }
                                    if (resp.code == 429 || resp.code == 503) {
                                        slot.penalize(cooldownMs = 5_000L, severe = false)
                                        hadError = true
                                        return@use
                                    }
                                    if (resp.code != 206 && !(resp.code == 200 && chunkPos == 0L && chunk.end == totalBytes - 1L)) {
                                        slot.penalize(cooldownMs = 15_000L, severe = true)
                                        hadError = true
                                        return@use
                                    }
                                    val body = resp.body ?: run {
                                        slot.penalize(cooldownMs = 10_000L, severe = true)
                                        hadError = true
                                        return@use
                                    }
                                    val bestAlternativeBps = mirrorList
                                        .filter { it !== slot && it.isAvailable(System.currentTimeMillis()) }
                                        .maxOfOrNull { it.scoreBps } ?: 0L
                                    val slowThresholdBps = if (bestAlternativeBps >= MIN_ACCEPTABLE_CHUNK_BPS) {
                                        max(MIN_ACCEPTABLE_CHUNK_BPS, bestAlternativeBps / 3L)
                                    } else {
                                        0L
                                    }

                                    body.byteStream().use { input ->
                                        while (attemptWritten < expected) {
                                            if (aborted.get() || !isActive) {
                                                throw CancellationException("Download cancelled")
                                            }
                                            val toRead = min(buf.size.toLong(), expected - attemptWritten).toInt()
                                            val n = input.read(buf, 0, toRead)
                                            if (n < 0) break
                                            if (n > 0) {
                                                if (aborted.get() || !isActive) {
                                                    throw CancellationException("Download cancelled")
                                                }
                                                val bb = ByteBuffer.wrap(buf, 0, n)
                                                var writeAt = chunkPos + attemptWritten
                                                while (bb.hasRemaining()) {
                                                    writeAt += channel.write(bb, writeAt)
                                                }
                                                attemptWritten += n.toLong()
                                                downloaded.addAndGet(n.toLong())
                                                speedMeter.record(n.toLong())

                                                if (slowThresholdBps > 0L) {
                                                    val elapsed = System.currentTimeMillis() - chunkStartMs
                                                    if (elapsed >= SLOW_CHUNK_GRACE_MS) {
                                                        val avgBps = (attemptWritten * 1_000L) / elapsed
                                                        if (avgBps < slowThresholdBps) {
                                                            slot.penalize(cooldownMs = 15_000L, severe = false)
                                                            call?.cancel()
                                                            break
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }

                                chunkPos += attemptWritten
                                val elapsed = max(1L, System.currentTimeMillis() - chunkStartMs)
                                if (chunkPos > chunk.end) {
                                    slot.reward((attemptWritten * 1_000L) / elapsed)
                                    chunkDone = true
                                } else if (attemptWritten == 0L) {
                                    slot.penalize(cooldownMs = 8_000L, severe = true)
                                    hadError = true
                                }
                            } catch (t: Throwable) {
                                if (t is CancellationException) throw t
                                // Convert socket-close / ClosedChannelException caused by cancellation
                                // into CancellationException so it NEVER crashes the caller's scope.
                                if (aborted.get() || !isActive) {
                                    throw CancellationException("Download cancelled")
                                }
                                slot.penalize(cooldownMs = 8_000L, severe = true)
                                hadError = true
                            } finally {
                                call?.let { activeCalls.remove(it) }
                                slot.semaphore.release()
                            }

                            if (hadError && !chunkDone && isActive && !aborted.get()) {
                                delay(250L)
                            }
                        }

                        if (!chunkDone) {
                            if (aborted.get() || !isActive) {
                                throw CancellationException("Download cancelled")
                            }
                            aborted.set(true)
                            return@async false
                        }
                    }
                    !aborted.get() && isActive
                }
            }

            val allOk = workerJobs.awaitAll().all { it }
            currentCoroutineContext().ensureActive()
            tickerJob.cancel()
            if (allOk && !aborted.get() && downloaded.get() >= totalBytes) {
                channel.force(false)
                onProgress(
                    ApkDownloadProgress(
                        fraction = 1f,
                        downloadedBytes = totalBytes,
                        totalBytes = totalBytes,
                        speedBytesPerSec = speedMeter.bytesPerSecond(),
                        stageLabel = "",
                    ),
                )
                true
            } else {
                false
            }
        } finally {
            withContext(NonCancellable) {
                aborted.set(true)
                cancelHandle?.dispose()
                tickerJob?.cancel()
                activeCalls.forEach { runCatching { it.cancel() } }
                workerJobs.forEach { it.cancel() }
                // Wait for worker/ticker coroutines to finish writing BEFORE closing the file channel!
                withTimeoutOrNull(3_000L) {
                    runCatching { tickerJob?.join() }
                    workerJobs.forEach { runCatching { it.join() } }
                }
                runCatching { channel.close() }
                runCatching { raf.close() }
            }
        }
    }

    private suspend fun downloadSingleStream(
        apkFile: File,
        candidates: List<String>,
        onProgress: (ApkDownloadProgress) -> Unit,
    ): Boolean {
        val aborted = AtomicBoolean(false)
        val activeCall = AtomicReference<Call?>(null)
        val cancelHandle = currentCoroutineContext()[Job]?.invokeOnCompletion {
            aborted.set(true)
            activeCall.get()?.cancel()
        }

        try {
            for ((index, candidateUrl) in candidates.withIndex()) {
                currentCoroutineContext().ensureActive()
                if (aborted.get()) throw CancellationException("Download cancelled")
                onProgress(
                    ApkDownloadProgress(
                        fraction = 0f,
                        stageLabel = if (index == 0) "正在连接下载通道…" else "正在切换备用加速通道…",
                    ),
                )
                val speedMeter = TransferSpeedMeter()
                val ok = try {
                    val req = Request.Builder()
                        .url(candidateUrl)
                        .header("Accept-Encoding", "identity")
                        .build()
                    val call = streamHttp.newCall(req)
                    activeCall.set(call)
                    if (aborted.get() || !currentCoroutineContext().isActive) {
                        runCatching { call.cancel() }
                        throw CancellationException("Download cancelled")
                    }
                    call.execute().use { resp ->
                        if (aborted.get() || !currentCoroutineContext().isActive) {
                            throw CancellationException("Download cancelled")
                        }
                        if (!resp.isSuccessful) return@use false
                        val body = resp.body ?: return@use false
                        val total = body.contentLength()
                        var written = 0L
                        var lastEmitMs = 0L
                        var verifiedMagic = false
                        body.byteStream().use { input ->
                            apkFile.outputStream().use { output ->
                                val buf = ByteArray(32 * 1024)
                                while (true) {
                                    currentCoroutineContext().ensureActive()
                                    if (aborted.get()) throw CancellationException("Download cancelled")
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    if (n == 0) continue
                                    if (!verifiedMagic) {
                                        if (written == 0L && n >= 4 && !isZipMagic(buf, n)) {
                                            return@use false
                                        }
                                        verifiedMagic = true
                                    }
                                    output.write(buf, 0, n)
                                    written += n.toLong()
                                    speedMeter.record(n.toLong())
                                    val now = System.currentTimeMillis()
                                    if ((lastEmitMs == 0L || now - lastEmitMs >= 150L) && !aborted.get() && currentCoroutineContext().isActive) {
                                        lastEmitMs = now
                                        val frac = if (total > 0L) (written.toFloat() / total.toFloat()).coerceIn(0f, 0.999f) else 0f
                                        onProgress(
                                            ApkDownloadProgress(
                                                fraction = frac,
                                                downloadedBytes = written,
                                                totalBytes = total,
                                                speedBytesPerSec = speedMeter.bytesPerSecond(),
                                                stageLabel = "",
                                            ),
                                        )
                                    }
                                }
                            }
                        }
                        currentCoroutineContext().ensureActive()
                        if (written > 1024L && (total <= 0L || written == total)) {
                            onProgress(
                                ApkDownloadProgress(
                                    fraction = 1f,
                                    downloadedBytes = written,
                                    totalBytes = if (total > 0L) total else written,
                                    speedBytesPerSec = speedMeter.bytesPerSecond(),
                                    stageLabel = "",
                                ),
                            )
                            true
                        } else {
                            false
                        }
                    }
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    if (aborted.get() || !currentCoroutineContext().isActive) {
                        throw CancellationException("Download cancelled")
                    }
                    false
                } finally {
                    activeCall.set(null)
                }
                if (ok) return true
            }
            return false
        } finally {
            aborted.set(true)
            cancelHandle?.dispose()
            activeCall.getAndSet(null)?.let { runCatching { it.cancel() } }
        }
    }

    private fun verifyDownloadedApk(context: Context, apkFile: File, expectedTotalBytes: Long): Boolean {
        if (!apkFile.exists() || apkFile.length() <= 1024L) return false
        if (expectedTotalBytes > 0L && apkFile.length() != expectedTotalBytes) return false
        val header = ByteArray(4)
        val read = runCatching {
            apkFile.inputStream().use { it.read(header) }
        }.getOrDefault(0)
        if (!isZipMagic(header, read)) return false

        // Reject mismatched APK packages (e.g., captive portal / wrong archive).
        val pkgInfo = runCatching {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, 0)
        }.getOrNull()
        if (pkgInfo != null && pkgInfo.packageName != context.packageName) {
            return false
        }
        return true
    }

    /**
     * Downloads and verifies the APK file to cache, returning the verified [File] or `null` on failure.
     * Throws [CancellationException] immediately if the calling coroutine is cancelled.
     */
    suspend fun downloadApkFile(
        context: Context,
        downloadUrl: String,
        mirrors: List<String> = emptyList(),
        onProgressUpdate: (ApkDownloadProgress) -> Unit,
    ): File? = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "apk_updates").apply { mkdirs() }
        val apkFile = File(dir, "auv_update.apk")
        // Unique temp file per attempt prevents rapid cancel+retry collisions.
        val tmpFile = File(dir, "auv_update_${System.nanoTime()}.apk.part")

        val candidates = expandMirrorDownloadUrls(downloadUrl, mirrors)
        if (candidates.isEmpty()) return@withContext null

        try {
            currentCoroutineContext().ensureActive()
            onProgressUpdate(ApkDownloadProgress(fraction = 0f, stageLabel = "正在优选最快通道…"))

            val probed = probeFastestMirrors(candidates)
            currentCoroutineContext().ensureActive()

            val rangeWinners = probed.filter { it.supportsRange && it.totalBytes > 256 * 1024L }
            val expectedTotalBytes = rangeWinners.firstOrNull()?.totalBytes
                ?: probed.firstOrNull { it.totalBytes > 0L }?.totalBytes
                ?: -1L

            var ok = false
            if (rangeWinners.isNotEmpty() && expectedTotalBytes > 256 * 1024L) {
                ok = downloadParallelRange(
                    apkFile = tmpFile,
                    totalBytes = expectedTotalBytes,
                    probed = rangeWinners,
                    fallbackUrls = candidates,
                    onProgress = onProgressUpdate,
                )
            }

            currentCoroutineContext().ensureActive()
            if (!ok) {
                if (tmpFile.exists()) tmpFile.delete()
                val orderedStreamUrls = (probed.map { it.url } + candidates).distinct()
                ok = downloadSingleStream(
                    apkFile = tmpFile,
                    candidates = orderedStreamUrls,
                    onProgress = onProgressUpdate,
                )
            }

            currentCoroutineContext().ensureActive()
            if (!ok || !verifyDownloadedApk(context, tmpFile, expectedTotalBytes)) {
                return@withContext null
            }

            if (apkFile.exists()) apkFile.delete()
            if (!tmpFile.renameTo(apkFile)) {
                tmpFile.copyTo(apkFile, overwrite = true)
                tmpFile.delete()
            }
            apkFile
        } finally {
            if (tmpFile.exists()) {
                runCatching { tmpFile.delete() }
            }
        }
    }

    fun canRequestPackageInstalls(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
        return runCatching {
            context.packageManager.canRequestPackageInstalls()
        }.getOrDefault(true)
    }

    fun openManageUnknownAppSourcesSettings(context: Context): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
        val pkgUri = Uri.parse("package:${context.packageName}")
        val candidates = listOf(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, pkgUri),
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES),
            Intent(Settings.ACTION_SECURITY_SETTINGS),
            Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS),
            Intent(Settings.ACTION_SETTINGS),
        )
        for (intent in candidates) {
            if (context !is Activity) {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val started = runCatching {
                context.startActivity(intent)
                true
            }.getOrDefault(false)
            if (started) return true
        }
        return false
    }

    @Suppress("DEPRECATION")
    fun launchApkInstallerDetailed(
        context: Context,
        apkFile: File,
        fileProviderAuthority: String,
    ): ApkInstallLaunchResult {
        if (!apkFile.exists() || apkFile.length() <= 1024L) {
            return ApkInstallLaunchResult.FAILED
        }
        if (!canRequestPackageInstalls(context)) {
            return ApkInstallLaunchResult.NEEDS_UNKNOWN_SOURCES_PERMISSION
        }
        val uri: Uri = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                FileProvider.getUriForFile(context, fileProviderAuthority, apkFile)
            } else {
                Uri.fromFile(apkFile)
            }
        }.getOrNull() ?: return ApkInstallLaunchResult.FAILED

        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (context !is Activity) {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }
        val installIntent = Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
            data = uri
            putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (context !is Activity) {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
        }

        for (candidate in listOf(viewIntent, installIntent)) {
            runCatching {
                val resolved = context.packageManager.queryIntentActivities(
                    candidate,
                    PackageManager.MATCH_DEFAULT_ONLY,
                )
                for (info in resolved) {
                    val pkg = info.activityInfo?.packageName
                    if (!pkg.isNullOrBlank()) {
                        context.grantUriPermission(pkg, uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }
            }
            val ok = runCatching {
                context.startActivity(candidate)
                true
            }.getOrDefault(false)
            if (ok) return ApkInstallLaunchResult.LAUNCHED
        }
        return ApkInstallLaunchResult.FAILED
    }

    fun launchApkInstaller(
        context: Context,
        apkFile: File,
        fileProviderAuthority: String,
    ): Boolean = launchApkInstallerDetailed(
        context = context,
        apkFile = apkFile,
        fileProviderAuthority = fileProviderAuthority,
    ) == ApkInstallLaunchResult.LAUNCHED

    suspend fun downloadAndInstallApk(
        context: Context,
        downloadUrl: String,
        fileProviderAuthority: String,
        mirrors: List<String> = emptyList(),
        onProgressUpdate: (ApkDownloadProgress) -> Unit,
    ): Boolean {
        val apkFile = downloadApkFile(
            context = context,
            downloadUrl = downloadUrl,
            mirrors = mirrors,
            onProgressUpdate = onProgressUpdate,
        ) ?: return false
        return launchApkInstaller(context, apkFile, fileProviderAuthority)
    }

    /** Backwards-compatible overload emitting simple 0f..1f progress fraction. */
    suspend fun downloadAndInstallApk(
        context: Context,
        downloadUrl: String,
        fileProviderAuthority: String,
        onProgress: (Float) -> Unit,
    ): Boolean = downloadAndInstallApk(
        context = context,
        downloadUrl = downloadUrl,
        fileProviderAuthority = fileProviderAuthority,
        mirrors = emptyList(),
        onProgressUpdate = { onProgress(it.fraction) },
    )

    fun compareSemVer(a: String, b: String): Int {
        val pa = a.trim().replace(Regex("^(?:(?:android|macos|windows|linux|desktop)-)?v", RegexOption.IGNORE_CASE), "")
            .substringBefore('-')
            .split('.')
            .map { it.toIntOrNull() ?: 0 }
        val pb = b.trim().replace(Regex("^(?:(?:android|macos|windows|linux|desktop)-)?v", RegexOption.IGNORE_CASE), "")
            .substringBefore('-')
            .split('.')
            .map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(pa.size, pb.size)) {
            val av = pa.getOrElse(i) { 0 }
            val bv = pb.getOrElse(i) { 0 }
            if (av != bv) return av.compareTo(bv)
        }
        return 0
    }

    fun isNewerSemVer(candidate: String, current: String): Boolean =
        compareSemVer(candidate, current) > 0
}
