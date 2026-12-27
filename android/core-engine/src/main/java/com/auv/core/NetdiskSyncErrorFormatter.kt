package com.auv.core

import uniffi.auv_core_ffi.NativeCoreException

enum class NetdiskSyncErrorKind {
    QUOTA_EXCEEDED,
    AUTH_EXPIRED,
    CORRUPTED,
    UNAVAILABLE,
}

data class SyncFailureNotice(
    val kind: NetdiskSyncErrorKind,
    val provider: String,
    val message: String,
    val rawMessage: String,
)

/**
 * Classifies personal netdisk sync read/write errors (storage quota full, expired login,
 * corrupted cloud JSON, network/timeout) into concise, actionable user-facing Chinese messages
 * for Toast / Banner alerts on Android Mobile and Android TV.
 */
object NetdiskSyncErrorFormatter {
    private val QUOTA_REGEX = Regex(
        """\[QUOTA_EXCEEDED|空间不足|容量不足|空间已满|容量已满|剩余空间|超出容量|超出空间|存储空间|quota\s*exhausted|capacity\s*not\s*enough|space\s*not\s*enough|not\s*enough\s*space|insufficient\s*storage|no\s*space\s*left|exceed.*quota|disk\s*full|errno=-10\b|\b32003\b|\b41008\b|\b41016\b|\b31112\b|\b5113\b|\b507\b""",
        RegexOption.IGNORE_CASE,
    )
    private val AUTH_REGEX = Regex(
        """\[AUTH_REQUIRED|登录已过期|登录已失效|请先登录|请重新登录|请重新扫码登录|\b401\b|AccessTokenInvalid|AccessTokenExpired""",
        RegexOption.IGNORE_CASE,
    )
    private val CORRUPTED_REGEX = Regex(
        """\[SYNC_CORRUPTED|解析失败|格式损坏|JSON|Unexpected token|SerializationException""",
        RegexOption.IGNORE_CASE,
    )
    private val NETWORK_REGEX = Regex(
        """超时|timeout|timed out|failed to connect|unable to resolve|network|connection reset|EOFException|SocketException""",
        RegexOption.IGNORE_CASE,
    )
    private val TAG_PREFIX_REGEX = Regex("""^\[[A-Z0-9_:-]+]\s*""", RegexOption.IGNORE_CASE)

    fun driveLabel(provider: String?): String = when (provider?.trim()?.lowercase()) {
        "quark" -> "夸克网盘"
        "uc" -> "UC 网盘"
        "ali" -> "阿里云盘"
        "baidu" -> "百度网盘"
        "pan123" -> "123 云盘"
        else -> "网盘"
    }

    fun extractRawMessage(t: Throwable): String = when (t) {
        is NativeCoreException.AuthRequired -> t.reason
        is NativeCoreException.ShareDead -> t.reason
        is NativeCoreException.Failure -> t.reason
        else -> t.message?.removePrefix("reason=").orEmpty()
    }

    fun isQuotaError(t: Throwable): Boolean = isQuotaMessage(extractRawMessage(t))

    fun isQuotaMessage(raw: String): Boolean = QUOTA_REGEX.containsMatchIn(raw)

    fun classify(t: Throwable, provider: String?): SyncFailureNotice {
        val raw = extractRawMessage(t)
        val normalizedProvider = provider?.trim()?.lowercase().orEmpty()
        val label = driveLabel(normalizedProvider)
        val clean = raw
            .replace(TAG_PREFIX_REGEX, "")
            .replace(Regex("""^网络请求失败:\s*"""), "")
            .replace(Regex("""^数据解析失败:\s*"""), "")
            .trim()

        if (isQuotaMessage(raw)) {
            return SyncFailureNotice(
                kind = NetdiskSyncErrorKind.QUOTA_EXCEEDED,
                provider = normalizedProvider,
                message = "${label}空间不足，观看历史同步已不可用，请清理网盘空间后重试",
                rawMessage = raw,
            )
        }

        if (t is NativeCoreException.AuthRequired || AUTH_REGEX.containsMatchIn(raw)) {
            return SyncFailureNotice(
                kind = NetdiskSyncErrorKind.AUTH_EXPIRED,
                provider = normalizedProvider,
                message = "${label}登录已失效，观看历史同步暂不可用，请在设置中重新登录",
                rawMessage = raw,
            )
        }

        if (CORRUPTED_REGEX.containsMatchIn(raw)) {
            return SyncFailureNotice(
                kind = NetdiskSyncErrorKind.CORRUPTED,
                provider = normalizedProvider,
                message = "${label}中的同步记录已损坏，历史同步暂不可用",
                rawMessage = raw,
            )
        }

        if (NETWORK_REGEX.containsMatchIn(raw)) {
            return SyncFailureNotice(
                kind = NetdiskSyncErrorKind.UNAVAILABLE,
                provider = normalizedProvider,
                message = "${label}连接异常，观看历史暂未同步到云端",
                rawMessage = raw,
            )
        }

        val brief = if (clean.length > 32) "${clean.take(32)}…" else clean
        val msg = if (brief.isNotEmpty()) {
            "${label}同步暂不可用（$brief），观看历史暂未同步"
        } else {
            "${label}同步暂不可用，观看历史暂未同步"
        }
        return SyncFailureNotice(
            kind = NetdiskSyncErrorKind.UNAVAILABLE,
            provider = normalizedProvider,
            message = msg,
            rawMessage = raw,
        )
    }
}
