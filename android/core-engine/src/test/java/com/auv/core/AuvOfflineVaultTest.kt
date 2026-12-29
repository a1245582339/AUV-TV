package com.auv.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AuvOfflineVaultTest {
    @get:Rule
    val tmpDir = TemporaryFolder()

    private fun createVault(): AuvOfflineVault {
        val crypto = AuvVaultCrypto(InMemoryVaultMasterKeyProvider())
        return AuvOfflineVault(tmpDir.newFolder("auv_vault"), crypto)
    }

    @Test
    fun encryptedProgressiveBlocksSupportArbitraryCrossBoundarySeekAndHideMediaHeaders() {
        val vault = createVault()
        val entryId = "ep_test_001"
        val blockSize = 64 * 1024L // 64 KiB test block size
        val totalSize = 150_000 // spans 3 blocks: 65536 + 65536 + 18928

        val plaintext = ByteArray(totalSize) { i -> ((i * 37 + 13) and 0xFF).toByte() }
        // Put MP4 `ftyp` magic at bytes 4..8 and MKV EBML at bytes 0..4 to verify zero plaintext leakage
        plaintext[0] = 0x1A
        plaintext[1] = 0x45
        plaintext[2] = 0xDF.toByte()
        plaintext[3] = 0xA3.toByte()
        plaintext[4] = 'f'.code.toByte()
        plaintext[5] = 't'.code.toByte()
        plaintext[6] = 'y'.code.toByte()
        plaintext[7] = 'p'.code.toByte()

        val manifest = vault.initOrLoadManifest(entryId, OfflineStreamKind.PROGRESSIVE, "video/x-matroska")
            .copy(
                totalBytes = totalSize.toLong(),
                blockSizeBytes = blockSize,
                totalBlocks = 3,
                completedBlocks = 3,
            )
        vault.saveManifest(manifest)

        var off = 0
        var blk = 0
        while (off < totalSize) {
            val len = minOf(blockSize.toInt(), totalSize - off)
            val slice = plaintext.copyOfRange(off, off + len)
            vault.writeEncryptedBlock(entryId, blk, slice, len)
            off += len
            blk += 1
        }

        // Verify .nomedia exists & NO plaintext MP4/MKV header or .mp4/.mkv filename exists on disk
        assertTrue(java.io.File(vault.vaultDir(), ".nomedia").exists())
        assertTrue(java.io.File(vault.entryDir(entryId), ".nomedia").exists())
        val files = vault.entryDir(entryId).listFiles().orEmpty()
        assertTrue(files.none { it.name.endsWith(".mp4") || it.name.endsWith(".mkv") || it.name.endsWith(".ts") })

        val rawBlk0 = vault.blockFile(entryId, 0).readBytes()
        assertFalse("Ciphertext must not start with MKV EBML magic", rawBlk0.copyOfRange(0, 4).contentEquals(plaintext.copyOfRange(0, 4)))
        assertFalse("Ciphertext must not contain plaintext ftyp at 4..8", rawBlk0.copyOfRange(4, 8).contentEquals(plaintext.copyOfRange(4, 8)))

        // Verify arbitrary non-16-byte-aligned seeks across all 3 blocks match plaintext byte-for-byte
        val probeOffsets = listOf(0, 1, 7, 15, 16, 17, 65_500, 65_535, 65_536, 131_000, 149_900)
        for (pos in probeOffsets) {
            val wantLen = minOf(513, totalSize - pos)
            val actual = ByteArray(wantLen)
            var got = 0
            while (got < wantLen) {
                val n = vault.readProgressiveRange(entryId, (pos + got).toLong(), actual, got, wantLen - got)
                assertTrue("Expected positive read at offset ${pos + got}", n > 0)
                got += n
            }
            assertArrayEquals(
                "Mismatch at offset $pos len $wantLen",
                plaintext.copyOfRange(pos, pos + wantLen),
                actual,
            )
        }

        // Verify deleting the entry completely removes all encrypted blocks and index reference
        vault.upsertEntry(
            OfflineCacheEntry(
                entryId = entryId,
                seriesKey = "yunchuling",
                vodId = "1001",
                siteKey = "quark",
                vodName = "云初令",
                episodeName = "第01集",
                episodeUrl = "nd:quark:raw:abc",
                status = OfflineCacheStatus.COMPLETED,
                downloadedBytes = totalSize.toLong(),
                totalBytes = totalSize.toLong(),
            ),
        )
        assertTrue(vault.getEntryUsedBytes(entryId) >= totalSize.toLong())
        vault.deleteEntry(entryId)
        assertEquals(0L, vault.getEntryUsedBytes(entryId))
        assertTrue(vault.loadEntries().isEmpty())
    }

    @Test
    fun encryptedDanmakuAndCoverRoundtripOffline() {
        val vault = createVault()
        val entryId = "ep_dm_002"
        vault.initOrLoadManifest(entryId, OfflineStreamKind.HLS, "application/vnd.apple.mpegurl")

        val bullets = listOf(
            DanmakuComment(timeMs = 12_500L, text = "前方高能！", color = 0xFF22D3EE.toInt(), mode = DanmakuComment.MODE_SCROLL),
            DanmakuComment(timeMs = 3_200L, text = "一刷打卡", color = 0xFFFFFFFF.toInt(), mode = DanmakuComment.MODE_TOP),
            DanmakuComment(timeMs = 95_000L, text = "4K画质真清晰", color = 0xFFFF925E.toInt(), mode = DanmakuComment.MODE_BOTTOM),
        )
        val savedCount = vault.saveDanmaku(entryId, bullets)
        assertEquals(3, savedCount)

        // Raw file on disk must be encrypted (not plain JSON text)
        val rawDisk = vault.danmakuFile(entryId).readText(Charsets.ISO_8859_1)
        assertFalse(rawDisk.contains("前方高能"))

        val loaded = vault.loadDanmaku(entryId)
        assertEquals(3, loaded.size)
        assertEquals(3_200L, loaded[0].timeMs)
        assertEquals("一刷打卡", loaded[0].text)
        assertEquals(12_500L, loaded[1].timeMs)
        assertEquals("前方高能！", loaded[1].text)
        assertEquals(95_000L, loaded[2].timeMs)

        val coverBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte(), 1, 2, 3, 4)
        assertTrue(vault.saveCoverBytes(entryId, coverBytes))
        assertNotEquals(coverBytes.toList(), vault.coverFile(entryId).readBytes().toList())
        assertArrayEquals(coverBytes, vault.loadCoverBytes(entryId))
    }

    @Test
    fun hlsPlaylistRewriteMapsSegmentsKeysAndInitMapsToPrivateVaultScheme() {
        val rawM3u8 = """
            #EXTM3U
            #EXT-X-VERSION:7
            #EXT-X-TARGETDURATION:6
            #EXT-X-KEY:METHOD=AES-128,URI="enc/key.bin",IV=0x00000000000000000000000000000001
            #EXT-X-MAP:URI="init.mp4"
            #EXTINF:6.0,
            seg_000.ts
            #EXTINF:6.0,
            https://cdn.example.com/hls/seg_001.ts
            #EXT-X-ENDLIST
        """.trimIndent()

        val plan = OfflineCacheController.parseAndRewriteHlsPlaylist(
            entryId = "hls_99",
            baseUrl = "https://cdn.example.com/video/index.m3u8",
            rawPlaylist = rawM3u8,
        )

        assertEquals(listOf("https://cdn.example.com/video/enc/key.bin"), plan.keyUrls)
        assertEquals(listOf("https://cdn.example.com/video/init.mp4"), plan.mapUrls)
        assertEquals(
            listOf(
                "https://cdn.example.com/video/seg_000.ts",
                "https://cdn.example.com/hls/seg_001.ts",
            ),
            plan.segmentUrls,
        )
        assertTrue(plan.rewrittenPlaylist.contains("""URI="auvcache://hls_99/key/0""""))
        assertTrue(plan.rewrittenPlaylist.contains("""URI="auvcache://hls_99/map/0""""))
        assertTrue(plan.rewrittenPlaylist.contains("auvcache://hls_99/seg/0"))
        assertTrue(plan.rewrittenPlaylist.contains("auvcache://hls_99/seg/1"))
        assertFalse(plan.rewrittenPlaylist.contains("https://"))
    }

    @Test
    fun `spider toast runnable filter blocks noisy toasts and background UI runnables while keeping latches`() {
        val errorToastRunnable = object : Runnable {
            @Suppress("unused")
            val msg: String = "请求异常"
            override fun run() {}
        }
        assertTrue(AndroidDexSpiderHost.shouldSuppressSpiderRunnable(errorToastRunnable, appInBackground = false))
        assertTrue(AndroidDexSpiderHost.shouldSuppressSpiderRunnable(errorToastRunnable, appInBackground = true))

        val arbitraryStringToastRunnable = object : Runnable {
            @Suppress("unused")
            val text: CharSequence = "任意三方提示"
            override fun run() {}
        }
        assertTrue(AndroidDexSpiderHost.shouldSuppressSpiderRunnable(arbitraryStringToastRunnable, appInBackground = false))

        val latchRunnable = object : Runnable {
            @Suppress("unused")
            val latch = java.util.concurrent.CountDownLatch(1)
            override fun run() {}
        }
        assertFalse(AndroidDexSpiderHost.shouldSuppressSpiderRunnable(latchRunnable, appInBackground = false))
        assertFalse(AndroidDexSpiderHost.shouldSuppressSpiderRunnable(latchRunnable, appInBackground = true))
    }
}
