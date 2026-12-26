package com.auv.core

import android.content.Context
import android.util.Log
import com.github.catvod.crawler.Spider
import dalvik.system.DexClassLoader
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import uniffi.auv_core_ffi.NativeCoreException
import uniffi.auv_core_ffi.NativeSpiderCallback
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Native Android TVBox `.jar` spider runner using Android's built-in ART `DexClassLoader`.
 * Zero JRE, zero dex2jar conversion: TVBox spider JARs already contain Android `classes.dex`!
 */
class AndroidDexSpiderHost(private val appContext: Context) : NativeSpiderCallback {
    private val http = OkHttpClient.Builder()
        .dns(Ipv4FirstDns)
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .build()

    private val loaderCache = ConcurrentHashMap<String, DexClassLoader>()
    private val jarLocks = ConcurrentHashMap<String, Any>()
    private val spiderCache = ConcurrentHashMap<String, Spider>()
    private val spiderLocks = ConcurrentHashMap<String, Any>()
    private val executor = Executors.newCachedThreadPool()

    override fun isAvailable(): Boolean = true

    /**
     * Pre-downloads and loads the subscription's DEX spider JAR on a background thread so
     * the first multi-site search does not pay JAR download / classloader startup latency.
     */
    fun prewarmJar(rawJarSpec: String?) {
        val spec = rawJarSpec?.trim().orEmpty()
        if (spec.isEmpty()) return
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
            val spider = getOrCreateSpider(jarUrl, apiClass, siteKey, ext)
            val args = runCatching { JSONObject(argsJson) }.getOrElse { JSONObject() }
            when (action) {
                "home" -> {
                    val home = spider.homeContent(true) ?: "{}"
                    val trimmed = home.trim()
                    if (trimmed.isEmpty() || trimmed == "{}") {
                        spider.homeVideoContent() ?: "{}"
                    } else {
                        trimmed
                    }
                }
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
                    spider.categoryContent(tid, pg, filter, extMap) ?: "{}"
                }
                "detail" -> {
                    val idsArr = args.optJSONArray("ids")
                    val ids = mutableListOf<String>()
                    if (idsArr != null) {
                        for (i in 0 until idsArr.length()) {
                            ids.add(idsArr.optString(i, ""))
                        }
                    }
                    spider.detailContent(ids) ?: "{}"
                }
                "search" -> {
                    val key = args.optString("key", "")
                    val quick = args.optBoolean("quick", false)
                    spider.searchContent(key, quick) ?: "{}"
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
                    spider.playerContent(flag, id, vipFlags) ?: "{}"
                }
                else -> "{}"
            }
        }

        val timeoutMs = if (action == "search") 7_500L else 18_000L
        return try {
            future.get(timeoutMs, TimeUnit.MILLISECONDS)
        } catch (t: Throwable) {
            future.cancel(true)
            val msg = t.cause?.message ?: t.message ?: "Spider execution failed"
            Log.w(TAG, "invokeSpider($apiClass.$action) failed: $msg")
            throw NativeCoreException.Failure(msg)
        }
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
            return spider
        }
    }

    private fun getOrLoadDexClassLoader(rawJarSpec: String): DexClassLoader {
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
            // Initialize TVBox JAR global Init context so spiders calling Init.context() never NPE
            runCatching {
                val initClass = loader.loadClass("com.github.catvod.spider.Init")
                val initMethod = initClass.methods.firstOrNull { m ->
                    m.name == "init" && m.parameterTypes.size == 1 &&
                        android.content.Context::class.java.isAssignableFrom(m.parameterTypes[0])
                }
                initMethod?.invoke(null, appContext)
            }
            loaderCache[cacheKey] = loader
            return loader
        }
    }

    private fun sha256Hex(text: String): String {
        val md = MessageDigest.getInstance("SHA-256")
        return md.digest(text.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    companion object {
        private const val TAG = "AuvDexSpider"
    }
}
