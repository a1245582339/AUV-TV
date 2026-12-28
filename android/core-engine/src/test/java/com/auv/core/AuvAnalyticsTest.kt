package com.auv.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections

class AuvAnalyticsTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun persistsDistinctIdWithAndroidPrefixAcrossInstances() {
        val store = LinkedHashMap<String, String>()
        val first = AuvAnalyticsClient(
            readStore = { store[it] },
            writeStore = { k, v -> store[k] = v },
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = "1.5.10",
            enabled = false,
            deviceInfo = AnalyticsDeviceInfo("Android", "14", "Google Pixel 7"),
        )
        assertTrue(first.distinctId.startsWith("and-"))
        assertEquals(first.distinctId, store[AuvAnalytics.DISTINCT_ID_KEY])

        val second = AuvAnalyticsClient(
            readStore = { store[it] },
            writeStore = { k, v -> store[k] = v },
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = "1.5.10",
            enabled = false,
            deviceInfo = AnalyticsDeviceInfo("Android", "14", "Google Pixel 7"),
        )
        assertEquals(first.distinctId, second.distinctId)
    }

    @Test
    fun buildsPostHogPayloadWithCommonPropsAndSanitizesSensitiveKeys() {
        val store = LinkedHashMap<String, String>()
        val client = AuvAnalyticsClient(
            readStore = { store[it] },
            writeStore = { k, v -> store[k] = v },
            appPlatform = AuvAnalytics.PLATFORM_TV,
            appVersion = "1.5.11",
            enabled = false,
            deviceInfo = AnalyticsDeviceInfo("Android", "13", "Xiaomi MiBox"),
            nowMs = { 1_766_913_600_000L },
        )

        val payload = client.buildPayloadJson(
            event = "vod_source_configured",
            props = mapOf(
                "status" to "success",
                "site_count" to 24,
                "source_url" to "http://secret.example.com/tv.json",
                "quarkCookie" to "sid=abc",
                "pan123_password" to "hunter2",
                "auth_token" to "tok_123",
                "clientSecret" to "shh",
                "credential_blob" to "raw",
                "target_host" to "auvtv.bbroot.com",
                "placement" to "settings",
                "nested" to mapOf(
                    "safe" to "ok",
                    "playUrl" to "https://cdn.example/video.m3u8",
                    "accessToken" to "xyz",
                ),
            ),
        )

        val root = json.parseToJsonElement(payload).jsonObject
        assertEquals(AuvAnalytics.POSTHOG_PROJECT_KEY, root["api_key"]?.jsonPrimitive?.content)
        assertEquals("vod_source_configured", root["event"]?.jsonPrimitive?.content)
        assertEquals(client.distinctId, root["distinct_id"]?.jsonPrimitive?.content)
        assertNotNull(root["timestamp"]?.jsonPrimitive?.content)

        val props = root["properties"]!!.jsonObject
        assertEquals("auv-android", props["\$lib"]?.jsonPrimitive?.content)
        assertEquals("android_tv", props["app_platform"]?.jsonPrimitive?.content)
        assertEquals("1.5.11", props["app_version"]?.jsonPrimitive?.content)
        assertEquals("Android", props["os_name"]?.jsonPrimitive?.content)
        assertEquals("13", props["os_version"]?.jsonPrimitive?.content)
        assertEquals("Xiaomi MiBox", props["device_model"]?.jsonPrimitive?.content)
        assertEquals("success", props["status"]?.jsonPrimitive?.content)
        assertEquals("24", props["site_count"]?.jsonPrimitive?.content)
        assertEquals("auvtv.bbroot.com", props["target_host"]?.jsonPrimitive?.content)
        assertEquals("settings", props["placement"]?.jsonPrimitive?.content)

        // Sensitive fields stripped everywhere
        assertNull(props["source_url"])
        assertNull(props["quarkCookie"])
        assertNull(props["pan123_password"])
        assertNull(props["auth_token"])
        assertNull(props["clientSecret"])
        assertNull(props["credential_blob"])
        val nested = props["nested"]!!.jsonObject
        assertEquals("ok", nested["safe"]?.jsonPrimitive?.content)
        assertNull(nested["playUrl"])
        assertNull(nested["accessToken"])
    }

    @Test
    fun classifiesErrorKindsAndSourceKindsConsistentlyWithWeb() {
        assertEquals("auth_required", AuvAnalytics.classifyErrorKind("请先登录百度网盘"))
        assertEquals("auth_required", AuvAnalytics.classifyErrorKind("NativeCoreException.AuthRequired cookie expired"))
        assertEquals("timeout", AuvAnalytics.classifyErrorKind("SocketTimeoutException: 请求超时"))
        assertEquals("unsupported_magnet", AuvAnalytics.classifyErrorKind("暂不支持磁力链接播放"))
        assertEquals("http_error", AuvAnalytics.classifyErrorKind("源站返回 HTTP 403 拒绝访问"))
        assertEquals("http_error", AuvAnalytics.classifyErrorKind("Response code: 502"))
        assertEquals("network_error", AuvAnalytics.classifyErrorKind("网络连接失败，请检查信号"))
        assertEquals("parse_error", AuvAnalytics.classifyErrorKind("JSON 解析失败"))
        assertEquals("media_error", AuvAnalytics.classifyErrorKind("MediaCodec 解码异常"))
        assertEquals("unknown", AuvAnalytics.classifyErrorKind(""))
        assertEquals("unknown", AuvAnalytics.classifyErrorKind("something unexpected"))

        assertEquals("netdisk", AuvAnalytics.classifyVodSourceKind("nd:baidu:file:123"))
        assertEquals("netdisk", AuvAnalytics.classifyVodSourceKind("https://pan.quark.cn/s/abc123"))
        assertEquals("netdisk", AuvAnalytics.classifyVodSourceKind("id_1", lineCloudProvider = "quark"))
        assertEquals("direct", AuvAnalytics.classifyVodSourceKind("https://cdn.example.com/a.m3u8"))
        assertEquals("spider", AuvAnalytics.classifyVodSourceKind("spiderflag::bf::12345"))

        assertEquals("hls", AuvAnalytics.classifyLiveStreamKind("https://live.example.com/cctv1.m3u8"))
        assertEquals("flv", AuvAnalytics.classifyLiveStreamKind("http://live.example.com/stream.flv"))
        assertEquals("rtmp", AuvAnalytics.classifyLiveStreamKind("rtmp://live.example.com/app/stream"))
        assertEquals("http", AuvAnalytics.classifyLiveStreamKind("http://live.example.com/channel/1"))
        assertEquals("unknown", AuvAnalytics.classifyLiveStreamKind(""))
    }

    @Test
    fun asyncQueueDeliversMultipleEventsNonBlockingAndSwallowsSenderFailures() = runBlocking {
        val store = LinkedHashMap<String, String>()
        val captured = Collections.synchronizedList(ArrayList<Pair<String, String>>())

        val client = AuvAnalyticsClient(
            readStore = { store[it] },
            writeStore = { k, v -> store[k] = v },
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = "1.5.10",
            deviceInfo = AnalyticsDeviceInfo("Android", "14", "Pixel 7"),
            sender = { endpoint, body ->
                delay(15L)
                val eventName = json.parseToJsonElement(body).jsonObject["event"]?.jsonPrimitive?.content.orEmpty()
                if (eventName == "failing_event") {
                    throw RuntimeException("simulated network failure")
                }
                captured.add(endpoint to eventName)
            },
        )

        val startMs = System.currentTimeMillis()
        assertTrue(client.track("app_opened", mapOf("has_subscription" to true)))
        assertTrue(client.track("failing_event"))
        assertTrue(client.track("tab_switched", mapOf("tab" to "search")))
        assertTrue(client.track("search_submitted", mapOf("has_subscription" to true, "query_length" to 4, "trigger" to "hot")))
        val enqueueElapsedMs = System.currentTimeMillis() - startMs

        // Enqueue returns immediately without blocking on 15ms mock network latency
        assertTrue("Expected non-blocking enqueue, took ${enqueueElapsedMs}ms", enqueueElapsedMs < 100L)

        assertTrue(client.awaitIdle(2_000L))
        assertEquals(
            listOf(
                AuvAnalytics.POSTHOG_CAPTURE_ENDPOINT to "app_opened",
                AuvAnalytics.POSTHOG_CAPTURE_ENDPOINT to "tab_switched",
                AuvAnalytics.POSTHOG_CAPTURE_ENDPOINT to "search_submitted",
            ),
            captured.toList(),
        )

        // Disabled client does not send anything
        val disabled = AuvAnalyticsClient(
            readStore = { store[it] },
            writeStore = { k, v -> store[k] = v },
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = "1.5.10",
            enabled = false,
            sender = { _, _ -> throw AssertionError("disabled analytics must not send") },
        )
        assertFalse(disabled.track("app_opened"))
    }
}
