package com.auv.core

import android.content.Context
import android.os.StatFs
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.ConcurrentHashMap
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/**
 * App-private encrypted chunked media vault stored under `noBackupFilesDir/auv_vault/`.
 *
 * Guarantees:
 * - Zero complete `.mp4` / `.mkv` / `.ts` files on disk (2 MiB encrypted `.auvc` chunks only).
 * - App-internal sandbox + `.nomedia` -> completely invisible to Android Gallery / MediaStore / file managers.
 * - Envelope AES-256-CTR encryption tied to Android Keystore -> playable strictly inside this app.
 */
class AuvOfflineVault(
    private val vaultRoot: File,
    val crypto: AuvVaultCrypto,
) {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    private val indexLock = Any()
    private val keyCache = ConcurrentHashMap<String, Pair<ByteArray, ByteArray>>() // entryId -> (dek, salt)
    private val manifestCache = ConcurrentHashMap<String, OfflineCacheManifest>()

    init {
        ensureVaultRootReady()
    }

    private fun ensureVaultRootReady() {
        if (!vaultRoot.exists()) {
            vaultRoot.mkdirs()
        }
        val nomedia = File(vaultRoot, ".nomedia")
        if (!nomedia.exists()) {
            runCatching { nomedia.createNewFile() }
        }
    }

    fun vaultDir(): File {
        ensureVaultRootReady()
        return vaultRoot
    }

    fun entryDir(entryId: String): File {
        val safeId = sanitizeId(entryId)
        val dir = File(vaultDir(), safeId)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        val nomedia = File(dir, ".nomedia")
        if (!nomedia.exists()) {
            runCatching { nomedia.createNewFile() }
        }
        return dir
    }

    fun blockFile(entryId: String, blockIndex: Int): File =
        File(entryDir(entryId), blockFileName(blockIndex))

    fun keyFile(entryId: String, keyIndex: Int): File =
        File(entryDir(entryId), "key_$keyIndex.auvk")

    fun mapFile(entryId: String, mapIndex: Int): File =
        File(entryDir(entryId), "map_$mapIndex.auvc")

    fun playlistFile(entryId: String): File =
        File(entryDir(entryId), PLAYLIST_FILE_NAME)

    fun danmakuFile(entryId: String): File =
        File(entryDir(entryId), DANMAKU_FILE_NAME)

    fun coverFile(entryId: String): File =
        File(entryDir(entryId), COVER_FILE_NAME)

    fun subtitleFile(entryId: String, subIndex: Int): File =
        File(entryDir(entryId), "sub_$subIndex.auvs")

    fun manifestFile(entryId: String): File =
        File(entryDir(entryId), MANIFEST_FILE_NAME)

    // --- Index persistence (atomic temp-file swap) ---

    fun loadEntries(): List<OfflineCacheEntry> = synchronized(indexLock) {
        val idxFile = File(vaultDir(), INDEX_FILE_NAME)
        if (!idxFile.exists()) return emptyList()
        runCatching {
            json.decodeFromString<OfflineCacheIndex>(idxFile.readText(Charsets.UTF_8)).entries
        }.getOrDefault(emptyList())
    }

    fun saveEntries(entries: List<OfflineCacheEntry>) = synchronized(indexLock) {
        val dir = vaultDir()
        val target = File(dir, INDEX_FILE_NAME)
        val tmp = File(dir, "$INDEX_FILE_NAME.tmp")
        val payload = json.encodeToString(OfflineCacheIndex(entries = entries))
        tmp.writeText(payload, Charsets.UTF_8)
        if (!tmp.renameTo(target)) {
            target.writeText(payload, Charsets.UTF_8)
            tmp.delete()
        }
    }

    fun upsertEntry(entry: OfflineCacheEntry): List<OfflineCacheEntry> = synchronized(indexLock) {
        val cur = loadEntries().toMutableList()
        val idx = cur.indexOfFirst { it.entryId == entry.entryId }
        if (idx >= 0) {
            cur[idx] = entry
        } else {
            cur.add(0, entry)
        }
        saveEntries(cur)
        cur
    }

    fun updateEntry(entryId: String, transform: (OfflineCacheEntry) -> OfflineCacheEntry): List<OfflineCacheEntry> =
        synchronized(indexLock) {
            val cur = loadEntries().toMutableList()
            val idx = cur.indexOfFirst { it.entryId == entryId }
            if (idx >= 0) {
                cur[idx] = transform(cur[idx])
                saveEntries(cur)
            }
            cur
        }

    // --- Manifest & Key management ---

    fun initOrLoadManifest(
        entryId: String,
        streamKind: OfflineStreamKind,
        mimeType: String,
    ): OfflineCacheManifest {
        loadManifest(entryId)?.let { return it }
        val (dek, wrapped) = crypto.generateAndWrapEntryKey()
        val salt = crypto.decodeSalt(wrapped)
        val manifest = OfflineCacheManifest(
            entryId = sanitizeId(entryId),
            wrappedKey = wrapped,
            streamKind = streamKind,
            mimeType = mimeType,
        )
        saveManifest(manifest)
        keyCache[manifest.entryId] = dek to salt
        return manifest
    }

    fun loadManifest(entryId: String): OfflineCacheManifest? {
        val safeId = sanitizeId(entryId)
        manifestCache[safeId]?.let { return it }
        val file = File(File(vaultDir(), safeId), MANIFEST_FILE_NAME)
        if (!file.exists()) return null
        val parsed = runCatching {
            json.decodeFromString<OfflineCacheManifest>(file.readText(Charsets.UTF_8))
        }.getOrNull() ?: return null
        manifestCache[safeId] = parsed
        return parsed
    }

    fun saveManifest(manifest: OfflineCacheManifest) {
        val safeId = sanitizeId(manifest.entryId)
        val dir = entryDir(safeId)
        val target = File(dir, MANIFEST_FILE_NAME)
        val tmp = File(dir, "$MANIFEST_FILE_NAME.tmp")
        val payload = json.encodeToString(manifest)
        tmp.writeText(payload, Charsets.UTF_8)
        if (!tmp.renameTo(target)) {
            target.writeText(payload, Charsets.UTF_8)
            tmp.delete()
        }
        manifestCache[safeId] = manifest
    }

    fun resolveKeyAndSalt(entryId: String): Pair<ByteArray, ByteArray>? {
        val safeId = sanitizeId(entryId)
        keyCache[safeId]?.let { return it }
        val manifest = loadManifest(safeId) ?: return null
        val dek = runCatching { crypto.unwrapEntryKey(manifest.wrappedKey) }.getOrNull() ?: return null
        val salt = runCatching { crypto.decodeSalt(manifest.wrappedKey) }.getOrNull() ?: return null
        val pair = dek to salt
        keyCache[safeId] = pair
        return pair
    }

    // --- Encrypted chunk & blob I/O ---

    fun writeEncryptedBlock(
        entryId: String,
        blockIndex: Int,
        plaintext: ByteArray,
        length: Int = plaintext.size,
    ): File {
        val (dek, salt) = resolveKeyAndSalt(entryId)
            ?: error("Missing vault key for entry $entryId")
        val fileTag = blockFileName(blockIndex)
        val encrypted = ByteArray(length)
        crypto.cryptAtOffset(dek, salt, fileTag, 0L, plaintext, 0, length, encrypted, 0)
        val target = blockFile(entryId, blockIndex)
        val tmp = File(target.parentFile, "${target.name}.tmp")
        tmp.writeBytes(encrypted)
        if (!tmp.renameTo(target)) {
            target.writeBytes(encrypted)
            tmp.delete()
        }
        return target
    }

    fun writeEncryptedBlob(
        entryId: String,
        fileName: String,
        plaintext: ByteArray,
    ): File {
        val (dek, salt) = resolveKeyAndSalt(entryId)
            ?: error("Missing vault key for entry $entryId")
        val encrypted = crypto.cryptBytes(dek, salt, fileName, plaintext, 0L)
        val target = File(entryDir(entryId), fileName)
        val tmp = File(target.parentFile, "$fileName.tmp")
        tmp.writeBytes(encrypted)
        if (!tmp.renameTo(target)) {
            target.writeBytes(encrypted)
            tmp.delete()
        }
        return target
    }

    fun readEncryptedBlob(entryId: String, fileName: String): ByteArray? {
        val safeId = sanitizeId(entryId)
        val file = File(File(vaultDir(), safeId), fileName)
        if (!file.exists()) return null
        val (dek, salt) = resolveKeyAndSalt(safeId) ?: return null
        val cipherBytes = runCatching { file.readBytes() }.getOrNull() ?: return null
        return crypto.cryptBytes(dek, salt, fileName, cipherBytes, 0L)
    }

    /**
     * Reads and decrypts a byte range from a single encrypted vault file at arbitrary `fileOffset`.
     */
    fun readEncryptedFileRange(
        entryId: String,
        fileName: String,
        fileOffset: Long,
        output: ByteArray,
        outputOffset: Int,
        maxLength: Int,
    ): Int {
        if (maxLength <= 0) return 0
        val safeId = sanitizeId(entryId)
        val file = File(File(vaultDir(), safeId), fileName)
        if (!file.exists()) return -1
        val (dek, salt) = resolveKeyAndSalt(safeId) ?: return -1
        val fileLen = file.length()
        if (fileOffset >= fileLen) return -1
        val toRead = minOf(maxLength.toLong(), fileLen - fileOffset).toInt()
        val raw = ByteArray(toRead)
        RandomAccessFile(file, "r").use { raf ->
            raf.seek(fileOffset)
            var got = 0
            while (got < toRead) {
                val n = raf.read(raw, got, toRead - got)
                if (n <= 0) break
                got += n
            }
            if (got <= 0) return -1
            crypto.cryptAtOffset(dek, salt, fileName, fileOffset, raw, 0, got, output, outputOffset)
            return got
        }
    }

    /**
     * Reads and decrypts across 2 MiB progressive blocks at arbitrary stream byte offset `streamOffset`.
     */
    fun readProgressiveRange(
        entryId: String,
        streamOffset: Long,
        output: ByteArray,
        outputOffset: Int,
        maxLength: Int,
    ): Int {
        if (maxLength <= 0) return 0
        val safeId = sanitizeId(entryId)
        val manifest = loadManifest(safeId) ?: return -1
        if (manifest.totalBytes <= 0L || streamOffset >= manifest.totalBytes) return -1
        val blockSize = manifest.blockSizeBytes.coerceAtLeast(1L)
        val blockIdx = (streamOffset / blockSize).toInt()
        val inBlockOffset = streamOffset % blockSize
        val remainingStream = manifest.totalBytes - streamOffset
        val allowed = minOf(maxLength.toLong(), remainingStream, blockSize - inBlockOffset).toInt()
        return readEncryptedFileRange(
            entryId = safeId,
            fileName = blockFileName(blockIdx),
            fileOffset = inBlockOffset,
            output = output,
            outputOffset = outputOffset,
            maxLength = allowed,
        )
    }

    // --- Cover & Danmaku & Subtitle helpers ---

    fun saveCoverBytes(entryId: String, imageBytes: ByteArray): Boolean {
        if (imageBytes.isEmpty()) return false
        return runCatching {
            writeEncryptedBlob(entryId, COVER_FILE_NAME, imageBytes)
            true
        }.getOrDefault(false)
    }

    fun loadCoverBytes(entryId: String): ByteArray? =
        readEncryptedBlob(entryId, COVER_FILE_NAME)

    fun saveDanmaku(entryId: String, comments: List<DanmakuComment>): Int {
        val compact = comments.sortedBy { it.timeMs }.map {
            SerializedDanmakuItem(t = it.timeMs, s = it.text, c = it.color, m = it.mode)
        }
        val rawJson = json.encodeToString(compact).toByteArray(Charsets.UTF_8)
        val gzOut = ByteArrayOutputStream()
        GZIPOutputStream(gzOut).use { it.write(rawJson) }
        writeEncryptedBlob(entryId, DANMAKU_FILE_NAME, gzOut.toByteArray())
        return compact.size
    }

    fun loadDanmaku(entryId: String): List<DanmakuComment> {
        val gzBytes = readEncryptedBlob(entryId, DANMAKU_FILE_NAME) ?: return emptyList()
        return runCatching {
            val rawJson = GZIPInputStream(ByteArrayInputStream(gzBytes)).use {
                it.readBytes().toString(Charsets.UTF_8)
            }
            json.decodeFromString<List<SerializedDanmakuItem>>(rawJson).map {
                DanmakuComment(timeMs = it.t, text = it.s, color = it.c, mode = it.m)
            }
        }.getOrDefault(emptyList())
    }

    // --- Deletion & Space telemetry ---

    fun deleteEntry(entryId: String): List<OfflineCacheEntry> = synchronized(indexLock) {
        val safeId = sanitizeId(entryId)
        keyCache.remove(safeId)
        manifestCache.remove(safeId)
        val dir = File(vaultDir(), safeId)
        if (dir.exists()) {
            dir.deleteRecursively()
        }
        val remaining = loadEntries().filterNot { it.entryId == safeId }
        saveEntries(remaining)
        remaining
    }

    fun deleteEntries(entryIds: Set<String>): List<OfflineCacheEntry> = synchronized(indexLock) {
        val safeIds = entryIds.map { sanitizeId(it) }.toSet()
        for (id in safeIds) {
            keyCache.remove(id)
            manifestCache.remove(id)
            val dir = File(vaultDir(), id)
            if (dir.exists()) dir.deleteRecursively()
        }
        val remaining = loadEntries().filterNot { it.entryId in safeIds }
        saveEntries(remaining)
        remaining
    }

    fun deleteSeries(seriesKey: String): List<OfflineCacheEntry> = synchronized(indexLock) {
        val all = loadEntries()
        val targetIds = all.filter { it.seriesKey == seriesKey }.map { it.entryId }.toSet()
        deleteEntries(targetIds)
    }

    fun getVaultUsedBytes(): Long {
        val root = vaultDir()
        return computeDirSize(root)
    }

    fun getEntryUsedBytes(entryId: String): Long {
        val dir = File(vaultDir(), sanitizeId(entryId))
        return if (dir.exists()) computeDirSize(dir) else 0L
    }

    fun getDeviceAvailableBytes(): Long {
        return runCatching {
            val stat = StatFs(vaultDir().absolutePath)
            stat.availableBytes
        }.getOrDefault(Long.MAX_VALUE)
    }

    fun hasSufficientFreeSpace(requiredExtraBytes: Long = 0L): Boolean {
        val avail = getDeviceAvailableBytes()
        return avail - requiredExtraBytes.coerceAtLeast(0L) >= MIN_FREE_SPACE_HEADROOM_BYTES
    }

    fun countExistingCompleteBlocks(entryId: String, expectedTotalBlocks: Int, blockSize: Long, totalBytes: Long): Int {
        var count = 0
        for (i in 0 until expectedTotalBlocks) {
            val f = blockFile(entryId, i)
            val expectedLen = if (i == expectedTotalBlocks - 1 && totalBytes > 0L) {
                val rem = totalBytes - i.toLong() * blockSize
                if (rem > 0L) rem else blockSize
            } else {
                blockSize
            }
            if (f.exists() && f.length() == expectedLen) {
                count += 1
            } else {
                break
            }
        }
        return count
    }

    private fun computeDirSize(file: File): Long {
        if (!file.exists()) return 0L
        if (file.isFile) return file.length()
        return file.listFiles()?.sumOf { computeDirSize(it) } ?: 0L
    }

    companion object {
        const val SCHEME = "auvcache"
        const val BLOCK_SIZE_BYTES = 2L * 1024L * 1024L // 2 MiB encrypted blocks
        const val MIN_FREE_SPACE_HEADROOM_BYTES = 500L * 1024L * 1024L // 500 MB safety floor

        const val INDEX_FILE_NAME = "index.json"
        const val MANIFEST_FILE_NAME = "manifest.auvm"
        const val PLAYLIST_FILE_NAME = "playlist.auvp"
        const val DANMAKU_FILE_NAME = "danmaku.auvd"
        const val COVER_FILE_NAME = "cover.auvi"

        @Volatile
        private var sharedInstance: AuvOfflineVault? = null

        fun getOrCreate(context: Context): AuvOfflineVault {
            sharedInstance?.let { return it }
            return synchronized(this) {
                sharedInstance ?: run {
                    val appCtx = context.applicationContext
                    val root = File(appCtx.noBackupFilesDir, "auv_vault")
                    val fallbackKey = File(root, ".vault_master.key")
                    val crypto = AuvVaultCrypto(
                        AndroidKeyStoreMasterKeyProvider(fallbackKeyFile = fallbackKey),
                    )
                    AuvOfflineVault(root, crypto).also { sharedInstance = it }
                }
            }
        }

        fun sanitizeId(raw: String): String =
            raw.replace(Regex("[^a-zA-Z0-9_-]"), "").ifBlank { "default" }

        fun blockFileName(blockIndex: Int): String =
            String.format(java.util.Locale.US, "blk_%06d.auvc", blockIndex)

        fun buildStreamUri(entryId: String): String = "$SCHEME://${sanitizeId(entryId)}/stream"

        fun buildPlaylistUri(entryId: String): String = "$SCHEME://${sanitizeId(entryId)}/playlist.m3u8"

        fun buildSegmentUri(entryId: String, segIndex: Int): String =
            "$SCHEME://${sanitizeId(entryId)}/seg/$segIndex"

        fun buildKeyUri(entryId: String, keyIndex: Int): String =
            "$SCHEME://${sanitizeId(entryId)}/key/$keyIndex"

        fun buildMapUri(entryId: String, mapIndex: Int): String =
            "$SCHEME://${sanitizeId(entryId)}/map/$mapIndex"

        fun buildSubtitleUri(entryId: String, subIndex: Int, formatExt: String? = null): String {
            val ext = formatExt?.trim()?.lowercase()?.takeIf { it in listOf("srt", "ass", "ssa", "vtt", "ttml") } ?: "srt"
            return "$SCHEME://${sanitizeId(entryId)}/sub/$subIndex.$ext"
        }
    }
}
