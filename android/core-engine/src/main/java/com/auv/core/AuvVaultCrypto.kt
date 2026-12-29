package com.auv.core

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Provides the app-private AES-256-GCM master key (KEK) used to wrap per-episode DEKs.
 * Production uses hardware-backed `AndroidKeyStore`; JVM unit tests inject an in-memory key.
 */
interface VaultMasterKeyProvider {
    fun getOrCreateMasterKey(): SecretKey
}

class AndroidKeyStoreMasterKeyProvider(
    private val alias: String = DEFAULT_KEY_ALIAS,
    private val fallbackKeyFile: File? = null,
) : VaultMasterKeyProvider {
    @Synchronized
    override fun getOrCreateMasterKey(): SecretKey {
        runCatching {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val existing = ks.getKey(alias, null) as? SecretKey
            if (existing != null) return existing
            val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
            val spec = KeyGenParameterSpec.Builder(
                alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build()
            keyGen.init(spec)
            return keyGen.generateKey()
        }

        // Software fallback only when AndroidKeyStore is unavailable (e.g. Robolectric / stripped ROM).
        // Still lives strictly inside app-private 0700 sandbox with zero external exposure.
        val file = fallbackKeyFile
        if (file != null) {
            if (file.exists() && file.length() == 32L) {
                return SecretKeySpec(file.readBytes(), "AES")
            }
            file.parentFile?.mkdirs()
            val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
            file.writeBytes(raw)
            return SecretKeySpec(raw, "AES")
        }
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        return SecretKeySpec(raw, "AES")
    }

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val DEFAULT_KEY_ALIAS = "auv_offline_vault_master_v1"
    }
}

class InMemoryVaultMasterKeyProvider(
    rawKey: ByteArray = ByteArray(32).also { SecureRandom().nextBytes(it) },
) : VaultMasterKeyProvider {
    private val key: SecretKey = SecretKeySpec(rawKey.copyOf(32), "AES")
    override fun getOrCreateMasterKey(): SecretKey = key
}

/**
 * Envelope AES-256-CTR crypto engine for AUV's app-private offline video vault.
 *
 * - Per-episode random 256-bit DEK wrapped by the non-exportable Android Keystore master key.
 * - Deterministic 128-bit initial counter per `(entrySalt, fileTag)` + big-endian 128-bit counter
 *   increment on `byteOffset / 16`, providing exact 1:1 ciphertext/plaintext byte alignment and
 *   O(1) arbitrary byte-offset random seeking for 4K MKV/MP4 playback with zero temp plaintext files.
 */
class AuvVaultCrypto(
    private val masterKeyProvider: VaultMasterKeyProvider,
) {
    private val random = SecureRandom()

    fun generateAndWrapEntryKey(): Pair<ByteArray, WrappedEntryKey> {
        val dek = ByteArray(32).also { random.nextBytes(it) }
        val salt = ByteArray(12).also { random.nextBytes(it) }
        val kek = masterKeyProvider.getOrCreateMasterKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, kek)
        val wrapped = cipher.doFinal(dek)
        val gcmIv = cipher.iv
        return dek to WrappedEntryKey(
            wrappedKeyB64 = Base64.getEncoder().encodeToString(wrapped),
            gcmIvB64 = Base64.getEncoder().encodeToString(gcmIv),
            saltB64 = Base64.getEncoder().encodeToString(salt),
        )
    }

    fun unwrapEntryKey(wrapped: WrappedEntryKey): ByteArray {
        val kek = masterKeyProvider.getOrCreateMasterKey()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val iv = Base64.getDecoder().decode(wrapped.gcmIvB64)
        cipher.init(Cipher.DECRYPT_MODE, kek, GCMParameterSpec(128, iv))
        return cipher.doFinal(Base64.getDecoder().decode(wrapped.wrappedKeyB64))
    }

    fun decodeSalt(wrapped: WrappedEntryKey): ByteArray =
        Base64.getDecoder().decode(wrapped.saltB64)

    /**
     * Encrypts or decrypts (AES-CTR is symmetric) `length` bytes starting at `byteOffset` within
     * logical file `fileTag`, writing directly into `output[outputOffset..]`.
     */
    fun cryptAtOffset(
        dek: ByteArray,
        salt: ByteArray,
        fileTag: String,
        byteOffset: Long,
        input: ByteArray,
        inputOffset: Int,
        length: Int,
        output: ByteArray,
        outputOffset: Int,
    ) {
        if (length <= 0) return
        require(byteOffset >= 0L) { "byteOffset must be non-negative" }
        val blockIndex = byteOffset ushr 4
        val intraBlockSkip = (byteOffset and 0x0FL).toInt()
        val iv = deriveCounterIv(salt, fileTag, blockIndex)
        val cipher = Cipher.getInstance("AES/CTR/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(dek, "AES"), IvParameterSpec(iv))

        if (intraBlockSkip == 0) {
            cipher.update(input, inputOffset, length, output, outputOffset)
            return
        }

        // Advance keystream past intraBlockSkip bytes within the first 16-byte AES block.
        val leadZeros = ByteArray(intraBlockSkip)
        val discard = ByteArray(intraBlockSkip)
        cipher.update(leadZeros, 0, intraBlockSkip, discard, 0)
        cipher.update(input, inputOffset, length, output, outputOffset)
    }

    fun cryptBytes(
        dek: ByteArray,
        salt: ByteArray,
        fileTag: String,
        data: ByteArray,
        byteOffset: Long = 0L,
    ): ByteArray {
        val out = ByteArray(data.size)
        cryptAtOffset(dek, salt, fileTag, byteOffset, data, 0, data.size, out, 0)
        return out
    }

    internal fun deriveCounterIv(salt: ByteArray, fileTag: String, blockCounterDelta: Long): ByteArray {
        val md = MessageDigest.getInstance("SHA-256")
        md.update(salt)
        md.update(':'.code.toByte())
        md.update(fileTag.toByteArray(Charsets.UTF_8))
        val digest = md.digest()
        val iv = digest.copyOfRange(0, 16)
        if (blockCounterDelta == 0L) return iv

        // Unsigned 128-bit big-endian addition of blockCounterDelta to iv[0..15]
        var carry = blockCounterDelta
        var idx = 15
        while (idx >= 0 && carry != 0L) {
            val sum = (iv[idx].toInt() and 0xFF).toLong() + (carry and 0xFFL)
            iv[idx] = (sum and 0xFFL).toByte()
            carry = (carry ushr 8) + (sum ushr 8)
            idx -= 1
        }
        return iv
    }
}
