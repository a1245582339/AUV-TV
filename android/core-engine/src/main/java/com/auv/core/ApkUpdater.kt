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
    val notes: String = "",
    val pub_date: String = "",
    val android: Map<String, AndroidUpdateArtifact> = emptyMap(),
)

data class AvailableApkUpdate(
    val version: String,
    val notes: String,
    val downloadUrl: String,
)

object ApkUpdater {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val http = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    private val endpoints = listOf(
        "https://auvtv.bbroot.com/api/desktop/latest.json",
        "https://auvtv.ccwu.cc/api/desktop/latest.json",
        "https://auvbox.bbroot.com/api/desktop/latest.json",
    )

    suspend fun checkForUpdate(
        currentVersion: String,
        variantKey: String, // e.g. "mobile-arm64", "tv-arm64", "tv-armv7"
    ): AvailableApkUpdate? = withContext(Dispatchers.IO) {
        for (ep in endpoints) {
            val res = runCatching {
                val req = Request.Builder().url(ep).build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) return@use null
                    val body = resp.body?.string() ?: return@use null
                    json.decodeFromString<LatestUpdateManifest>(body)
                }
            }.getOrNull() ?: continue

            val artifact = res.android[variantKey] ?: continue
            if (artifact.url.isNotBlank() && isNewerSemVer(res.version, currentVersion)) {
                return@withContext AvailableApkUpdate(
                    version = res.version,
                    notes = res.notes,
                    downloadUrl = artifact.url,
                )
            }
            return@withContext null
        }
        null
    }

    suspend fun downloadAndInstallApk(
        context: Context,
        downloadUrl: String,
        fileProviderAuthority: String,
        onProgress: (Float) -> Unit,
    ): Boolean = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "apk_updates").apply { mkdirs() }
        val apkFile = File(dir, "auv_update.apk")
        val ok = runCatching {
            val req = Request.Builder().url(downloadUrl).build()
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
                true
            }
        }.getOrDefault(false)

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
