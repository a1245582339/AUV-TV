package com.auv.core

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@Serializable
data class AndroidUpdateArtifact(
    val url: String = "",
    val sha256: String? = null,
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
)

sealed interface UpdateCheckResult {
    data class Available(val update: AvailableApkUpdate) : UpdateCheckResult
    data class UpToDate(val latestVersion: String) : UpdateCheckResult
    data object Failed : UpdateCheckResult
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

object ApkUpdater {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val sharedPool = ConnectionPool(6, 5, TimeUnit.MINUTES)

    private val checkHttp = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val http = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectionPool(sharedPool)
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val proxyHosts = listOf(
        "auvtv.bbroot.com",
        "auvbox.bbroot.com",
        "auvtv.ccwu.cc",
        "tvbox-web-87r.pages.dev",
    )

    @Volatile
    private var lastFastestHost: String? = null

    private fun orderedProxyHosts(): List<String> {
        val fastest = lastFastestHost
        if (fastest == null || fastest !in proxyHosts) return proxyHosts
        return listOf(fastest) + proxyHosts.filter { it != fastest }
    }

    internal suspend fun raceEndpoints(
        endpoints: List<String>,
        fetchOne: suspend (String) -> LatestUpdateManifest?,
        onCancelPending: (() -> Unit)? = null,
    ): Pair<String, LatestUpdateManifest>? = supervisorScope {
        if (endpoints.isEmpty()) return@supervisorScope null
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
        result
    }

    suspend fun checkForUpdateDetailed(
        currentVersion: String,
        variantKey: String, // e.g. "mobile-arm64", "tv-arm64", "tv-armv7"
    ): UpdateCheckResult = withContext(Dispatchers.IO) {
        val endpoints = orderedProxyHosts().map { "https://$it/api/desktop/latest.json" }
        val activeCalls = CopyOnWriteArrayList<Call>()

        val winningPair = raceEndpoints(
            endpoints = endpoints,
            fetchOne = { ep ->
                val req = Request.Builder()
                    .url(ep)
                    .header("Accept", "application/json")
                    .build()
                val call = checkHttp.newCall(req)
                activeCalls.add(call)
                try {
                    call.execute().use { resp ->
                        if (!resp.isSuccessful) return@use null
                        val body = resp.body?.string() ?: return@use null
                        json.decodeFromString<LatestUpdateManifest>(body)
                    }
                } finally {
                    activeCalls.remove(call)
                }
            },
            onCancelPending = {
                activeCalls.forEach { runCatching { it.cancel() } }
            },
        ) ?: return@withContext UpdateCheckResult.Failed

        val (winningEndpoint, res) = winningPair
        runCatching { Uri.parse(winningEndpoint).host }
            .getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?.let { lastFastestHost = it }

        val cleanVersion = res.version.trim()
        if (cleanVersion.isEmpty()) return@withContext UpdateCheckResult.Failed

        val artifactUrl = resolveAndroidArtifactUrl(res, winningEndpoint, variantKey)
        if (artifactUrl.isNotBlank() && isNewerSemVer(cleanVersion, currentVersion)) {
            UpdateCheckResult.Available(
                AvailableApkUpdate(
                    version = cleanVersion,
                    notes = res.notes,
                    downloadUrl = artifactUrl,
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

    private fun resolveAndroidArtifactUrl(
        manifest: LatestUpdateManifest,
        endpointUrl: String,
        variantKey: String,
    ): String {
        val explicit = manifest.android[variantKey]?.url?.trim().orEmpty()
        if (explicit.isNotBlank()) return explicit

        val tag = manifest.tag.trim().ifBlank {
            val v = manifest.version.trim().trimStart('v', 'V')
            if (v.isNotBlank()) "v$v" else ""
        }
        if (tag.isBlank()) return ""
        val assetName = when (variantKey) {
            "mobile-arm64" -> "AUV-$tag-Android-Phone-Tablet-arm64.apk"
            "tv-arm64" -> "AUV-$tag-AndroidTV-64bit-arm64.apk"
            "tv-armv7" -> "AUV-$tag-AndroidTV-32bit-armv7.apk"
            else -> return ""
        }
        val host = runCatching { Uri.parse(endpointUrl).host }.getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: orderedProxyHosts().first()
        return "https://$host/api/desktop/download/$tag/$assetName"
    }

    private fun expandMirrorDownloadUrls(primaryUrl: String): List<String> {
        val clean = primaryUrl.trim()
        if (clean.isEmpty()) return emptyList()
        val parsed = runCatching { Uri.parse(clean) }.getOrNull() ?: return listOf(clean)
        val path = parsed.encodedPath ?: return listOf(clean)
        if (!path.startsWith("/api/desktop/download/") && !path.startsWith("/api/release/download/")) {
            return listOf(clean)
        }
        val urls = LinkedHashSet<String>()
        lastFastestHost?.let { urls.add("https://$it$path") }
        urls.add(clean)
        for (host in orderedProxyHosts()) {
            urls.add("https://$host$path")
        }
        return urls.toList()
    }

    suspend fun downloadAndInstallApk(
        context: Context,
        downloadUrl: String,
        fileProviderAuthority: String,
        onProgress: (Float) -> Unit,
    ): Boolean = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "apk_updates").apply { mkdirs() }
        val apkFile = File(dir, "auv_update.apk")
        val candidates = expandMirrorDownloadUrls(downloadUrl)
        var ok = false
        for (candidateUrl in candidates) {
            ok = runCatching {
                val req = Request.Builder().url(candidateUrl).build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use false
                    val body = resp.body ?: return@use false
                    val total = body.contentLength()
                    var written = 0L
                    body.byteStream().use { input ->
                        apkFile.outputStream().use { output ->
                            val buf = ByteArray(16 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                output.write(buf, 0, n)
                                written += n
                                if (total > 0) {
                                    onProgress((written.toFloat() / total.toFloat()).coerceIn(0f, 1f))
                                }
                            }
                        }
                    }
                    written > 1024L
                }
            }.getOrDefault(false)
            if (ok) break
        }

        if (!ok) return@withContext false

        val uri: Uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            FileProvider.getUriForFile(context, fileProviderAuthority, apkFile)
        } else {
            Uri.fromFile(apkFile)
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        context.startActivity(intent)
        true
    }

    fun isNewerSemVer(candidate: String, current: String): Boolean {
        val a = candidate.trimStart('v', 'V').split('.').map { it.toIntOrNull() ?: 0 }
        val b = current.trimStart('v', 'V').split('.').map { it.toIntOrNull() ?: 0 }
        for (i in 0 until maxOf(a.size, b.size)) {
            val av = a.getOrElse(i) { 0 }
            val bv = b.getOrElse(i) { 0 }
            if (av != bv) return av > bv
        }
        return false
    }
}
