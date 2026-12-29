package com.auv.core

import android.content.Context
import android.net.http.SslError
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.webkit.CookieManager
import android.webkit.SslErrorHandler
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import com.github.catvod.crawler.Spider
import dalvik.system.DexClassLoader
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import uniffi.auv_core_ffi.NativeCoreException
import uniffi.auv_core_ffi.NativeSpiderCallback
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.lang.reflect.Modifier
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android TVBox `.jar` spider runner using Android's built-in ART `DexClassLoader`.
 * Also hosts the TVBox-compatible local spider proxy server (`http://127.0.0.1:9978/proxy?do=...`)
 * and headless WebView video sniffer for `parse=1` web-player lines.
 */
class AndroidDexSpiderHost(context: Context) : NativeSpiderCallback {
    private val appContext: Context = context.applicationContext ?: context
    private val http = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val loaderCache = ConcurrentHashMap<String, DexClassLoader>()
    private val activeLoaders = CopyOnWriteArrayList<DexClassLoader>()
    private val jarLocks = ConcurrentHashMap<String, Any>()
    private val spiderCache = ConcurrentHashMap<String, Spider>()
    private val spiderByAlias = ConcurrentHashMap<String, Spider>()
    private val spiderLocks = ConcurrentHashMap<String, Any>()
    private val executor = Executors.newCachedThreadPool()
    private val proxyExecutor = Executors.newCachedThreadPool()

    private val proxyLock = Any()
    @Volatile
    private var localProxyPort: Int = -1
    @Volatile
    private var proxyServerSocket: ServerSocket? = null
    @Volatile
    private var appInBackground: Boolean = false

    fun setAppInBackground(inBackground: Boolean) {
        appInBackground = inBackground
    }

    override fun isAvailable(): Boolean = true

    fun getLocalProxyPort(): Int {
        ensureLocalProxyStarted()
        return localProxyPort
    }

    /**
     * Starts the local HTTP server (`127.0.0.1:9978`, falling back to 9979..9999) expected by
     * TVBox JAR spiders (`http://127.0.0.1:9978/proxy?do=ck` -> `"ok"`, and `/proxy?do=...`
     * dispatched to `com.github.catvod.spider.Proxy.proxy(Map)` / `Spider.proxyLocal(Map)`).
     */
    fun ensureLocalProxyStarted(): Int {
        val current = localProxyPort
        if (current > 0 && proxyServerSocket?.isClosed == false) return current
        synchronized(proxyLock) {
            if (localProxyPort > 0 && proxyServerSocket?.isClosed == false) return localProxyPort
            val loopback = InetAddress.getByName("127.0.0.1")
            var bound: ServerSocket? = null
            var chosenPort = -1
            for (port in PROXY_PORT_START..PROXY_PORT_END) {
                try {
                    val ss = ServerSocket(port, 64, loopback)
                    ss.reuseAddress = true
                    bound = ss
                    chosenPort = port
                    break
                } catch (_: Throwable) {
                    // Port occupied, try next port in TVBox probe range 9978..9999
                }
            }
            if (bound == null || chosenPort <= 0) {
                Log.w(TAG, "Failed to bind local spider proxy port in $PROXY_PORT_START..$PROXY_PORT_END")
                return -1
            }
            proxyServerSocket = bound
            localProxyPort = chosenPort
            Log.i(TAG, "Local spider proxy listening on http://127.0.0.1:$chosenPort/proxy")

            val acceptThread = Thread({
                while (!bound.isClosed) {
                    try {
                        val client = bound.accept()
                        proxyExecutor.execute {
                            try {
                                handleProxyClient(client)
                            } catch (e: Throwable) {
                                val msg = e.message.orEmpty()
                                if (!msg.contains("Broken pipe", ignoreCase = true) &&
                                    !msg.contains("Connection reset", ignoreCase = true) &&
                                    !msg.contains("Socket closed", ignoreCase = true)
                                ) {
                                    Log.w(TAG, "Local spider proxy client error: $msg")
                                }
                            }
                        }
                    } catch (e: Throwable) {
                        if (!bound.isClosed) {
                            Log.w(TAG, "Local spider proxy accept error: ${e.message}")
                        }
                    }
                }
            }, "AuvSpiderProxyAccept")
            acceptThread.isDaemon = true
            acceptThread.start()
            return chosenPort
        }
    }

    /**
     * Pre-downloads and loads the subscription's DEX spider JAR on a background thread so
     * the first multi-site search does not pay JAR download / classloader startup latency.
     */
    fun prewarmJar(rawJarSpec: String?) {
        val spec = rawJarSpec?.trim().orEmpty()
        if (spec.isEmpty()) return
        ensureLocalProxyStarted()
        runCatching { getOrLoadDexClassLoader(spec) }
            .onFailure { Log.w(TAG, "prewarmJar failed: ${it.message}") }
    }

    override fun invokeSpider(
        jarUrl: String,
        apiClass: String,
        siteKey: String,
        ext: String,
        action: String,
        argsJson: String,
    ): String {
        val future = executor.submit<String> {
            ensureLocalProxyStarted()
            val args = runCatching { JSONObject(argsJson) }.getOrElse { JSONObject() }
            if (action == "sniff") {
                val spider = runCatching { getOrCreateSpider(jarUrl, apiClass, siteKey, ext) }.getOrNull()
                return@submit performWebViewSniff(spider, args)
            }
            val spider = getOrCreateSpider(jarUrl, apiClass, siteKey, ext)
            when (action) {
                "home" -> invokeHome(spider)
                "category" -> {
                    val tid = args.optString("tid", "")
                    val pg = args.optString("pg", "1")
                    val filter = args.optBoolean("filter", false)
                    val extMap = HashMap<String, String>()
                    args.optJSONObject("extend")?.let { obj ->
                        val keys = obj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            extMap[k] = obj.optString(k, "")
                        }
                    }
                    val res = spider.categoryContent(tid, pg, filter, extMap) ?: "{}"
                    Log.d(TAG, "category($apiClass, tid=$tid, pg=$pg) len=${res.length}")
                    res
                }
                "detail" -> {
                    val idsArr = args.optJSONArray("ids")
                    val ids = mutableListOf<String>()
                    if (idsArr != null) {
                        for (i in 0 until idsArr.length()) {
                            ids.add(idsArr.optString(i, ""))
                        }
                    }
                    val res = spider.detailContent(ids) ?: "{}"
                    Log.i(TAG, "detail($apiClass, ids=$ids) => ${res.take(360)}")
                    res
                }
                "search" -> {
                    val key = args.optString("key", "")
                    val quick = args.optBoolean("quick", false)
                    val primary = spider.searchContent(key, quick).orEmpty().trim()
                    if (primary.isNotEmpty() && primary != "{}") {
                        primary
                    } else {
                        runCatching { spider.searchContent(key, quick, "1") }
                            .getOrNull()
                            .orEmpty()
                            .ifBlank { "{}" }
                    }
                }
                "player" -> {
                    val flag = args.optString("flag", "")
                    val id = args.optString("id", "")
                    val vipFlags = mutableListOf<String>()
                    args.optJSONArray("vipFlags")?.let { arr ->
                        for (i in 0 until arr.length()) {
                            vipFlags.add(arr.optString(i, ""))
                        }
                    }
                    val rawResp = spider.playerContent(flag, id, vipFlags) ?: "{}"
                    val enriched = enrichPlayerResponse(spider, rawResp)
                    Log.i(TAG, "player($apiClass, flag=$flag, id=${id.take(100)}) => ${enriched.take(400)}")
                    enriched
                }
                else -> "{}"
            }
        }

