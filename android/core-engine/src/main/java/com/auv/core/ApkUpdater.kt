package com.auv.core

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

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

object ApkUpdater {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val checkHttp = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(8, TimeUnit.SECONDS)
        .callTimeout(10, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val proxyHosts = listOf(
        "auvtv.bbroot.com",
        "auvbox.bbroot.com",
        "auvtv.ccwu.cc",
        "tvbox-web-87r.pages.dev",
    )

    private val endpoints = proxyHosts.map { "https://$it/api/desktop/latest.json" }

    suspend fun checkForUpdateDetailed(
        currentVersion: String,
        variantKey: String, // e.g. "mobile-arm64", "tv-arm64", "tv-armv7"
    ): UpdateCheckResult = withContext(Dispatchers.IO) {
        for (ep in endpoints) {
            val res = runCatching {
                val req = Request.Builder().url(ep).build()
                checkHttp.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val body = resp.body?.string() ?: return@use null
                    json.decodeFromString<LatestUpdateManifest>(body)
                }
            }.getOrNull() ?: continue

            val cleanVersion = res.version.trim()
            if (cleanVersion.isEmpty()) continue

            val artifactUrl = resolveAndroidArtifactUrl(res, ep, variantKey)
            if (artifactUrl.isNotBlank() && isNewerSemVer(cleanVersion, currentVersion)) {
                return@withContext UpdateCheckResult.Available(
                    AvailableApkUpdate(
                        version = cleanVersion,
                        notes = res.notes,
                        downloadUrl = artifactUrl,
                    ),
                )
            }
            return@withContext UpdateCheckResult.UpToDate(cleanVersion)
        }
        UpdateCheckResult.Failed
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
            ?: proxyHosts.first()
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
        urls.add(clean)
        for (host in proxyHosts) {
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
