package com.auv.core

import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class AnalyticsDeviceInfo(
    val osName: String = "Android",
    val osVersion: String = safeBuildRelease(),
    val deviceModel: String = safeDeviceModel(),
) {
    companion object {
        private fun safeBuildRelease(): String = runCatching { Build.VERSION.RELEASE.orEmpty() }.getOrDefault("")

        private fun safeDeviceModel(): String = runCatching {
            val mfg = Build.MANUFACTURER.orEmpty().trim()
            val model = Build.MODEL.orEmpty().trim()
            when {
                mfg.isEmpty() -> model
                model.startsWith(mfg, ignoreCase = true) -> model
                else -> "$mfg $model".trim()
            }
        }.getOrDefault("")
    }
}

/**
 * Lightweight, privacy-safe PostHog event queue for Android Mobile & TV.
 * - Sends asynchronously over OkHttp on a background IO coroutine; never blocks the main thread.
 * - Silently drops failures so analytics can never disrupt playback or navigation.
 * - Strips sensitive keys (url/cookie/password/secret/token/auth/credential) except allowlisted keys.
 */
class AuvAnalyticsClient(
    private val readStore: (String) -> String?,
    private val writeStore: (String, String) -> Unit,
    val appPlatform: String,
    val appVersion: String,
    val endpoint: String = AuvAnalytics.POSTHOG_CAPTURE_ENDPOINT,
    val projectKey: String = AuvAnalytics.POSTHOG_PROJECT_KEY,
    val enabled: Boolean = true,
    private val deviceInfo: AnalyticsDeviceInfo = AnalyticsDeviceInfo(),
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val sender: suspend (endpoint: String, payloadJson: String) -> Unit = { url, body ->
        AuvAnalytics.sendCaptureHttp(url, body)
    },
    scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.IO),
) {
    val distinctId: String = loadOrCreateDistinctId()
    private val queue = Channel<String>(capacity = MAX_QUEUE_SIZE, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    private val inFlight = AtomicInteger(0)

    init {
        if (enabled) {
            scope.launch {
                for (payload in queue) {
                    try {
                        runCatching { sender(endpoint, payload) }
                    } finally {
                        inFlight.decrementAndGet()
                    }
                }
            }
        }
    }

    private fun loadOrCreateDistinctId(): String {
        val existing = runCatching { readStore(AuvAnalytics.DISTINCT_ID_KEY) }.getOrNull()?.trim()
        if (!existing.isNullOrEmpty()) return existing
        val created = "${AuvAnalytics.DISTINCT_ID_PREFIX}${UUID.randomUUID().toString().replace("-", "")}"
        runCatching { writeStore(AuvAnalytics.DISTINCT_ID_KEY, created) }
        return created
    }

    fun buildPayloadJson(event: String, props: Map<String, Any?> = emptyMap()): String {
        val cleanEvent = event.trim()
        val sanitizedCustom = AuvAnalytics.sanitizeProps(props)
        val mergedProps = LinkedHashMap<String, JsonElement>(sanitizedCustom.size + 8)
        mergedProps["distinct_id"] = JsonPrimitive(distinctId)
        mergedProps["\$lib"] = JsonPrimitive(AuvAnalytics.LIB_NAME)
        mergedProps["app_platform"] = JsonPrimitive(appPlatform)
        mergedProps["app_version"] = JsonPrimitive(appVersion)
        mergedProps["os_name"] = JsonPrimitive(deviceInfo.osName)
        mergedProps["os_version"] = JsonPrimitive(deviceInfo.osVersion)
        mergedProps["device_model"] = JsonPrimitive(deviceInfo.deviceModel)
        for ((k, v) in sanitizedCustom) {
            mergedProps[k] = v
        }

        val root = JsonObject(
            mapOf(
                "api_key" to JsonPrimitive(projectKey),
                "event" to JsonPrimitive(cleanEvent),
                "distinct_id" to JsonPrimitive(distinctId),
                "timestamp" to JsonPrimitive(formatIsoUtc(nowMs())),
                "properties" to JsonObject(mergedProps),
            ),
        )
        return AuvAnalytics.json.encodeToString(root)
    }

    /** Non-blocking enqueue onto the background sender queue. */
    fun track(event: String, props: Map<String, Any?> = emptyMap()): Boolean {
        if (!enabled) return false
        val cleanEvent = event.trim()
        if (cleanEvent.isEmpty()) return false
        val payload = runCatching { buildPayloadJson(cleanEvent, props) }.getOrNull() ?: return false
        inFlight.incrementAndGet()
        val res = queue.trySend(payload)
        if (!res.isSuccess) {
            inFlight.decrementAndGet()
            return false
        }
        return true
    }

    /** Waits briefly for queued events to drain (intended for unit tests). */
    suspend fun awaitIdle(timeoutMs: Long = 2_000L): Boolean = withTimeoutOrNull(timeoutMs) {
        while (inFlight.get() > 0) {
            kotlinx.coroutines.delay(5L)
        }
        true
    } ?: false

    private fun formatIsoUtc(epochMs: Long): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date(epochMs))
    }

    companion object {
        private const val MAX_QUEUE_SIZE = 128
    }
}