        val timeoutMs = when (action) {
            "search" -> 7_500L
            "sniff" -> 16_000L
            else -> 18_000L
        }
        return try {
            future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (t: Throwable) {
            future.cancel(true)
            val msg = t.cause?.message ?: t.message ?: "Spider execution failed"
            Log.w(TAG, "invokeSpider($apiClass.$action) failed: $msg")
            throw NativeCoreException.Failure(msg)
        }
    }

    private fun invokeHome(spider: Spider): String {
        val home = spider.homeContent(true).orEmpty().trim()
        if (home.isEmpty() || home == "{}") {
            return spider.homeVideoContent().orEmpty().trim().ifEmpty { "{}" }
        }
        val homeObj = runCatching { JSONObject(home) }.getOrNull() ?: return home
        val listArr = homeObj.optJSONArray("list")
        if (listArr == null || listArr.length() == 0) {
            val videoRaw = runCatching { spider.homeVideoContent() }.getOrNull().orEmpty().trim()
            if (videoRaw.isNotEmpty() && videoRaw != "{}") {
                val videoObj = runCatching { JSONObject(videoRaw) }.getOrNull()
                val videoList = videoObj?.optJSONArray("list")
                if (videoList != null && videoList.length() > 0) {
                    homeObj.put("list", videoList)
                    return homeObj.toString()
                }
            }
        }
        return home
    }

    private fun enrichPlayerResponse(spider: Spider, rawResp: String): String {
        val trimmed = rawResp.trim()
        if (trimmed.isEmpty() || !trimmed.startsWith("{")) return rawResp
        return runCatching {
            val obj = JSONObject(trimmed)
            val manualCheck = runCatching { spider.manualVideoCheck() }.getOrDefault(false)
            if (manualCheck) {
                obj.put("_auvManualVideoCheck", true)
                val urlStr = extractFirstUrlString(obj.opt("url"))
                if (!urlStr.isNullOrBlank()) {
                    val isVid = runCatching { spider.isVideoFormat(urlStr) }.getOrDefault(false)
                    obj.put("_auvIsVideoFormat", isVid)
                }
            }
            obj.toString()
        }.getOrDefault(rawResp)
    }

    private fun extractFirstUrlString(rawUrl: Any?): String? {
        return when (rawUrl) {
            is String -> rawUrl.trim().takeIf { it.isNotEmpty() }
            is JSONArray -> {
                for (i in 0 until rawUrl.length()) {
                    val item = rawUrl.optString(i, "").trim()
                    if (item.startsWith("http://") || item.startsWith("https://")) {
                        return item
                    }
                }
                null
            }
            else -> null
        }
    }

    private fun performWebViewSniff(spider: Spider?, args: JSONObject): String {
        val targetUrl = args.optString("url", "").trim()
        if (targetUrl.isEmpty()) return """{"url":"","sniffed":false}"""
        val timeoutMs = args.optLong("timeoutMs", 12_000L).coerceIn(3_000L, 14_500L)
        val clickJs = args.optString("click", "").trim()
        val extraHeaders = LinkedHashMap<String, String>()
        args.optJSONObject("headers")?.let { hdrObj ->
            val keys = hdrObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = hdrObj.optString(k, "").trim()
                if (k.isNotBlank() && v.isNotEmpty()) {
                    extraHeaders[k] = v
                }
            }
        }
        val manualCheck = spider != null && runCatching { spider.manualVideoCheck() }.getOrDefault(false)

        val mainLooper = runCatching { Looper.getMainLooper() }.getOrNull()
            ?: return """{"url":"","sniffed":false}"""
        val handler = Handler(mainLooper)
        val resultFuture = CompletableFuture<JSONObject>()
        val finished = AtomicBoolean(false)
        var webViewRef: WebView? = null

        fun cleanupWebView() {
            handler.post {
                runCatching {
                    webViewRef?.let { wv ->
                        wv.stopLoading()
                        wv.loadUrl("about:blank")
                        wv.destroy()
                    }
                }
                webViewRef = null
            }
        }

        fun completeWith(url: String, headers: Map<String, String>, sniffed: Boolean) {
            if (!finished.compareAndSet(false, true)) return
            val payload = JSONObject().apply {
                put("url", url)
                put("sniffed", sniffed)
                if (headers.isNotEmpty()) {
                    val hObj = JSONObject()
                    for ((k, v) in headers) {
                        if (k.isNotBlank() && v.isNotBlank()) hObj.put(k, v)
                    }
                    put("header", hObj)
                }
            }
            cleanupWebView()
            resultFuture.complete(payload)
        }

