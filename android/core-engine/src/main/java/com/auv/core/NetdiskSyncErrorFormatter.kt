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
        """\[QUOTA_EXCEEDED|空间不足|容量不足|空间已满|容量已满|剩余空间|超出容量|超出空间|存储空间|quota\s*exhausted|capacity\s*not\s*enough|space\s*not\s*enough|not\s*enough\s*space|insufficient\s*storage|no\s*space\s*left|exceed.*quota|disk\s*full|errno=-10\b|\b32003\b|\b41016\b|\b31112\b|\b5113\b|\b507\b""",
        RegexOption.IGNORE_CASE,
    )
    private val SHARE_TOKEN_EXPIRED_REGEX = Regex(
        """stoken|fid_?token|share_?token|ShareLinkTokenInvalid|InvalidParameter\.ShareToken|分享.*令牌.*(?:过期|失效|无效)|令牌.*(?:过期|失效|无效)|分享链接已过期|\b41004\b|\b41005\b|\b41008\b|\b41010\b|\b41017\b|\b41028\b""",
        RegexOption.IGNORE_CASE,
    )
    private val SHARE_DEAD_REGEX = Regex(
        """分享(?:链接|地址)?(?:已)?(?:失效|取消|删除|不存在|违规)|\b41006\b|\b41007\b|\b41011\b""",
        RegexOption.IGNORE_CASE,
    )
    private val FILE_NOT_FOUND_REGEX = Regex(
        """file\s*not\s*found|文件不存在|文件已删除""",
        RegexOption.IGNORE_CASE,
    )
    private val PASSCODE_REGEX = Regex(
        """提取码|passcode|pwd\s*error""",
        RegexOption.IGNORE_CASE,
    )
    private val HTTP_FORBIDDEN_REGEX = Regex(
        """防盗链|鉴权.*校验失败|\bHTTP\s*40[13]\b|\b403\s*Forbidden\b|\bAccess\s*Denied\b|Response\s*code:\s*40[13]\b""",
        RegexOption.IGNORE_CASE,
    )
    private val HTTP_NOT_FOUND_REGEX = Regex(
        """\bHTTP\s*4(?:04|10)\b|\b404\s*Not\s*Found\b|Response\s*code:\s*4(?:04|10)\b""",
        RegexOption.IGNORE_CASE,
    )
    private val HTTP_RATE_LIMIT_REGEX = Regex(
        """\bHTTP\s*429\b|Too\s*Many\s*Requests|Response\s*code:\s*429\b""",
        RegexOption.IGNORE_CASE,
    )
    private val HTTP_SERVER_ERROR_REGEX = Regex(
        """\bHTTP\s*5\d\d\b|Bad\s*Gateway|Service\s*Unavailable|Gateway\s*Timeout|Response\s*code:\s*5\d\d\b""",
        RegexOption.IGNORE_CASE,
    )
    private val LOGIN_PROMPT_REGEX = Regex(
        """\[AUTH_REQUIRED|请先登录|请重新登录|请重新扫码登录|登录已过期|登录已失效""",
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

    fun isShareTokenExpiredError(raw: String?): Boolean {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty()) return false
        return SHARE_TOKEN_EXPIRED_REGEX.containsMatchIn(text)
    }

    fun isShareDeadOrExpiredError(t: Throwable): Boolean {
        if (t is NativeCoreException.AuthRequired) return false
        if (t is NativeCoreException.ShareDead) return true
        val raw = extractRawMessage(t)
        if (raw.isBlank() || isQuotaMessage(raw)) return false
        return isShareTokenExpiredError(raw) ||
            SHARE_DEAD_REGEX.containsMatchIn(raw) ||
            FILE_NOT_FOUND_REGEX.containsMatchIn(raw) ||
            raw.contains("41038") ||
            raw.contains("文件没有被分享")
    }

    /**
     * Translates raw upstream netdisk/spider error strings (e.g. `"转存失败：分享的stoken过期"`,
     * `"share_fid_token invalid"`, `"file not found [...]"`) into plain, understandable Chinese.
     */
    fun humanizePlaybackError(raw: String?, fallback: String = "解析播放流失败"): String {
        val clean = raw?.removePrefix("reason=")?.trim().orEmpty()
        if (clean.isEmpty()) return fallback
        if (SHARE_DEAD_REGEX.containsMatchIn(clean) && !isShareTokenExpiredError(clean)) {
            return "该分享链接已失效，请切换其他线路"
        }
        if (isShareTokenExpiredError(clean)) {
            return "该资源分享链接已过期，请返回重新进入或切换其他线路"
        }
        if (PASSCODE_REGEX.containsMatchIn(clean)) {
            return "该网盘分享需要提取码或提取码已变更，请切换其他线路"
        }
        if (FILE_NOT_FOUND_REGEX.containsMatchIn(clean)) {
            return "网盘中未找到该视频文件，可能已被分享者删除，请切换其他线路"
        }
        if (!LOGIN_PROMPT_REGEX.containsMatchIn(clean)) {
            if (HTTP_FORBIDDEN_REGEX.containsMatchIn(clean)) {
                return "当前线路暂时无法播放或链接已过期，请切换其他线路"
            }
            if (HTTP_NOT_FOUND_REGEX.containsMatchIn(clean)) {
                return "当前线路资源已失效或已下架，请切换其他线路"
            }
            if (HTTP_RATE_LIMIT_REGEX.containsMatchIn(clean)) {
                return "当前线路观看人数较多，请稍后重试或切换其他线路"
            }
            if (HTTP_SERVER_ERROR_REGEX.containsMatchIn(clean)) {
                return "当前线路片源服务器开小差了，请稍后重试或切换其他线路"
            }
        }
        return clean
    }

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