object AuvAnalytics {
    const val POSTHOG_PROJECT_KEY = "phc_wqX7DfujvXLwJQ8swiKVjXUd4vuytluys0bMKeHhUQN"
    const val POSTHOG_CAPTURE_ENDPOINT = "https://auvtv.bbroot.com/api/e/capture/"
    const val LIB_NAME = "auv-android"
    const val PLATFORM_MOBILE = "android_mobile"
    const val PLATFORM_TV = "android_tv"
    const val DISTINCT_ID_KEY = "auv_analytics_distinct_id_v1"
    const val DISTINCT_ID_PREFIX = "and-"

    private val SENSITIVE_PROP_KEY_RE = Regex("url|cookie|password|secret|token|auth|credential", RegexOption.IGNORE_CASE)
    private val SAFE_PROP_KEYS = setOf("target_host", "placement")

    private val HTTP_STATUS_RE = Regex("""(?:http|status|response\s*code:?)\s*[45]\d\d""", RegexOption.IGNORE_CASE)
    private val AUTH_CN_RE = Regex("""登录|鉴权|授权""")
    private val TIMEOUT_CN_RE = Regex("""超时""")
    private val MAGNET_CN_RE = Regex("""磁力""")
    private val NETWORK_CN_RE = Regex("""连接失败|信号中断|暂不可用|网络""")
    private val PARSE_CN_RE = Regex("""解析失败|格式|无效""")
    private val MEDIA_CN_RE = Regex("""解码|播放""")

    private val NETDISK_URL_MARKERS = listOf(
        "pan.quark.cn",
        "drive.uc.cn",
        "fast.uc.cn",
        "pan.baidu.com",
        "yun.baidu.com",
        "alipan.com",
        "aliyundrive.com",
        "123pan.com",
        "123pan.cn",
        "123684.com",
        "123865.com",
        "123912.com",
    )

    internal val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    private val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .dns(Ipv4FirstDns)
            .connectTimeout(6, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .writeTimeout(8, TimeUnit.SECONDS)
            .build()
    }

    @Volatile
    private var client: AuvAnalyticsClient? = null
    private val appOpenedTracked = AtomicBoolean(false)

    fun init(
        store: AndroidSecretStore,
        appPlatform: String,
        appVersion: String,
        enabled: Boolean = true,
    ) {
        if (client != null) return
        synchronized(this) {
            if (client != null) return
            client = AuvAnalyticsClient(
                readStore = store::getString,
                writeStore = store::setString,
                appPlatform = appPlatform,
                appVersion = appVersion,
                enabled = enabled,
            )
        }
    }

    fun track(event: String, props: Map<String, Any?> = emptyMap()) {
        client?.track(event, props)
    }

    fun trackAppOpenedOnce(hasSubscription: Boolean) {
        if (appOpenedTracked.compareAndSet(false, true)) {
            track("app_opened", mapOf("has_subscription" to hasSubscription))
        }
    }

    fun sanitizeProps(props: Map<String, Any?>?): Map<String, JsonElement> {
        if (props.isNullOrEmpty()) return emptyMap()
        val out = LinkedHashMap<String, JsonElement>(props.size)
        for ((key, value) in props) {
            if (value == null) continue
            if (key !in SAFE_PROP_KEYS && SENSITIVE_PROP_KEY_RE.containsMatchIn(key)) {
                continue
            }
            val elem = toSanitizedJsonElement(value, depth = 0) ?: continue
            out[key] = elem
        }
        return out
    }