        handler.post {
            try {
                val wv = WebView(appContext)
                webViewRef = wv
                wv.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    mediaPlaybackRequiresUserGesture = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
                    blockNetworkImage = true
                    loadsImagesAutomatically = false
                    val customUa = extraHeaders.entries.firstOrNull { it.key.equals("User-Agent", ignoreCase = true) }?.value
                    userAgentString = customUa ?: AuvHttpClients.CHROME_UA
                }
                runCatching {
                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(wv, true)
                }
                wv.webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(
                        view: WebView?,
                        request: WebResourceRequest?,
                    ): WebResourceResponse? {
                        val reqUrl = request?.url?.toString()?.trim().orEmpty()
                        if (reqUrl.isNotEmpty() && !finished.get()) {
                            val isVid = isSniffedMediaCandidate(reqUrl, targetUrl, spider, manualCheck)
                            if (isVid) {
                                val captured = LinkedHashMap<String, String>()
                                request?.requestHeaders?.forEach { (k, v) ->
                                    if (!k.isNullOrBlank() && !v.isNullOrBlank()) {
                                        captured[k] = v
                                    }
                                }
                                if (captured.keys.none { it.equals("Referer", ignoreCase = true) }) {
                                    captured["Referer"] = targetUrl
                                }
                                runCatching {
                                    val cookie = CookieManager.getInstance().getCookie(reqUrl)
                                    if (!cookie.isNullOrBlank() &&
                                        captured.keys.none { it.equals("Cookie", ignoreCase = true) }
                                    ) {
                                        captured["Cookie"] = cookie
                                    }
                                }
                                Log.i(TAG, "WebView sniffed media URL: ${reqUrl.take(200)}")
                                completeWith(reqUrl, captured, true)
                                return WebResourceResponse("text/plain", "utf-8", null)
                            }
                        }
                        return super.shouldInterceptRequest(view, request)
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (clickJs.isNotEmpty() && !finished.get()) {
                            runCatching { view?.evaluateJavascript(clickJs, null) }
                        }
                    }

                    @Suppress("DEPRECATION")
                    override fun onReceivedSslError(
                        view: WebView?,
                        sslHandler: SslErrorHandler?,
                        error: SslError?,
                    ) {
                        sslHandler?.proceed()
                    }
                }
                if (extraHeaders.isEmpty()) {
                    wv.loadUrl(targetUrl)
                } else {
                    wv.loadUrl(targetUrl, extraHeaders)
                }
            } catch (t: Throwable) {
                Log.w(TAG, "WebView sniff setup failed: ${t.message}")
                completeWith("", emptyMap(), false)
            }
        }

        return try {
            resultFuture.get(timeoutMs, TimeUnit.MILLISECONDS).toString()
        } catch (_: Throwable) {
            Log.w(TAG, "WebView sniff timed out after ${timeoutMs}ms for ${targetUrl.take(120)}")
            completeWith("", emptyMap(), false)
            """{"url":"","sniffed":false}"""
        }
    }

    private fun isSniffedMediaCandidate(
        candidateUrl: String,
        pageUrl: String,
        spider: Spider?,
        manualCheck: Boolean,
    ): Boolean {
        if (!candidateUrl.startsWith("http://") && !candidateUrl.startsWith("https://")) return false
        if (candidateUrl == pageUrl && !isSniffedVideoUrl(candidateUrl)) return false
        if (manualCheck && spider != null) {
            val matched = runCatching { spider.isVideoFormat(candidateUrl) }.getOrDefault(false)
            if (matched) return true
        }
        return isSniffedVideoUrl(candidateUrl)
    }

    private fun getOrCreateSpider(
        rawJarSpec: String,
        apiClass: String,
        siteKey: String,
        ext: String,
    ): Spider {
        val cacheKey = "$rawJarSpec::$apiClass::$siteKey::${ext.hashCode()}"
        spiderCache[cacheKey]?.let { return it }

        val lock = spiderLocks.computeIfAbsent(cacheKey) { Any() }
        synchronized(lock) {
            spiderCache[cacheKey]?.let { return it }

            val loader = getOrLoadDexClassLoader(rawJarSpec)
            val shortName = apiClass.removePrefix("csp_").trim()
            val classCandidates = listOf(
                "com.github.catvod.spider.$shortName",
                apiClass,
                shortName,
            )

            var clazz: Class<*>? = null
            for (candidate in classCandidates) {
                clazz = runCatching { loader.loadClass(candidate) }.getOrNull()
                if (clazz != null) break
            }
            val resolvedClass = clazz
                ?: throw IllegalStateException("Class not found in spider JAR: $apiClass")

            val instance = resolvedClass.getDeclaredConstructor().newInstance()
            val spider = instance as? Spider
                ?: throw IllegalStateException("Loaded class does not extend Spider: ${resolvedClass.name}")
            spider.init(appContext, ext)
            spiderCache[cacheKey] = spider
            if (siteKey.isNotBlank()) spiderByAlias[siteKey.lowercase()] = spider
            if (shortName.isNotBlank()) spiderByAlias[shortName.lowercase()] = spider
            if (apiClass.isNotBlank()) spiderByAlias[apiClass.lowercase()] = spider
            return spider
        }
    }

    private fun getOrLoadDexClassLoader(rawJarSpec: String): DexClassLoader {
        ensureLocalProxyStarted()
        val parts = rawJarSpec.split(";md5;")
        val cleanUrl = parts[0].trim()
        val expectedMd5 = parts.getOrNull(1)?.trim()?.lowercase().orEmpty()
        val cacheKey = "$cleanUrl#$expectedMd5"
        loaderCache[cacheKey]?.let { return it }

        val lock = jarLocks.computeIfAbsent(cacheKey) { Any() }
        synchronized(lock) {
            loaderCache[cacheKey]?.let { return it }

            val spiderDir = File(appContext.codeCacheDir, "auv_spiders").apply { mkdirs() }
            val fileHash = sha256Hex(cacheKey).take(16)
            val jarFile = File(spiderDir, "spider_$fileHash.jar")
            val optDir = File(spiderDir, "opt_$fileHash").apply { mkdirs() }

            if (!jarFile.exists() || jarFile.length() < 128L) {
                val req = Request.Builder()
                    .url(cleanUrl)
                    .header("User-Agent", "okhttp/3.15")
                    .build()
                http.newCall(req).execute().use { resp ->
                    if (!resp.isSuccessful) {
                        throw IllegalStateException("Failed downloading spider JAR: HTTP ${resp.code}")
                    }
                    val bytes = resp.body?.bytes()
                        ?: throw IllegalStateException("Empty spider JAR response")
                    val tmpFile = File(spiderDir, "spider_${fileHash}_${System.nanoTime()}.tmp")
                    tmpFile.writeBytes(bytes)
                    // Android 14+ requires dynamically loaded DEX files to be read-only
                    tmpFile.setWritable(false, false)
                    if (jarFile.exists()) {
                        jarFile.setWritable(true, false)
                        jarFile.delete()
                    }
                    if (!tmpFile.renameTo(jarFile)) {
                        jarFile.writeBytes(bytes)
                        tmpFile.delete()
                    }
                    jarFile.setWritable(false, false)
                }
            } else {
                jarFile.setWritable(false, false)
            }

            val loader = DexClassLoader(
                jarFile.absolutePath,
                optDir.absolutePath,
                null,
                javaClass.classLoader,
            )
            // Register loader before Init so Proxy calls triggered during Init can resolve immediately
            activeLoaders.remove(loader)
            activeLoaders.add(0, loader)

            // Initialize TVBox JAR global Init context so spiders calling Init.context() never NPE
            runCatching {
                val initClass = loader.loadClass("com.github.catvod.spider.Init")
                val initMethod = initClass.methods.firstOrNull { m ->
                    m.name == "init" && m.parameterTypes.size == 1 &&
                        Context::class.java.isAssignableFrom(m.parameterTypes[0])
                }
                initMethod?.invoke(null, appContext)
                suppressEmbeddedSpiderDanmuDaemon(initClass)
                installSpiderToastGuards(initClass)
            }.onFailure {
                Log.w(TAG, "Spider Init.init failed: ${it.cause?.message ?: it.message}")
            }

            // Notify spider Proxy class of our local proxy port if it exposes set(int) or init()
            runCatching {
                val proxyClass = loader.loadClass("com.github.catvod.spider.Proxy")
                val port = localProxyPort
                if (port > 0) {
                    val setMethod = proxyClass.methods.firstOrNull { m ->
                        m.name == "set" && Modifier.isStatic(m.modifiers) &&
                            m.parameterTypes.size == 1 &&
                            (m.parameterTypes[0] == Int::class.javaPrimitiveType ||
                                m.parameterTypes[0] == Int::class.javaObjectType)
                    }
                    if (setMethod != null) {
                        setMethod.invoke(null, port)
                    } else {
                        val initMethod = proxyClass.methods.firstOrNull { m ->
                            m.name == "init" && Modifier.isStatic(m.modifiers) && m.parameterTypes.isEmpty()
                        }
                        initMethod?.invoke(null)
                    }
                }
            }

            loaderCache[cacheKey] = loader
            return loader
        }
    }

    /**
     * Prevents third-party spider JARs (e.g. `ftyguard`) from launching their embedded Go danmu
     * daemon (`danMugo_v8.so` via `DexNative.danmuStart`), which otherwise holds a 5–15s monitor
     * lock on every `playerContent` call and spams system `Toast("弹幕服务启动失败")` popups.
     *
     * Only activates when the loaded spider's inner `DexNative` explicitly exposes `danmuStart`
     * alongside a `danMu*` native binary `File` field, leaving all VOD/search/proxy methods intact.
     */
    private fun suppressEmbeddedSpiderDanmuDaemon(initClass: Class<*>) {
        runCatching {
            val innerLoader = initClass.methods
                .firstOrNull { it.name == "loader" && it.parameterTypes.isEmpty() }
                ?.invoke(null) as? ClassLoader ?: return
            val dexNativeClass = runCatching {
                innerLoader.loadClass("com.github.catvod.spider.DexNative")
            }.getOrNull() ?: return
            val hasDanmuStart = dexNativeClass.declaredMethods.any { it.name == "danmuStart" }
            if (!hasDanmuStart) return
            val hasDanmuBinaryField = dexNativeClass.declaredFields.any { f ->
                Modifier.isStatic(f.modifiers) && File::class.java.isAssignableFrom(f.type) && run {
                    f.isAccessible = true
                    (f.get(null) as? File)?.name?.contains("danMu", ignoreCase = true) == true
                }
            }
            if (!hasDanmuBinaryField) return

            var markedCount = 0
            for (field in dexNativeClass.declaredFields) {
                if (Modifier.isStatic(field.modifiers) &&
                    !Modifier.isFinal(field.modifiers) &&
                    field.type == Boolean::class.javaPrimitiveType
                ) {
                    field.isAccessible = true
                    if (!field.getBoolean(null)) {
                        field.setBoolean(null, true)
                        markedCount += 1
                    }
                }
            }
            Log.i(TAG, "Suppressed embedded spider danmu daemon ($markedCount static guard flags set)")
        }.onFailure {
            Log.d(TAG, "suppressEmbeddedSpiderDanmuDaemon skipped: ${it.message}")
        }
    }

    /**
     * Replaces `android.os.Handler` fields on third-party spider `Init` singletons (both outer
     * DEX and inner encrypted `Init.loader()` DEX) with [SpiderToastFilteringHandler] so noisy
     * obfuscated spider toasts (e.g. `"请求异常"` or `"弹幕服务启动失败"` posted from background
     * spider retry threads) are logged instead of spamming Android system Toast popups.
     */
    private fun installSpiderToastGuards(outerInitClass: Class<*>) {
        val candidates = LinkedHashSet<Class<*>>()
        candidates.add(outerInitClass)
        runCatching {
            val innerLoader = outerInitClass.methods
                .firstOrNull { it.name == "loader" && it.parameterTypes.isEmpty() }
                ?.invoke(null) as? ClassLoader
            innerLoader?.let { cl ->
                runCatching { cl.loadClass("com.github.catvod.spider.Init") }
                    .getOrNull()
                    ?.let { candidates.add(it) }
            }
        }
        val mainLooper = runCatching { Looper.getMainLooper() }.getOrNull() ?: return
        var wrappedCount = 0
        for (initCls in candidates) {
            runCatching {
                val instance = resolveInitSingleton(initCls)
                val allFields = buildList {
                    addAll(initCls.declaredFields)
                    initCls.superclass?.declaredFields?.let { addAll(it) }
                }
                for (field in allFields) {
                    if (!Handler::class.java.isAssignableFrom(field.type)) continue
                    val isStatic = Modifier.isStatic(field.modifiers)
                    if (!isStatic && instance == null) continue
                    field.isAccessible = true
                    val target = if (isStatic) null else instance
                    val current = field.get(target) as? Handler
                    if (current is SpiderToastFilteringHandler) continue
                    val looper = current?.looper ?: mainLooper
                    field.set(target, SpiderToastFilteringHandler(looper) { appInBackground })
                    wrappedCount += 1
                }
            }
        }
        if (wrappedCount > 0) {
            Log.i(TAG, "Installed SpiderToastFilteringHandler on $wrappedCount spider Init handler(s)")
        }
    }

    private fun resolveInitSingleton(initCls: Class<*>): Any? {
        runCatching {
            val getMethod = initCls.methods.firstOrNull {
                it.name == "get" && Modifier.isStatic(it.modifiers) && it.parameterTypes.isEmpty()
            }
            if (getMethod != null) return getMethod.invoke(null)
        }
        runCatching {
            val loaderHolder = initCls.classLoader?.loadClass("${initCls.name}\$Loader")
            loaderHolder?.declaredFields?.firstOrNull {
                Modifier.isStatic(it.modifiers) && initCls.isAssignableFrom(it.type)
            }?.let { f ->
                f.isAccessible = true
                return f.get(null)
            }
        }
        runCatching {
            initCls.declaredFields.firstOrNull {
                Modifier.isStatic(it.modifiers) && initCls.isAssignableFrom(it.type)
            }?.let { f ->
                f.isAccessible = true
                return f.get(null)
            }
        }
        return null
    }

    private class SpiderToastFilteringHandler(
        looper: Looper,
        private val isAppInBackground: () -> Boolean,
    ) : Handler(looper) {
        override fun sendMessageAtTime(msg: Message, uptimeMillis: Long): Boolean {
            val callback = msg.callback
            if (callback != null && shouldSuppressSpiderRunnable(callback, isAppInBackground())) {
                return true
            }
            return super.sendMessageAtTime(msg, uptimeMillis)
        }
    }

    private fun handleProxyClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 20_000
            val input = BufferedInputStream(sock.getInputStream())
            val output = BufferedOutputStream(sock.getOutputStream())
            val requestLine = readHttpLine(input) ?: return
            val parts = requestLine.trim().split(' ')
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val rawTarget = parts[1]

            val reqHeaders = LinkedHashMap<String, String>()
            while (true) {
                val line = readHttpLine(input) ?: break
                if (line.isEmpty()) break
                val colon = line.indexOf(':')
                if (colon > 0) {
                    val name = line.substring(0, colon).trim().lowercase()
                    val value = line.substring(colon + 1).trim()
                    reqHeaders[name] = value
                }
            }

            val qIdx = rawTarget.indexOf('?')
            val path = if (qIdx >= 0) rawTarget.substring(0, qIdx) else rawTarget
            val query = if (qIdx >= 0) rawTarget.substring(qIdx + 1) else ""
            val params = parseQueryParams(query)

            if (path.startsWith("/proxy")) {
                if (params["do"] == "ck") {
                    writeSimpleResponse(output, 200, "text/plain; charset=utf-8", "ok".toByteArray(), method == "HEAD")
                    return
                }
                if (appInBackground && !OfflineCacheController.hasActiveDownloads()) {
                    writeSimpleResponse(
                        output,
                        503,
                        "text/plain; charset=utf-8",
                        "App in background".toByteArray(),
                        method == "HEAD",
                    )
                    return
                }
                for ((hk, hv) in reqHeaders) {
                    if (!params.containsKey(hk)) {
                        params[hk] = hv
                    }
                }
                val proxyRes = invokeSpiderProxy(params)
                if (proxyRes == null || proxyRes.isEmpty()) {
                    writeSimpleResponse(output, 404, "text/plain; charset=utf-8", "Not Found".toByteArray(), method == "HEAD")
                    return
                }
                val effectiveRes = fallbackM3u8ProxyIfUnavailable(params, proxyRes)
                writeSpiderProxyResponse(output, effectiveRes, method == "HEAD")
                return
            }

            writeSimpleResponse(output, 404, "text/plain; charset=utf-8", "Not Found".toByteArray(), method == "HEAD")
        }
    }

    /**
     * When a spider's `do=m3u8` ad-stripping proxy returns a fake HTTP 200 error placeholder
     * (e.g. `"upstream unavailable"` instead of `#EXTM3U`) OR fails with HTTP 403/5xx, fetch
     * `params["url"]` directly through our IPv4-first OkHttp client with full decoded
     * `params["headers"]` (Base64 `Key:UrlEncodedValue` or JSON) and automatic 403 retry
     * (dropping mismatched `Referer`/`Origin` and upgrading `okhttp/3.15` to Chrome UA).
     */
    private fun fallbackM3u8ProxyIfUnavailable(
        params: Map<String, String>,
        proxyRes: Array<Any?>,
    ): Array<Any?> {
        if (!params["do"].equals("m3u8", ignoreCase = true)) return proxyRes
        val upstreamUrl = params["url"]?.trim().orEmpty()
        if (!upstreamUrl.startsWith("http://") && !upstreamUrl.startsWith("https://")) return proxyRes

        val code = (proxyRes.getOrNull(0) as? Number)?.toInt() ?: 200
        if (code == 200) {
            val bodyObj = proxyRes.getOrNull(2)
            val rawBytes: ByteArray = when (bodyObj) {
                is ByteArray -> bodyObj
                is String -> bodyObj.toByteArray(Charsets.UTF_8)
                is InputStream -> runCatching { bodyObj.use { it.readBytes() } }.getOrElse { return proxyRes }
                else -> return proxyRes
            }
            val textTrim = String(rawBytes, Charsets.UTF_8).trimStart()
            if (textTrim.startsWith("#EXTM3U")) {
                return arrayOf(code, proxyRes.getOrNull(1), rawBytes, proxyRes.getOrNull(3))
            }
        } else if (code !in setOf(401, 403, 500, 502, 503)) {
            return proxyRes
        }

        val mergedHeaders = LinkedHashMap<String, String>()
        mergedHeaders.putAll(decodeSpiderProxyHeadersParam(params["headers"]))
        fun putIfMissing(canonical: String, value: String?) {
            val v = value?.trim().orEmpty()
            if (v.isNotEmpty() && mergedHeaders.keys.none { it.equals(canonical, ignoreCase = true) }) {
                mergedHeaders[canonical] = v
            }
        }
        putIfMissing("User-Agent", params["user-agent"])
        putIfMissing("Referer", params["referer"])
        putIfMissing("Origin", params["origin"])
        putIfMissing("Cookie", params["cookie"])

        fun fetchDirectM3u8(hdrs: Map<String, String>): Pair<Int, ByteArray>? {
            return runCatching {
                val rb = Request.Builder().url(upstreamUrl)
                var hasUa = false
                for ((hk, hv) in hdrs) {
                    if (hk.isBlank() || hv.isBlank()) continue
                    if (hk.equals("Host", ignoreCase = true) || hk.equals("Content-Length", ignoreCase = true)) continue
                    if (hk.equals("User-Agent", ignoreCase = true)) hasUa = true
                    rb.header(hk, hv)
                }
                if (!hasUa) {
                    rb.header("User-Agent", "okhttp/3.15")
                }
                http.newCall(rb.build()).execute().use { resp ->
                    resp.code to (resp.body?.bytes() ?: ByteArray(0))
                }
            }.getOrNull()
        }

        val first = fetchDirectM3u8(mergedHeaders)
            ?: return arrayOf<Any?>(502, "text/plain; charset=utf-8", "Upstream unreachable".toByteArray())
        val (firstCode, firstBytes) = first
        if (firstCode in 200..299 && String(firstBytes, Charsets.UTF_8).trimStart().startsWith("#EXTM3U")) {
            Log.i(TAG, "do=m3u8 fallback recovered live M3U8 directly for ${upstreamUrl.take(120)}")
            return arrayOf<Any?>(200, "application/vnd.apple.mpegurl", firstBytes)
        }

        // If upstream returned HTTP 401/403, retry once without Referer/Origin and with Chrome UA
        if (firstCode == 401 || firstCode == 403) {
            val cleanHeaders = LinkedHashMap<String, String>()
            for ((hk, hv) in mergedHeaders) {
                if (hk.equals("Referer", ignoreCase = true) ||
                    hk.equals("Origin", ignoreCase = true) ||
                    hk.equals("User-Agent", ignoreCase = true)
                ) {
                    continue
                }
                cleanHeaders[hk] = hv
            }
            cleanHeaders["User-Agent"] = AuvHttpClients.CHROME_UA
            val second = fetchDirectM3u8(cleanHeaders)
            if (second != null) {
                val (secondCode, secondBytes) = second
                if (secondCode in 200..299 && String(secondBytes, Charsets.UTF_8).trimStart().startsWith("#EXTM3U")) {
                    Log.i(TAG, "do=m3u8 403 recovery succeeded (Chrome UA, no Referer) for ${upstreamUrl.take(120)}")
                    return arrayOf<Any?>(200, "application/vnd.apple.mpegurl", secondBytes)
                }
            }
        }

        val statusCode = if (firstCode in 400..599) firstCode else 502
        Log.w(TAG, "do=m3u8 upstream failed with HTTP $statusCode for ${upstreamUrl.take(120)}")
        return arrayOf<Any?>(statusCode, "text/plain; charset=utf-8", "Upstream HTTP $statusCode".toByteArray())
    }

    private fun invokeSpiderProxy(params: Map<String, String>): Array<Any?>? {
        for (loader in activeLoaders) {
            try {
                val proxyClass = loader.loadClass("com.github.catvod.spider.Proxy")
                val method = proxyClass.methods.firstOrNull { m ->
                    m.name == "proxy" && Modifier.isStatic(m.modifiers) &&
                        m.parameterTypes.size == 1 &&
                        Map::class.java.isAssignableFrom(m.parameterTypes[0])
                }
                if (method != null) {
                    @Suppress("UNCHECKED_CAST")
                    val res = method.invoke(null, params) as? Array<Any?>
                    if (res != null && res.isNotEmpty()) {
                        return res
                    }
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Proxy.proxy(do=${params["do"]}) threw: ${t.cause?.message ?: t.message}")
            }
        }
        val doParam = params["do"]?.trim()?.lowercase().orEmpty()
        if (doParam.isNotEmpty()) {
            val spider = spiderByAlias[doParam]
                ?: spiderByAlias[doParam.removePrefix("csp_")]
                ?: spiderByAlias["csp_$doParam"]
            if (spider != null) {
                return runCatching {
                    spider.proxyLocal(params) ?: spider.proxy(params)
                }.onFailure {
                    Log.w(TAG, "spider.proxyLocal(do=$doParam) threw: ${it.message}")
                }.getOrNull()
            }
        }
        return null
    }

    private fun writeSpiderProxyResponse(
        output: OutputStream,
        result: Array<Any?>,
        headOnly: Boolean,
    ) {
        val code = (result.getOrNull(0) as? Number)?.toInt() ?: 200
        val mime = (result.getOrNull(1) as? String)?.trim()?.ifEmpty { null }
            ?: "application/octet-stream"
        val bodyObj = result.getOrNull(2)
        val extraHeaders = LinkedHashMap<String, String>()
        (result.getOrNull(3) as? Map<*, *>)?.forEach { (k, v) ->
            val ks = k?.toString()?.trim().orEmpty()
            val vs = v?.toString()?.trim().orEmpty()
            if (ks.isNotEmpty() && vs.isNotEmpty()) {
                extraHeaders[ks] = vs
            }
        }

        val hasContentType = extraHeaders.keys.any { it.equals("Content-Type", ignoreCase = true) }
        val explicitContentLength = extraHeaders.entries
            .firstOrNull { it.key.equals("Content-Length", ignoreCase = true) }
            ?.value?.toLongOrNull()

        when (bodyObj) {
            null -> {
                val sb = StringBuilder()
                sb.append("HTTP/1.1 ").append(code).append(' ').append(httpReason(code)).append("\r\n")
                if (!hasContentType) sb.append("Content-Type: ").append(mime).append("\r\n")
                for ((k, v) in extraHeaders) {
                    if (!k.equals("Transfer-Encoding", ignoreCase = true) &&
                        !k.equals("Connection", ignoreCase = true)
                    ) {
                        sb.append(k).append(": ").append(v).append("\r\n")
                    }
                }
                if (explicitContentLength == null) {
                    sb.append("Content-Length: 0\r\n")
                }
                sb.append("Connection: close\r\n\r\n")
                output.write(sb.toString().toByteArray(Charsets.UTF_8))
                output.flush()
            }
            is ByteArray, is String -> {
                val bytes = if (bodyObj is ByteArray) bodyObj else (bodyObj as String).toByteArray(Charsets.UTF_8)
                val sb = StringBuilder()
                sb.append("HTTP/1.1 ").append(code).append(' ').append(httpReason(code)).append("\r\n")
                if (!hasContentType) sb.append("Content-Type: ").append(mime).append("\r\n")
                for ((k, v) in extraHeaders) {
                    if (!k.equals("Content-Length", ignoreCase = true) &&
                        !k.equals("Transfer-Encoding", ignoreCase = true) &&
                        !k.equals("Connection", ignoreCase = true)
                    ) {
                        sb.append(k).append(": ").append(v).append("\r\n")
                    }
                }
                sb.append("Content-Length: ").append(bytes.size).append("\r\n")
                sb.append("Connection: close\r\n\r\n")
                output.write(sb.toString().toByteArray(Charsets.UTF_8))
                if (!headOnly && bytes.isNotEmpty()) {
                    output.write(bytes)
                }
                output.flush()
            }
            is InputStream -> {
                bodyObj.use { stream ->
                    val useChunked = explicitContentLength == null
                    val sb = StringBuilder()
                    sb.append("HTTP/1.1 ").append(code).append(' ').append(httpReason(code)).append("\r\n")
                    if (!hasContentType) sb.append("Content-Type: ").append(mime).append("\r\n")
                    for ((k, v) in extraHeaders) {
                        if (!k.equals("Transfer-Encoding", ignoreCase = true) &&
                            !k.equals("Connection", ignoreCase = true)
                        ) {
                            sb.append(k).append(": ").append(v).append("\r\n")
                        }
                    }
                    if (useChunked) {
                        sb.append("Transfer-Encoding: chunked\r\n")
                    }
                    sb.append("Connection: close\r\n\r\n")
                    output.write(sb.toString().toByteArray(Charsets.UTF_8))
                    output.flush()
                    if (!headOnly) {
                        val buf = ByteArray(64 * 1024)
                        var flushedFirst = false
                        while (true) {
                            val n = stream.read(buf)
                            if (n <= 0) break
                            if (useChunked) {
                                output.write("${Integer.toHexString(n)}\r\n".toByteArray(Charsets.US_ASCII))
                                output.write(buf, 0, n)
                                output.write("\r\n".toByteArray(Charsets.US_ASCII))
                            } else {
                                output.write(buf, 0, n)
                            }
                            if (!flushedFirst) {
                                output.flush()
                                flushedFirst = true
                            }
                        }
                        if (useChunked) {
                            output.write("0\r\n\r\n".toByteArray(Charsets.US_ASCII))
                        }
                        output.flush()
                    }
                }
            }
            else -> {
                val bytes = bodyObj.toString().toByteArray(Charsets.UTF_8)
                writeSimpleResponse(output, code, mime, bytes, headOnly)
            }
        }
    }

    private fun writeSimpleResponse(
        output: OutputStream,
        code: Int,
        mime: String,
        body: ByteArray,
        headOnly: Boolean,
    ) {
        val header = "HTTP/1.1 $code ${httpReason(code)}\r\n" +
            "Content-Type: $mime\r\n" +
            "Content-Length: ${body.size}\r\n" +
            "Connection: close\r\n\r\n"
        output.write(header.toByteArray(Charsets.UTF_8))
        if (!headOnly && body.isNotEmpty()) {
            output.write(body)
        }
        output.flush()
    }

    private fun readHttpLine(input: InputStream): String? {
        val out = ByteArrayOutputStream(128)
        var sawAny = false
        while (true) {
            val b = input.read()
            if (b == -1) {
                return if (sawAny) out.toString(Charsets.UTF_8.name()) else null
            }
            sawAny = true
            if (b == '\n'.code) {
                val arr = out.toByteArray()
                val len = if (arr.isNotEmpty() && arr[arr.size - 1] == '\r'.code.toByte()) arr.size - 1 else arr.size
                return String(arr, 0, len, Charsets.UTF_8)
            }
            out.write(b)
            if (out.size() > 32_768) return null
        }
    }

    private fun sha256Hex(text: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        return md.digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val TAG = "AuvDexSpider"
        private const val PROXY_PORT_START = 9978
        private const val PROXY_PORT_END = 9999
        private val SPIDER_TOAST_TEXT_PATTERNS = listOf(
            "请求异常",
            "请求失败",
            "网络异常",
            "弹幕",
            "加载失败",
            "超时",
            "未登录",
            "Cookie",
            "失效",
            "错误",
        )

        internal fun shouldSuppressSpiderRunnable(runnable: Runnable, appInBackground: Boolean): Boolean {
            val cls = runnable.javaClass
            val name = cls.name
            val pkgAndTop = name.substringBefore('$')
            if (pkgAndTop.endsWith(".Notify") || pkgAndTop.contains(".Notify") || pkgAndTop.endsWith(".Toast")) {
                runCatching { Log.d(TAG, "[suppressed spider toast runnable] $name") }
                return true
            }
            var hasStringField = false
            var hasSyncOrUiField = false
            var matchedToastText: String? = null
            var nonPrimitiveFieldCount = 0
            for (field in cls.declaredFields) {
                if (Modifier.isStatic(field.modifiers)) continue
                val fType = field.type
                if (fType.isPrimitive) continue
                nonPrimitiveFieldCount += 1
                val fTypeName = fType.name
                if (fTypeName.contains("Latch", ignoreCase = true) ||
                    fTypeName.contains("Future", ignoreCase = true) ||
                    fTypeName.contains("WebView", ignoreCase = true) ||
                    fTypeName.contains("AtomicReference", ignoreCase = true) ||
                    fTypeName.contains("Callback", ignoreCase = true)
                ) {
                    hasSyncOrUiField = true
                    continue
                }
                if (CharSequence::class.java.isAssignableFrom(fType)) {
                    hasStringField = true
                    val text = runCatching {
                        field.isAccessible = true
                        (field.get(runnable) as? CharSequence)?.toString()
                    }.getOrNull().orEmpty()
                    if (text.isNotEmpty() && SPIDER_TOAST_TEXT_PATTERNS.any { text.contains(it, ignoreCase = true) }) {
                        matchedToastText = text
                    }
                }
            }
            if (matchedToastText != null) {
                runCatching { Log.d(TAG, "[suppressed spider toast] $matchedToastText ($name)") }
                return true
            }
            // Classic `Init.post(() -> Toast.makeText(context(), msg, ...).show())` captures ONLY a CharSequence
            if (hasStringField && !hasSyncOrUiField && nonPrimitiveFieldCount == 1) {
                runCatching { Log.d(TAG, "[suppressed spider string-only post] $name") }
                return true
            }
            if (appInBackground && !hasSyncOrUiField) {
                runCatching { Log.d(TAG, "[suppressed background spider UI runnable] $name") }
                return true
            }
            return false
        }

        private val VIDEO_URL_REGEX = Regex(
            """(?i)(\.(m3u8|mp4|mkv|flv|mpd|webm|mov)(\?|#|&|$)|/hls/|playlist\.m3u8|index\.m3u8|mime=video)""",
        )
        private val EXCLUDED_SNIFF_REGEX = Regex(
            """(?i)(\.(js|css|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|html?)(\?|#|$)|google-analytics|doubleclick|hm\.baidu\.com|cnzz\.com|umeng\.com|favicon)""",
        )

        fun isSniffedVideoUrl(rawUrl: String): Boolean {
            val u = rawUrl.trim()
            if (u.isEmpty()) return false
            if (!u.startsWith("http://") && !u.startsWith("https://")) return false
            if (EXCLUDED_SNIFF_REGEX.containsMatchIn(u) && !u.contains(".m3u8", ignoreCase = true) &&
                !u.contains(".mp4", ignoreCase = true)
            ) {
                return false
            }
            return VIDEO_URL_REGEX.containsMatchIn(u)
        }

        private fun canonicalProxyHeaderName(rawKey: String): String =
            when (rawKey.trim().lowercase()) {
                "ua", "user-agent", "useragent" -> "User-Agent"
                "referer", "referrer" -> "Referer"
                "origin" -> "Origin"
                "cookie" -> "Cookie"
                "authorization" -> "Authorization"
                else -> rawKey.trim()
            }

        private fun decodeBase64Flexible(input: String): ByteArray? {
            val cleaned = input.filter { !it.isWhitespace() }
            if (cleaned.isEmpty()) return null
            val out = java.io.ByteArrayOutputStream((cleaned.length * 3) / 4)
            var buf = 0
            var bits = 0
            for (ch in cleaned) {
                if (ch == '=') break
                val v = when (ch) {
                    in 'A'..'Z' -> ch.code - 'A'.code
                    in 'a'..'z' -> ch.code - 'a'.code + 26
                    in '0'..'9' -> ch.code - '0'.code + 52
                    '+', '-' -> 62
                    '/', '_' -> 63
                    else -> return null
                }
                buf = (buf shl 6) or v
                bits += 6
                if (bits >= 8) {
                    bits -= 8
                    out.write((buf ushr bits) and 0xFF)
                }
            }
            val bytes = out.toByteArray()
            return if (bytes.isEmpty()) null else bytes
        }

        fun decodeSpiderProxyHeadersParam(raw: String?): LinkedHashMap<String, String> {
            val out = LinkedHashMap<String, String>()
            val trimmed = raw?.trim().orEmpty()
            if (trimmed.isEmpty()) return out

            fun ingestDecodedText(text: String) {
                val t = text.trim()
                if (t.isEmpty()) return
                if (t.startsWith("{")) {
                    runCatching {
                        val parsedJson = Json.parseToJsonElement(t) as? JsonObject ?: return@runCatching
                        for ((rawKey, rawVal) in parsedJson) {
                            val k = canonicalProxyHeaderName(rawKey)
                            val v = (rawVal as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                            if (k.isNotEmpty() && v.isNotEmpty()) out[k] = v
                        }
                    }
                    if (out.isNotEmpty()) return
                }
                val sep = if (t.contains('\n')) '\n' else '&'
                for (entry in t.split(sep)) {
                    val colon = entry.indexOf(':')
                    if (colon <= 0) continue
                    val k = canonicalProxyHeaderName(entry.substring(0, colon))
                    val rawVal = entry.substring(colon + 1).trim()
                    val v = runCatching { URLDecoder.decode(rawVal, "UTF-8") }.getOrDefault(rawVal).trim()
                    if (k.isNotEmpty() && v.isNotEmpty()) {
                        out[k] = v
                    }
                }
            }

            if (trimmed.startsWith("{") || trimmed.contains(":")) {
                ingestDecodedText(trimmed)
                if (out.isNotEmpty()) return out
            }

            // Try standard & URL-safe Base64 decoding (e.g. `ftyguard` `do=m3u8&headers=VXNlci1BZ2VudDp...`)
            val decodedBytes = decodeBase64Flexible(trimmed)
            if (decodedBytes != null && decodedBytes.isNotEmpty()) {
                ingestDecodedText(String(decodedBytes, Charsets.UTF_8))
            }
            return out
        }

        fun parseQueryParams(query: String): LinkedHashMap<String, String> {
            val map = LinkedHashMap<String, String>()
            if (query.isEmpty()) return map
            for (pair in query.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val rawKey = if (eq >= 0) pair.substring(0, eq) else pair
                val rawVal = if (eq >= 0) pair.substring(eq + 1) else ""
                val key = runCatching { URLDecoder.decode(rawKey, "UTF-8") }.getOrDefault(rawKey)
                val value = runCatching { URLDecoder.decode(rawVal, "UTF-8") }.getOrDefault(rawVal)
                if (key.isNotEmpty()) {
                    map[key] = value
                }
            }
            return map
        }

        fun httpReason(code: Int): String = when (code) {
            200 -> "OK"
            204 -> "No Content"
            206 -> "Partial Content"
            301 -> "Moved Permanently"
            302 -> "Found"
            303 -> "See Other"
            307 -> "Temporary Redirect"
            308 -> "Permanent Redirect"
            400 -> "Bad Request"
            403 -> "Forbidden"
            404 -> "Not Found"
            416 -> "Range Not Satisfiable"
            500 -> "Internal Server Error"
            502 -> "Bad Gateway"
            503 -> "Service Unavailable"
            else -> "Status"
        }
    }
}
