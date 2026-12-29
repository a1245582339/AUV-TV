package com.auv.core

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.BaseDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import java.io.EOFException
import java.io.File
import java.io.IOException

/**
 * In-process Media3 [DataSource] for `auvcache://` URIs.
 * Decrypts encrypted `.auvc` / `.auvp` / `.auvk` / `.auvs` chunks directly in memory at any
 * arbitrary byte offset (O(1) Seek) so offline videos play strictly inside this app with zero
 * plaintext media files on disk and zero network traffic.
 */
@OptIn(UnstableApi::class)
class AuvVaultDataSource(
    private val vault: AuvOfflineVault,
) : BaseDataSource(/* isNetwork = */ false) {

    class Factory(private val vault: AuvOfflineVault) : DataSource.Factory {
        override fun createDataSource(): DataSource = AuvVaultDataSource(vault)
    }

    private sealed interface Target {
        data class ProgressiveStream(val entryId: String, val totalBytes: Long) : Target
        data class SingleEncryptedFile(val entryId: String, val fileName: String, val totalBytes: Long) : Target
    }

    private var currentUri: Uri? = null
    private var target: Target? = null
    private var readPosition: Long = 0L
    private var bytesRemaining: Long = 0L
    private var opened: Boolean = false

    override fun open(dataSpec: DataSpec): Long {
        val uri = dataSpec.uri
        if (!uri.scheme.equals(AuvOfflineVault.SCHEME, ignoreCase = true)) {
            throw IOException("Unsupported vault URI scheme: ${uri.scheme}")
        }
        val entryId = uri.host?.takeIf { it.isNotBlank() }
            ?: throw IOException("Missing vault entryId in URI: $uri")
        val segments = uri.pathSegments.orEmpty()
        val firstSeg = segments.firstOrNull().orEmpty()

        val resolvedTarget: Target = when (firstSeg) {
            "stream" -> {
                val manifest = vault.loadManifest(entryId)
                    ?: throw IOException("Offline cache manifest missing for $entryId")
                if (manifest.totalBytes <= 0L) {
                    throw IOException("Offline progressive stream has zero bytes: $entryId")
                }
                Target.ProgressiveStream(entryId, manifest.totalBytes)
            }
            "playlist.m3u8" -> {
                val file = vault.playlistFile(entryId)
                if (!file.exists()) throw IOException("Offline playlist missing for $entryId")
                Target.SingleEncryptedFile(entryId, AuvOfflineVault.PLAYLIST_FILE_NAME, file.length())
            }
            "seg" -> {
                val idx = segments.getOrNull(1)?.toIntOrNull()
                    ?: throw IOException("Invalid offline segment index: $uri")
                val fileName = AuvOfflineVault.blockFileName(idx)
                val file = File(vault.entryDir(entryId), fileName)
                if (!file.exists()) throw IOException("Offline segment missing: $fileName")
                Target.SingleEncryptedFile(entryId, fileName, file.length())
            }
            "key" -> {
                val idx = segments.getOrNull(1)?.toIntOrNull()
                    ?: throw IOException("Invalid offline key index: $uri")
                val fileName = "key_$idx.auvk"
                val file = File(vault.entryDir(entryId), fileName)
                if (!file.exists()) throw IOException("Offline key missing: $fileName")
                Target.SingleEncryptedFile(entryId, fileName, file.length())
            }
            "map" -> {
                val idx = segments.getOrNull(1)?.toIntOrNull()
                    ?: throw IOException("Invalid offline map index: $uri")
                val fileName = "map_$idx.auvc"
                val file = File(vault.entryDir(entryId), fileName)
                if (!file.exists()) throw IOException("Offline init map missing: $fileName")
                Target.SingleEncryptedFile(entryId, fileName, file.length())
            }
            "sub" -> {
                val idx = segments.getOrNull(1)?.substringBefore('.')?.toIntOrNull()
                    ?: throw IOException("Invalid offline subtitle index: $uri")
                val fileName = "sub_$idx.auvs"
                val file = File(vault.entryDir(entryId), fileName)
                if (!file.exists()) throw IOException("Offline subtitle missing: $fileName")
                Target.SingleEncryptedFile(entryId, fileName, file.length())
            }
            else -> throw IOException("Unknown vault path: $uri")
        }

        val totalLen = when (resolvedTarget) {
            is Target.ProgressiveStream -> resolvedTarget.totalBytes
            is Target.SingleEncryptedFile -> resolvedTarget.totalBytes
        }
        val startPos = dataSpec.position
        if (startPos < 0L || startPos > totalLen) {
            throw EOFException("Requested offset $startPos beyond vault asset size $totalLen")
        }
        val available = totalLen - startPos
        val toRead = if (dataSpec.length != C.LENGTH_UNSET.toLong()) {
            minOf(available, dataSpec.length)
        } else {
            available
        }

        transferInitializing(dataSpec)
        currentUri = uri
        target = resolvedTarget
        readPosition = startPos
        bytesRemaining = toRead
        opened = true
        transferStarted(dataSpec)
        return bytesRemaining
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (length == 0) return 0
        if (bytesRemaining <= 0L) return C.RESULT_END_OF_INPUT
        val activeTarget = target ?: return C.RESULT_END_OF_INPUT
        val reqLen = minOf(length.toLong(), bytesRemaining).toInt()
        val n = when (activeTarget) {
            is Target.ProgressiveStream -> vault.readProgressiveRange(
                entryId = activeTarget.entryId,
                streamOffset = readPosition,
                output = buffer,
                outputOffset = offset,
                maxLength = reqLen,
            )
            is Target.SingleEncryptedFile -> vault.readEncryptedFileRange(
                entryId = activeTarget.entryId,
                fileName = activeTarget.fileName,
                fileOffset = readPosition,
                output = buffer,
                outputOffset = offset,
                maxLength = reqLen,
            )
        }
        if (n <= 0) {
            return C.RESULT_END_OF_INPUT
        }
        readPosition += n.toLong()
        bytesRemaining -= n.toLong()
        bytesTransferred(n)
        return n
    }

    override fun getUri(): Uri? = currentUri

    override fun close() {
        currentUri = null
        target = null
        bytesRemaining = 0L
        if (opened) {
            opened = false
            transferEnded()
        }
    }
}