    private fun toSanitizedJsonElement(value: Any?, depth: Int): JsonElement? {
        if (value == null || depth > 4) return null
        return when (value) {
            is JsonElement -> value
            is Boolean -> JsonPrimitive(value)
            is Number -> JsonPrimitive(value)
            is String -> JsonPrimitive(value)
            is Map<*, *> -> {
                val obj = LinkedHashMap<String, JsonElement>()
                for ((k, v) in value) {
                    val key = k as? String ?: continue
                    if (v == null) continue
                    if (key !in SAFE_PROP_KEYS && SENSITIVE_PROP_KEY_RE.containsMatchIn(key)) continue
                    val child = toSanitizedJsonElement(v, depth + 1) ?: continue
                    obj[key] = child
                }
                JsonObject(obj)
            }
            is Iterable<*> -> {
                val items = ArrayList<JsonElement>()
                for (item in value) {
                    val child = toSanitizedJsonElement(item, depth + 1) ?: continue
                    items.add(child)
                }
                JsonArray(items)
            }
            is Array<*> -> {
                val items = ArrayList<JsonElement>(value.size)
                for (item in value) {
                    val child = toSanitizedJsonElement(item, depth + 1) ?: continue
                    items.add(child)
                }
                JsonArray(items)
            }
            else -> JsonPrimitive(value.toString())
        }
    }

    /** Matches `classifyAnalyticsErrorKind` in `src/analytics/posthog.ts`. */
    fun classifyErrorKind(rawMessage: String?): String {
        val lower = rawMessage?.trim()?.lowercase().orEmpty()
        if (lower.isEmpty()) return "unknown"
        if (
            lower.contains("cloud_auth") ||
            lower.contains("auth_required") ||
            lower.contains("authrequired") ||
            lower.contains("cookie") ||
            AUTH_CN_RE.containsMatchIn(lower)
        ) {
            return "auth_required"
        }
        if (lower.contains("timeout") || lower.contains("abort") || TIMEOUT_CN_RE.containsMatchIn(lower)) {
            return "timeout"
        }
        if (lower.contains("magnet") || MAGNET_CN_RE.containsMatchIn(lower)) {
            return "unsupported_magnet"
        }
        if (HTTP_STATUS_RE.containsMatchIn(lower)) {
            return "http_error"
        }
        if (
            lower.contains("network") ||
            lower.contains("fetch") ||
            lower.contains("cors") ||
            lower.contains("unknownhost") ||
            lower.contains("connect") ||
            lower.contains("socket") ||
            NETWORK_CN_RE.containsMatchIn(lower)
        ) {
            return "network_error"
        }
        if (
            lower.contains("json") ||
            lower.contains("parse") ||
            lower.contains("syntax") ||
            PARSE_CN_RE.containsMatchIn(lower)
        ) {
            return "parse_error"
        }
        if (
            lower.contains("decode") ||
            lower.contains("codec") ||
            lower.contains("mediacodec") ||
            MEDIA_CN_RE.containsMatchIn(lower)
        ) {
            return "media_error"
        }
        return "unknown"
    }

    fun classifyVodSourceKind(
        episodeUrl: String?,
        lineCloudProvider: String? = null,
        episodeNetdiskType: String? = null,
    ): String {
        if (!lineCloudProvider.isNullOrBlank() || !episodeNetdiskType.isNullOrBlank()) {
            return "netdisk"
        }
        val clean = episodeUrl?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return "spider"
        if (
            clean.startsWith("nd:") ||
            clean.startsWith("push://") ||
            NETDISK_URL_MARKERS.any { clean.contains(it) }
        ) {
            return "netdisk"
        }
        if (clean.startsWith("http://") || clean.startsWith("https://")) {
            return "direct"
        }
        return "spider"
    }

    fun classifyLiveStreamKind(streamUrl: String?): String {
        val clean = streamUrl?.trim()?.lowercase().orEmpty()
        if (clean.isEmpty()) return "unknown"
        return when {
            clean.contains(".m3u8") || clean.contains("/hls") -> "hls"
            clean.contains(".flv") -> "flv"
            clean.startsWith("rtmp://") -> "rtmp"
            clean.startsWith("rtsp://") -> "rtsp"
            clean.contains(".mp4") -> "mp4"
            clean.contains(".ts") -> "mpegts"
            clean.startsWith("http://") || clean.startsWith("https://") -> "http"
            else -> "unknown"
        }
    }

    internal fun sendCaptureHttp(endpoint: String, payloadJson: String) {
        val req = Request.Builder()
            .url(endpoint)
            .header("Content-Type", "application/json")
            .post(payloadJson.toRequestBody(jsonMediaType))
            .build()
        httpClient.newCall(req).execute().use { _ -> }
    }

    internal fun resetForTest() {
        client = null
        appOpenedTracked.set(false)
    }
}
