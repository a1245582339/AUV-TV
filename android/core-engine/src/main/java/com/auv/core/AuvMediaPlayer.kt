package com.auv.core

import android.content.Context
import android.media.MediaFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.ConnectionPool
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import org.json.JSONObject
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

object AuvHttpClients {
    const val CHROME_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

    private fun buildPermissiveSsl(): Pair<javax.net.ssl.SSLSocketFactory, X509TrustManager>? {
        return runCatching {
            val tm = object : X509TrustManager {
                override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {}
                override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
            }
            val ctx = SSLContext.getInstance("TLS")
            ctx.init(null, arrayOf<TrustManager>(tm), SecureRandom())
            ctx.socketFactory to tm
        }.getOrNull()
    }

    fun createMediaClient(): OkHttpClient {
        val dispatcher = Dispatcher().apply {
            maxRequests = 64
            maxRequestsPerHost = 32
        }
        val builder = OkHttpClient.Builder()
            .dispatcher(dispatcher)
            .connectionPool(ConnectionPool(32, 5, TimeUnit.MINUTES))
            .dns(Ipv4FirstDns)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
        buildPermissiveSsl()?.let { (sf, tm) ->
            builder.sslSocketFactory(sf, tm)
            builder.hostnameVerifier { _, _ -> true }
        }
        return builder.build()
    }

    fun createPosterImageClient(): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .dns(Ipv4FirstDns)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .addInterceptor { chain ->
                val orig = chain.request()
                val urlStr = orig.url.toString()
                val rb = orig.newBuilder()
                if (orig.header("User-Agent").isNullOrBlank()) {
                    rb.header("User-Agent", CHROME_UA)
                }
                if (urlStr.contains("doubanio.com") && orig.header("Referer").isNullOrBlank()) {
                    rb.header("Referer", "https://movie.douban.com/")
                } else if (urlStr.contains("hdslb.com") && orig.header("Referer").isNullOrBlank()) {
                    rb.header("Referer", "https://www.bilibili.com/")
                }
                chain.proceed(rb.build())
            }
        buildPermissiveSsl()?.let { (sf, tm) ->
            builder.sslSocketFactory(sf, tm)
            builder.hostnameVerifier { _, _ -> true }
        }
        return builder.build()
    }
}

data class TrackOption(
    val groupIndex: Int,
    val trackIndex: Int,
    val label: String,
    val selected: Boolean,
    val isExternal: Boolean = false,
)

data class PlaybackUiState(
    val isPlaying: Boolean = false,
    val isBuffering: Boolean = false,
    val positionMs: Long = 0L,
    val durationMs: Long = 0L,
    val bufferedMs: Long = 0L,
    val speed: Float = 1.0f,
    val videoWidth: Int = 0,
    val videoHeight: Int = 0,
    val isHdrVideo: Boolean = false,
    val isDolbyVision: Boolean = false,
    val hdrEnabled: Boolean = true,
    val hdrFormatLabel: String? = null,
    val errorMessage: String? = null,
    val openToken: Long = 0L,
    val errorOpenToken: Long = -1L,
    val audioTracks: List<TrackOption> = emptyList(),
    val subtitleTracks: List<TrackOption> = emptyList(),
    val subtitlesDisabled: Boolean = false,
)

/**
 * Native Android Media3 (ExoPlayer) engine shared by both `app-mobile` and `app-tv`.
 * Streams through local Rust `auv-proxy` (127.0.0.1) so cloud netdisks get full parallel speed
 * and custom headers (UA/Referer/Cookie) automatically.
 */
@OptIn(UnstableApi::class)
class AuvMediaPlayer(
    context: Context,
    isTvLowMem: Boolean = false,
    initialHdrEnabled: Boolean = true,
) {
    private val httpClient = AuvHttpClients.createMediaClient()
    private val dataSourceFactory = OkHttpDataSource.Factory(httpClient)
        .setUserAgent("okhttp/3.15")
        .setDefaultRequestProperties(mapOf("Accept" to "*/*"))

    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var hdrEnabledFlag: Boolean = initialHdrEnabled
    @Volatile
    private var detectedHdrSource: Boolean = false
    @Volatile
    private var detectedDolbyVision: Boolean = false
    @Volatile
    private var released: Boolean = false

    val exoPlayer: ExoPlayer

    private val _state = MutableStateFlow(PlaybackUiState(hdrEnabled = initialHdrEnabled))
    val state: StateFlow<PlaybackUiState> = _state.asStateFlow()

    private var lastOpenUrl: String? = null
    private var lastFallbackDirectUrl: String? = null
    private var lastDirectUa: String? = null
    private var lastDirectReferer: String? = null
    private var lastDirectOrigin: String? = null
    private var lastDirectCookie: String? = null
    private var lastExtraHeaders: Map<String, String> = emptyMap()
    private var lastExternalSubtitles: List<ExternalSubtitle> = emptyList()
    private var lastIsLive: Boolean = false
    private var lastUsedMimeType: String? = null
    private var retriedMimeFlip: Boolean = false
    private var retriedWithoutExternalSubs: Boolean = false
    private var retriedDirectFallback: Boolean = false
    private var retriedSameStream: Boolean = false
    private var hasReachedReady: Boolean = false
    private var lastKnownPositionMs: Long = 0L
    private var pendingInitialSeekMs: Long = 0L
    private var initialSeekApplied: Boolean = false
    private var wasPlayingBeforeBackground: Boolean = false
    private var currentOpenToken: Long = 0L

    init {

        val renderersFactory = object : DefaultRenderersFactory(context.applicationContext) {
            override fun getCodecAdapterFactory(): MediaCodecAdapter.Factory {
                val delegate = super.getCodecAdapterFactory()
                return MediaCodecAdapter.Factory { configuration ->
                    val format = configuration.format
                    val isVideoCodec = configuration.codecInfo.mimeType.startsWith("video/")
                    val containerHdr = isVideoCodec && isHdrFormat(format)
                    val containerDv = isVideoCodec && isDolbyVisionFormat(format)
                    if (containerHdr) {
                        reportDetectedHdrOnMain(
                            label = resolveHdrFormatLabel(format, null),
                            isDolbyVision = containerDv,
                        )
                    }
                    // NEVER inject MediaFormat.KEY_COLOR_TRANSFER_REQUEST here: on Qualcomm/ColorOS
                    // hardware decoders it triggers broken washed-out C2 SDR paths or falls back to
                    // laggy CPU software decoding (`c2.android.hevc.decoder`). HDR ON/OFF is handled
                    // cleanly at the display/surface layer without touching the hardware decoder.
                    val adapter = delegate.createAdapter(configuration)
                    if (!isVideoCodec) {
                        adapter
                    } else {
                        object : MediaCodecAdapter by adapter {
                            override fun getOutputFormat(): MediaFormat {
                                val out = adapter.getOutputFormat()
                                if (isHdrMediaFormat(out)) {
                                    reportDetectedHdrOnMain(
                                        label = resolveHdrFormatLabel(format, out),
                                        isDolbyVision = containerDv || isDolbyVisionFormat(format),
                                    )
                                }
                                return out
                            }
                        }
                    }
                }
            }
        }
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
            .setEnableDecoderFallback(true)

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                if (isTvLowMem) TV_MIN_BUFFER_MS else MOBILE_MIN_BUFFER_MS,
                if (isTvLowMem) TV_MAX_BUFFER_MS else MOBILE_MAX_BUFFER_MS,
                BUFFER_FOR_PLAYBACK_MS,
                BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
            )
            .setBackBuffer(if (isTvLowMem) 5_000 else 15_000, true)
            .build()

        val defaultMediaFactory = DefaultDataSource.Factory(context.applicationContext, dataSourceFactory)
        val vaultFactory = AuvVaultDataSource.Factory(AuvOfflineVault.getOrCreate(context.applicationContext))
        val routingMediaFactory = DataSource.Factory {
            object : DataSource {
                private var active: DataSource? = null
                private val listeners = ArrayList<TransferListener>()
                override fun addTransferListener(transferListener: TransferListener) {
                    listeners.add(transferListener)
                }
                override fun open(dataSpec: DataSpec): Long {
                    val chosen = if (dataSpec.uri.scheme.equals(AuvOfflineVault.SCHEME, ignoreCase = true)) {
                        vaultFactory.createDataSource()
                    } else {
                        defaultMediaFactory.createDataSource()
                    }
                    listeners.forEach { chosen.addTransferListener(it) }
                    active = chosen
                    return chosen.open(dataSpec)
                }
                override fun read(buffer: ByteArray, offset: Int, length: Int): Int =
                    active?.read(buffer, offset, length) ?: C.RESULT_END_OF_INPUT
                override fun getUri(): Uri? = active?.uri
                override fun getResponseHeaders(): Map<String, List<String>> =
                    active?.responseHeaders ?: emptyMap()
                override fun close() {
                    active?.close()
                    active = null
                }
            }
        }

        exoPlayer = ExoPlayer.Builder(context.applicationContext, renderersFactory)
            .setMediaSourceFactory(DefaultMediaSourceFactory(routingMediaFactory))
            .setLoadControl(loadControl)
            .build()

        exoPlayer.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                if (playbackState == Player.STATE_READY) {
                    hasReachedReady = true
                    retriedSameStream = false
                    if (!initialSeekApplied && pendingInitialSeekMs > 2_000L && !lastIsLive) {
                        initialSeekApplied = true
                        val targetMs = pendingInitialSeekMs
                        pendingInitialSeekMs = 0L
                        val curPos = exoPlayer.currentPosition.coerceAtLeast(0L)
                        val dur = exoPlayer.duration
                        if (exoPlayer.isCurrentMediaItemSeekable &&
                            curPos < targetMs - 3_000L &&
                            (dur <= 0L || targetMs < dur - 2_000L)
                        ) {
                            exoPlayer.seekTo(targetMs)
                        }
                    }
                    if (_state.value.errorMessage != null) {
                        _state.value = _state.value.copy(errorMessage = null, errorOpenToken = -1L)
                    }
                }
                refreshState()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                if (isPlaying) {
                    hasReachedReady = true
                }
                refreshState()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                if (videoSize.width > 0 && videoSize.height > 0) {
                    hasReachedReady = true
                }
                val fmt = exoPlayer.videoFormat
                val hdrNow = _state.value.isHdrVideo || detectedHdrSource || isHdrFormat(fmt)
                val dvNow = _state.value.isDolbyVision || detectedDolbyVision || isDolbyVisionFormat(fmt)
                if (hdrNow) detectedHdrSource = true
                if (dvNow) detectedDolbyVision = true
                _state.value = _state.value.copy(
                    videoWidth = videoSize.width,
                    videoHeight = videoSize.height,
                    isHdrVideo = hdrNow,
                    isDolbyVision = dvNow,
                    hdrFormatLabel = _state.value.hdrFormatLabel ?: if (hdrNow) resolveHdrFormatLabel(fmt, null) else null,
                )
            }

            override fun onTracksChanged(tracks: Tracks) {
                parseTracks(tracks)
            }

            override fun onPlayerError(error: PlaybackException) {
                val currentUrl = lastOpenUrl
                val httpStatus = extractHttpStatusCode(error)
                Log.w(
                    TAG,
                    "onPlayerError code=${error.errorCode} http=$httpStatus mime=$lastUsedMimeType " +
                        "ready=$hasReachedReady fallbackDone=$retriedDirectFallback url=${currentUrl?.take(180)} " +
                        "cause=${error.cause?.message ?: error.localizedMessage}",
                )
                val resumePos = if (lastIsLive) {
                    0L
                } else {
                    maxOf(exoPlayer.currentPosition.coerceAtLeast(0L), lastKnownPositionMs)
                }

                // 1) If an external subtitle URI failed to load during startup, immediately retry
                //    the main video stream without external subtitles so playback is never blocked.
                if (currentUrl != null && !hasReachedReady && !retriedWithoutExternalSubs && lastExternalSubtitles.isNotEmpty()) {
                    retriedWithoutExternalSubs = true
                    lastExternalSubtitles = emptyList()
                    prepareMediaItem(currentUrl, resumePos, lastUsedMimeType)
                    return
                }

                // 2) If stream already played cleanly (or hit a hardware decoder / Surface loss error
                //    after background-to-foreground switch), retry the EXACT SAME URL and MIME type
                //    at the preserved playback position — NEVER flip a working HLS MIME type to null.
                if (currentUrl != null && shouldRetrySameStreamOnError(hasReachedReady, retriedSameStream, error.errorCode)) {
                    retriedSameStream = true
                    prepareMediaItem(currentUrl, resumePos, lastUsedMimeType)
                    return
                }

                // 2) Only attempt MIME flip during initial startup before the stream has ever played.
                if (currentUrl != null && !hasReachedReady && !retriedMimeFlip && isFormatOrSourceError(error)) {
                    retriedMimeFlip = true
                    val flippedMime = if (lastUsedMimeType == MimeTypes.APPLICATION_M3U8) {
                        null
                    } else {
                        MimeTypes.APPLICATION_M3U8
                    }
                    prepareMediaItem(currentUrl, resumePos, flippedMime)
                    return
                }

                // 3) Fallback to direct upstream URL if local proxy failed.
                val direct = lastFallbackDirectUrl
                if (!direct.isNullOrBlank() && !retriedDirectFallback && direct != currentUrl) {
                    retriedDirectFallback = true
                    retriedMimeFlip = false
                    retriedSameStream = false
                    lastOpenUrl = direct
                    applyDirectHeaders(
                        ua = lastDirectUa,
                        referer = lastDirectReferer,
                        origin = lastDirectOrigin,
                        cookie = lastDirectCookie,
                        extra = lastExtraHeaders,
                    )
                    val directMime = inferMimeType(direct, lastIsLive)
                    prepareMediaItem(direct, resumePos, directMime)
                    return
                }

                _state.value = _state.value.copy(
                    isPlaying = false,
                    isBuffering = false,
                    errorMessage = formatFriendlyError(
                        errorCode = error.errorCode,
                        localizedMessage = error.localizedMessage,
                        isLive = lastIsLive,
                        httpStatusCode = httpStatus,
                    ),
                    errorOpenToken = currentOpenToken,
                )
            }
        })
    }

    private fun extractHttpStatusCode(error: PlaybackException): Int? {
        var cur: Throwable? = error.cause
        var depth = 0
        while (cur != null && depth < 6) {
            if (cur is HttpDataSource.InvalidResponseCodeException) {
                return cur.responseCode
            }
            cur = cur.cause
            depth++
        }
        return null
    }

    private fun extractTargetUrl(url: String): String {
        return runCatching {
            val uri = Uri.parse(url)
            if (uri.path?.contains("/api/proxy") == true) {
                uri.getQueryParameter("url")?.takeIf { it.isNotBlank() } ?: url
            } else {
                url
            }
        }.getOrDefault(url)
    }

    private fun isLocalProxyEndpoint(url: String): Boolean {
        return runCatching {
            Uri.parse(url).path?.contains("/api/proxy") == true
        }.getOrDefault(false)
    }

    private fun applyDirectHeaders(
        ua: String?,
        referer: String?,
        origin: String? = null,
        cookie: String? = null,
        extra: Map<String, String> = emptyMap(),
    ) {
        val props = LinkedHashMap<String, String>()
        props["Accept"] = "*/*"
        for ((k, v) in extra) {
            if (k.isBlank() || v.isBlank()) continue
            if (k.equals("User-Agent", ignoreCase = true) || k.startsWith("X-Auv-", ignoreCase = true)) {
                continue
            }
            props[k] = v
        }
        if (!referer.isNullOrBlank()) {
            props["Referer"] = referer
        }
        if (!origin.isNullOrBlank()) {
            props["Origin"] = origin
        }
        if (!cookie.isNullOrBlank()) {
            props["Cookie"] = cookie
        }
        val effectiveUa = ua?.takeIf { it.isNotBlank() }
            ?: extra.entries.firstOrNull { it.key.equals("User-Agent", ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }
            ?: "okhttp/3.15"
        dataSourceFactory.setUserAgent(effectiveUa)
        dataSourceFactory.setDefaultRequestProperties(props)
    }

    private fun applyProxyHeaders(extra: Map<String, String>) {
        val props = LinkedHashMap<String, String>()
        props["Accept"] = "*/*"
        val passthrough = LinkedHashMap<String, String>()
        for ((k, v) in extra) {
            if (k.isBlank() || v.isBlank()) continue
            if (k.equals("User-Agent", ignoreCase = true) ||
                k.equals("Referer", ignoreCase = true) ||
                k.equals("Origin", ignoreCase = true) ||
                k.equals("Cookie", ignoreCase = true) ||
                k.startsWith("X-Auv-", ignoreCase = true)
            ) {
                continue
            }
            passthrough[k] = v
        }
        if (passthrough.isNotEmpty()) {
            val obj = JSONObject()
            for ((k, v) in passthrough) obj.put(k, v)
            props["X-TVBox-Extra-Headers"] = obj.toString()
        }
        dataSourceFactory.setUserAgent("okhttp/3.15")
        dataSourceFactory.setDefaultRequestProperties(props)
    }

    private fun inferMimeType(url: String, isLive: Boolean): String? {
        val target = extractTargetUrl(url).lowercase()
        val pathPart = target.substringBefore('?').substringBefore('#')
        return when {
            pathPart.endsWith(".mp4") || pathPart.endsWith(".mkv") || pathPart.endsWith(".webm") || pathPart.endsWith(".mov") ->
                null
            pathPart.endsWith(".m3u8") || target.contains(".m3u8") || target.contains("/hls/") ->
                MimeTypes.APPLICATION_M3U8
            pathPart.endsWith(".mpd") || target.contains(".mpd") ->
                MimeTypes.APPLICATION_MPD
            pathPart.endsWith(".flv") || target.contains(".flv") ->
                "video/x-flv"
            pathPart.endsWith(".ts") && !target.contains(".m3u8") ->
                MimeTypes.VIDEO_MP2T
            target.contains("m3u8") ->
                MimeTypes.APPLICATION_M3U8
            else -> null
        }
    }

    private fun isFormatOrSourceError(error: PlaybackException): Boolean {
        return error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED ||
            error.errorCode == PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED ||
            error.errorCode == PlaybackException.ERROR_CODE_IO_UNSPECIFIED ||
            error.localizedMessage?.contains("Source error", ignoreCase = true) == true
    }

    private fun prepareMediaItem(
        url: String,
        startPositionMs: Long,
        mimeType: String?,
        autoPlay: Boolean = true,
    ) {
        lastUsedMimeType = mimeType
        val seekMs = if (!lastIsLive && startPositionMs > 2_000L) startPositionMs else 0L
        pendingInitialSeekMs = seekMs
        initialSeekApplied = false
        val builder = MediaItem.Builder().setUri(Uri.parse(url))
        if (!mimeType.isNullOrBlank()) {
            builder.setMimeType(mimeType)
        }
        if (lastExternalSubtitles.isNotEmpty()) {
            val subConfigs = lastExternalSubtitles.mapIndexedNotNull { idx, sub ->
                val subUrl = sub.url.trim()
                if (subUrl.isEmpty()) return@mapIndexedNotNull null
                val subMime = resolveSubtitleMimeType(sub.format, subUrl, sub.name)
                MediaItem.SubtitleConfiguration.Builder(Uri.parse(subUrl))
                    .setId("$EXTERNAL_SUB_ID_PREFIX$idx")
                    .setMimeType(subMime)
                    .setLanguage(sub.lang?.takeIf { it.isNotBlank() })
                    .setLabel(formatExternalSubtitleLabel(sub, idx))
                    .setSelectionFlags(if (idx == 0) C.SELECTION_FLAG_DEFAULT else 0)
                    .build()
            }
            if (subConfigs.isNotEmpty()) {
                builder.setSubtitleConfigurations(subConfigs)
            }
        }
        // Pass startPositionMs BEFORE prepare() so HLS/progressive sources jump directly to the
        // target segment without buffering from 00:00 first.
        if (seekMs > 0L) {
            exoPlayer.setMediaItem(builder.build(), seekMs)
        } else {
            exoPlayer.setMediaItem(builder.build())
        }
        exoPlayer.prepare()
        exoPlayer.playWhenReady = autoPlay
    }

    /**
     * Synchronously invalidates any pending error from a previous channel/episode before
     * async stream resolution begins, preventing stale errors from triggering line failover
     * on the newly selected channel.
     */
    fun prepareForSwitch(): Long {
        val nextToken = ++currentOpenToken
        detectedHdrSource = false
        detectedDolbyVision = false
        _state.value = _state.value.copy(
            errorMessage = null,
            errorOpenToken = -1L,
            openToken = nextToken,
            isBuffering = true,
            isHdrVideo = false,
            isDolbyVision = false,
            hdrFormatLabel = null,
        )
        return nextToken
    }

    fun open(
        url: String,
        startPositionMs: Long = 0L,
        isLive: Boolean = false,
        fallbackDirectUrl: String? = null,
        ua: String? = null,
        referer: String? = null,
        headers: Map<String, String> = emptyMap(),
        externalSubtitles: List<ExternalSubtitle> = emptyList(),
        mimeTypeOverride: String? = null,
    ): Long {
        val token = ++currentOpenToken
        _state.value = _state.value.copy(
            errorMessage = null,
            errorOpenToken = -1L,
            openToken = token,
            isBuffering = true,
            audioTracks = emptyList(),
            subtitleTracks = emptyList(),
            subtitlesDisabled = false,
        )
        val isVaultOffline = url.startsWith("${AuvOfflineVault.SCHEME}://", ignoreCase = true)
        val proxyParams = if (isVaultOffline) ProxyUrlMetadata() else extractProxyMetadata(url)
        val isCloudProxy = proxyParams.isCloud
        val effectiveFallback = if (isVaultOffline) {
            null
        } else {
            fallbackDirectUrl?.takeIf { it.isNotBlank() }
                ?: proxyParams.targetUrl?.takeIf { !isCloudProxy && it != url }
        }
        val effectiveUa = ua?.takeIf { it.isNotBlank() }
            ?: headers.entries.firstOrNull { it.key.equals("User-Agent", ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }
            ?: proxyParams.ua
        val effectiveReferer = referer?.takeIf { it.isNotBlank() }
            ?: headers.entries.firstOrNull { it.key.equals("Referer", ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }
            ?: proxyParams.referer
        val effectiveOrigin = headers.entries.firstOrNull { it.key.equals("Origin", ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }
            ?: proxyParams.origin
        val effectiveCookie = headers.entries.firstOrNull { it.key.equals("Cookie", ignoreCase = true) }?.value?.takeIf { it.isNotBlank() }
            ?: proxyParams.cookie

        lastOpenUrl = url
        lastFallbackDirectUrl = effectiveFallback
        lastDirectUa = effectiveUa
        lastDirectReferer = effectiveReferer
        lastDirectOrigin = effectiveOrigin
        lastDirectCookie = effectiveCookie
        lastExtraHeaders = if (proxyParams.extraHeaders.isEmpty()) {
            headers
        } else {
            LinkedHashMap<String, String>(proxyParams.extraHeaders.size + headers.size).apply {
                putAll(proxyParams.extraHeaders)
                putAll(headers)
            }
        }
        lastExternalSubtitles = externalSubtitles.filter { it.url.isNotBlank() }
        lastIsLive = isLive
        retriedMimeFlip = false
        retriedWithoutExternalSubs = false
        retriedDirectFallback = false
        retriedSameStream = false
        hasReachedReady = false
        lastKnownPositionMs = startPositionMs.coerceAtLeast(0L)
        wasPlayingBeforeBackground = false
        // Reset per-media track overrides & HDR detection so previous video's state never leaks.
        detectedHdrSource = false
        detectedDolbyVision = false
        exoPlayer.trackSelectionParameters = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .build()
        _state.value = _state.value.copy(
            videoWidth = 0,
            videoHeight = 0,
            isHdrVideo = false,
            isDolbyVision = false,
            hdrFormatLabel = null,
        )
        if (!isVaultOffline) {
            if (isLocalProxyEndpoint(url)) {
                applyProxyHeaders(headers)
            } else {
                applyDirectHeaders(effectiveUa, effectiveReferer, effectiveOrigin, effectiveCookie, headers)
            }
        }
        val mimeType = mimeTypeOverride?.takeIf { it.isNotBlank() } ?: inferMimeType(url, isLive)
        Log.i(TAG, "open(isLive=$isLive, mime=$mimeType, extSubs=${lastExternalSubtitles.size}, url=${url.take(180)})")
        prepareMediaItem(url, startPositionMs, mimeType)
        return token
    }

    /**
     * Cleanly pauses/stops playback when the host Activity moves to background (unless in PiP),
     * preventing audio leak, halting background ExoPlayer/proxy segment retries (which otherwise
     * trigger third-party spider network errors when the OS freezes background sockets), and
     * avoiding MediaCodec Surface-loss errors on resume.
     */
    fun onAppBackgrounded(inPictureInPicture: Boolean = false) {
        if (inPictureInPicture) return
        val curPos = exoPlayer.currentPosition.coerceAtLeast(0L)
        if (!lastIsLive && curPos > 0L) {
            lastKnownPositionMs = curPos
        }
        wasPlayingBeforeBackground = exoPlayer.playWhenReady || exoPlayer.isPlaying
        val isOfflineVault = lastOpenUrl?.startsWith("auvcache://") == true
        if (exoPlayer.isPlaying || exoPlayer.playWhenReady) {
            exoPlayer.pause()
        }
        if (!isOfflineVault && lastOpenUrl != null && exoPlayer.playbackState != Player.STATE_IDLE) {
            // Tear down active network sockets & stop DefaultLoadControl background buffering/retries;
            // onAppForegrounded() seamlessly re-prepares right at lastKnownPositionMs.
            exoPlayer.stop()
        }
        refreshState()
    }

    /**
     * Seamlessly restores playback when returning to foreground. If the OS tore down sockets
     * or the video decoder while backgrounded, re-prepares the same URL & MIME type right at
     * the saved position instead of failing with a format error.
     */
    fun onAppForegrounded() {
        val url = lastOpenUrl ?: return
        val shouldResume = wasPlayingBeforeBackground
        wasPlayingBeforeBackground = false
        val needsRecover = exoPlayer.playbackState == Player.STATE_IDLE ||
            exoPlayer.playerError != null ||
            _state.value.errorMessage != null
        if (needsRecover) {
            val resumePos = if (lastIsLive) 0L else lastKnownPositionMs
            retriedSameStream = false
            _state.value = _state.value.copy(
                errorMessage = null,
                errorOpenToken = -1L,
                isBuffering = shouldResume,
            )
            prepareMediaItem(url, resumePos, lastUsedMimeType, autoPlay = shouldResume)
        } else if (shouldResume) {
            exoPlayer.play()
        }
        refreshState()
    }

    fun togglePlayPause() {
        if (exoPlayer.isPlaying) {
            exoPlayer.pause()
        } else {
            exoPlayer.play()
        }
    }

    fun seekTo(positionMs: Long) {
        val clamped = positionMs.coerceAtLeast(0L)
        exoPlayer.seekTo(clamped)
        refreshState()
    }

    fun seekBy(deltaMs: Long) {
        val target = (exoPlayer.currentPosition + deltaMs).coerceAtLeast(0L)
        exoPlayer.seekTo(target)
        refreshState()
    }

    fun setSpeed(speed: Float) {
        exoPlayer.playbackParameters = PlaybackParameters(speed)
        _state.value = _state.value.copy(speed = speed)
    }

    private fun reportDetectedHdrOnMain(label: String?, isDolbyVision: Boolean) {
        val tokenAtDetection = currentOpenToken
        detectedHdrSource = true
        if (isDolbyVision) detectedDolbyVision = true
        mainHandler.post {
            if (released || currentOpenToken != tokenAtDetection) return@post
            val cur = _state.value
            val nextLabel = label?.takeIf { it.isNotBlank() } ?: cur.hdrFormatLabel ?: "HDR"
            val nextDv = cur.isDolbyVision || isDolbyVision
            if (!cur.isHdrVideo || cur.isDolbyVision != nextDv || cur.hdrFormatLabel != nextLabel) {
                _state.value = cur.copy(
                    isHdrVideo = true,
                    isDolbyVision = nextDv,
                    hdrFormatLabel = nextLabel,
                )
            }
        }
    }

    /**
     * Toggles HDR ON/OFF instantaneously at the display/surface layer without restarting or
     * downgrading the hardware MediaCodec video decoder (zero lag, zero washed-out grey).
     */
    fun setHdrEnabled(enabled: Boolean) {
        hdrEnabledFlag = enabled
        _state.value = _state.value.copy(hdrEnabled = enabled)
    }

    fun selectTrack(trackType: Int, option: TrackOption) {
        val groups = exoPlayer.currentTracks.groups
        val group = groups.getOrNull(option.groupIndex) ?: return
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(trackType, false)
            .clearOverridesOfType(trackType)
            .addOverride(TrackSelectionOverride(group.mediaTrackGroup, option.trackIndex))
        exoPlayer.trackSelectionParameters = builder.build()
        if (trackType == C.TRACK_TYPE_TEXT) {
            _state.value = _state.value.copy(subtitlesDisabled = false)
        }
        parseTracks(exoPlayer.currentTracks)
    }

    fun disableSubtitles() {
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
        exoPlayer.trackSelectionParameters = builder.build()
        _state.value = _state.value.copy(
            subtitlesDisabled = true,
            subtitleTracks = _state.value.subtitleTracks.map { it.copy(selected = false) },
        )
    }

    fun addExternalSubtitle(subtitle: ExternalSubtitle) {
        val cleanUrl = subtitle.url.trim()
        if (cleanUrl.isEmpty()) return
        val url = lastOpenUrl ?: return
        val resumePos = if (lastIsLive) 0L else exoPlayer.currentPosition.coerceAtLeast(lastKnownPositionMs)
        val wasPlaying = exoPlayer.playWhenReady || exoPlayer.isPlaying
        val existingIdx = lastExternalSubtitles.indexOfFirst { it.url == cleanUrl }
        if (existingIdx < 0) {
            lastExternalSubtitles = listOf(subtitle) + lastExternalSubtitles
        }
        retriedWithoutExternalSubs = false
        exoPlayer.trackSelectionParameters = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .build()
        prepareMediaItem(url, resumePos, lastUsedMimeType, autoPlay = wasPlaying)
    }

    fun pollProgress() {
        refreshState()
    }

    fun stop() {
        exoPlayer.stop()
        exoPlayer.clearMediaItems()
    }

    fun release() {
        released = true
        exoPlayer.release()
    }

    private fun refreshState() {
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        val pos = exoPlayer.currentPosition.coerceAtLeast(0L)
        if (!lastIsLive && pos > 0L) {
            lastKnownPositionMs = pos
        }
        val fmt = exoPlayer.videoFormat
        val hdrNow = _state.value.isHdrVideo || detectedHdrSource || isHdrFormat(fmt)
        val dvNow = _state.value.isDolbyVision || detectedDolbyVision || isDolbyVisionFormat(fmt)
        if (hdrNow) detectedHdrSource = true
        if (dvNow) detectedDolbyVision = true
        _state.value = _state.value.copy(
            isPlaying = exoPlayer.isPlaying,
            isBuffering = exoPlayer.playbackState == Player.STATE_BUFFERING,
            positionMs = pos,
            durationMs = dur,
            bufferedMs = exoPlayer.bufferedPosition.coerceAtLeast(0L),
            isHdrVideo = hdrNow,
            isDolbyVision = dvNow,
            hdrEnabled = hdrEnabledFlag,
            hdrFormatLabel = _state.value.hdrFormatLabel ?: if (hdrNow) resolveHdrFormatLabel(fmt, null) else null,
        )
    }

    private fun parseTracks(tracks: Tracks) {
        val audio = mutableListOf<TrackOption>()
        val subs = mutableListOf<TrackOption>()
        val subsDisabled = exoPlayer.trackSelectionParameters.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)
        tracks.groups.forEachIndexed { gIdx, group ->
            val type = group.type
            if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) return@forEachIndexed
            for (tIdx in 0 until group.length) {
                val fmt = group.getTrackFormat(tIdx)
                val isExternal = type == C.TRACK_TYPE_TEXT &&
                    fmt.id?.startsWith(EXTERNAL_SUB_ID_PREFIX) == true
                val label = if (type == C.TRACK_TYPE_AUDIO) {
                    formatAudioTrackLabel(
                        rawLabel = fmt.label,
                        rawLang = fmt.language,
                        sampleMimeType = fmt.sampleMimeType,
                        channelCount = fmt.channelCount,
                        index = audio.size,
                    )
                } else {
                    formatSubtitleTrackLabel(
                        rawLabel = fmt.label,
                        rawLang = fmt.language,
                        sampleMimeType = fmt.sampleMimeType,
                        isExternal = isExternal,
                        index = subs.size,
                    )
                }
                val selected = if (type == C.TRACK_TYPE_TEXT && subsDisabled) {
                    false
                } else {
                    group.isTrackSelected(tIdx)
                }
                val opt = TrackOption(
                    groupIndex = gIdx,
                    trackIndex = tIdx,
                    label = label,
                    selected = selected,
                    isExternal = isExternal,
                )
                if (type == C.TRACK_TYPE_AUDIO) audio.add(opt) else subs.add(opt)
            }
        }
        val fmt = exoPlayer.videoFormat
        val hdrTrackDetected = _state.value.isHdrVideo ||
            detectedHdrSource ||
            hasSelectedHdrVideoTrack(tracks) ||
            isHdrFormat(fmt)
        val dvDetected = _state.value.isDolbyVision ||
            detectedDolbyVision ||
            isDolbyVisionFormat(fmt)
        if (hdrTrackDetected) detectedHdrSource = true
        if (dvDetected) detectedDolbyVision = true
        _state.value = _state.value.copy(
            audioTracks = audio,
            subtitleTracks = subs,
            subtitlesDisabled = subsDisabled,
            isHdrVideo = hdrTrackDetected,
            isDolbyVision = dvDetected,
            hdrFormatLabel = _state.value.hdrFormatLabel ?: if (hdrTrackDetected) resolveHdrFormatLabel(fmt, null) else null,
        )
    }

    companion object {
        private const val TAG = "AuvMediaPlayer"
        internal const val EXTERNAL_SUB_ID_PREFIX = "auv-ext-sub:"

        // Fast-start buffer policy: begin rendering frame 1 as soon as 500ms of media is queued
        // (cutting initial 4K HDR netdisk bytes needed before exiting "缓冲中" by 3x) while keeping
        // deep 20s–90s background lookahead fed continuously by local Rust `auv-proxy`.
        internal const val MOBILE_MIN_BUFFER_MS = 20_000
        internal const val MOBILE_MAX_BUFFER_MS = 90_000
        internal const val TV_MIN_BUFFER_MS = 12_000
        internal const val TV_MAX_BUFFER_MS = 45_000
        internal const val BUFFER_FOR_PLAYBACK_MS = 500
        internal const val BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS = 1_200

        fun isDolbyVisionFormat(format: Format?): Boolean {
            if (format == null) return false
            val mime = format.sampleMimeType?.lowercase().orEmpty()
            if (mime == MimeTypes.VIDEO_DOLBY_VISION) return true
            val codecs = format.codecs?.lowercase().orEmpty()
            return codecs.startsWith("dvhe") ||
                codecs.startsWith("dvh1") ||
                codecs.startsWith("dvav") ||
                codecs.startsWith("dav1")
        }

        /**
         * Strictly checks whether a Media3 video [Format] is genuinely HDR (Dolby Vision,
         * SMPTE ST 2084 / PQ, or ARIB STD-B67 / HLG). Never treats `hdrStaticInfo` alone as HDR
         * because OEM/container metadata can attach empty static blocks onto plain SDR streams.
         */
        fun isHdrFormat(format: Format?): Boolean {
            if (format == null) return false
            if (isDolbyVisionFormat(format)) return true
            val transfer = format.colorInfo?.colorTransfer ?: Format.NO_VALUE
            return transfer == C.COLOR_TRANSFER_ST2084 || transfer == C.COLOR_TRANSFER_HLG
        }

        /**
         * Strictly checks hardware [MediaCodec.getOutputFormat] for PQ (`ST2084`) or `HLG`
         * color transfer. NEVER checks `KEY_HDR_STATIC_INFO` / `KEY_HDR10_PLUS_INFO` because
         * Qualcomm/MediaTek decoders frequently attach default/zero static-info keys to SDR videos.
         */
        internal fun isHdrMediaFormat(mediaFormat: MediaFormat?): Boolean {
            if (mediaFormat == null) return false
            val transfer = runCatching {
                if (mediaFormat.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) {
                    mediaFormat.getInteger(MediaFormat.KEY_COLOR_TRANSFER)
                } else {
                    0
                }
            }.getOrDefault(0)
            return transfer == MediaFormat.COLOR_TRANSFER_ST2084 ||
                transfer == MediaFormat.COLOR_TRANSFER_HLG
        }

        fun resolveHdrFormatLabel(format: Format?, mediaFormat: MediaFormat? = null): String? {
            if (isDolbyVisionFormat(format)) {
                return "杜比视界"
            }
            val containerTransfer = format?.colorInfo?.colorTransfer ?: Format.NO_VALUE
            if (containerTransfer == C.COLOR_TRANSFER_HLG) return "HLG"
            if (containerTransfer == C.COLOR_TRANSFER_ST2084) return "HDR"
            if (mediaFormat != null) {
                val transfer = runCatching {
                    if (mediaFormat.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) {
                        mediaFormat.getInteger(MediaFormat.KEY_COLOR_TRANSFER)
                    } else {
                        0
                    }
                }.getOrDefault(0)
                if (transfer == MediaFormat.COLOR_TRANSFER_HLG) return "HLG"
                if (transfer == MediaFormat.COLOR_TRANSFER_ST2084) return "HDR"
            }
            return null
        }

        internal fun hasSelectedHdrVideoTrack(tracks: Tracks): Boolean {
            for (group in tracks.groups) {
                if (group.type != C.TRACK_TYPE_VIDEO) continue
                for (i in 0 until group.length) {
                    if (group.isTrackSelected(i) && isHdrFormat(group.getTrackFormat(i))) {
                        return true
                    }
                }
            }
            return false
        }

        internal fun resolveSubtitleMimeType(format: String?, url: String, name: String): String {
            val fmt = format?.trim()?.lowercase().orEmpty()
            val combined = "$fmt ${name.lowercase()} ${url.substringBefore('?').substringBefore('#').lowercase()}"
            return when {
                combined.contains("vtt") || combined.contains(".vtt") -> MimeTypes.TEXT_VTT
                combined.contains("ass") || combined.contains("ssa") || combined.contains(".ass") || combined.contains(".ssa") -> MimeTypes.TEXT_SSA
                combined.contains("ttml") || combined.contains(".ttml") -> MimeTypes.APPLICATION_TTML
                else -> MimeTypes.APPLICATION_SUBRIP
            }
        }

        internal fun formatExternalSubtitleLabel(sub: ExternalSubtitle, index: Int): String {
            val clean = sub.name.trim()
            val base = clean.ifEmpty {
                friendlyLanguageLabel(sub.lang) ?: "字幕 ${index + 1}"
            }
            return if (base.startsWith("外挂")) base else "外挂 · $base"
        }

        internal fun friendlyLanguageLabel(rawLang: String?): String? {
            val code = rawLang?.trim()?.lowercase()?.replace('_', '-').orEmpty()
            if (code.isEmpty() || code == "und" || code == "unknown") return null
            return when {
                code == "zh-hans" || code == "zh-cn" || code == "chs" || code == "cmn" -> "简体中文"
                code == "zh-hant" || code == "zh-tw" || code == "zh-hk" || code == "cht" -> "繁体中文"
                code == "yue" || code == "zh-yue" -> "粤语"
                code == "zh" || code == "chi" || code == "zho" -> "中文"
                code == "en" || code == "eng" || code.startsWith("en-") -> "英语"
                code == "ja" || code == "jpn" -> "日语"
                code == "ko" || code == "kor" -> "韩语"
                code == "fr" || code == "fra" || code == "fre" -> "法语"
                code == "de" || code == "deu" || code == "ger" -> "德语"
                code == "es" || code == "spa" -> "西班牙语"
                code == "ru" || code == "rus" -> "俄语"
                else -> code.uppercase()
            }
        }

        internal fun formatAudioTrackLabel(
            rawLabel: String?,
            rawLang: String?,
            sampleMimeType: String?,
            channelCount: Int,
            index: Int,
        ): String {
            val labelClean = rawLabel?.trim()?.takeIf { it.isNotEmpty() && !it.equals("und", ignoreCase = true) }
            val langNice = friendlyLanguageLabel(rawLang)
            val base = when {
                labelClean != null && langNice != null && !labelClean.contains(langNice, ignoreCase = true) ->
                    "$labelClean ($langNice)"
                labelClean != null -> labelClean
                langNice != null -> langNice
                else -> "音轨 ${index + 1}"
            }
            val meta = mutableListOf<String>()
            val codec = when (sampleMimeType?.lowercase()) {
                MimeTypes.AUDIO_AAC -> "AAC"
                MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> "EAC3"
                MimeTypes.AUDIO_AC3 -> "AC3"
                MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_DTS_X -> "DTS"
                MimeTypes.AUDIO_TRUEHD -> "TrueHD"
                MimeTypes.AUDIO_FLAC -> "FLAC"
                MimeTypes.AUDIO_OPUS -> "Opus"
                MimeTypes.AUDIO_MPEG -> "MP3"
                else -> null
            }
            if (codec != null) meta.add(codec)
            when {
                channelCount >= 8 -> meta.add("7.1")
                channelCount >= 6 -> meta.add("5.1")
                channelCount == 2 -> meta.add("立体声")
            }
            return if (meta.isNotEmpty()) "$base · ${meta.joinToString(" ")}" else base
        }

        internal fun formatSubtitleTrackLabel(
            rawLabel: String?,
            rawLang: String?,
            sampleMimeType: String?,
            isExternal: Boolean,
            index: Int,
        ): String {
            val labelClean = rawLabel?.trim()?.takeIf { it.isNotEmpty() && !it.equals("und", ignoreCase = true) }
            val langNice = friendlyLanguageLabel(rawLang)
            val base = when {
                labelClean != null -> labelClean
                langNice != null -> langNice
                else -> "字幕 ${index + 1}"
            }
            val prefixed = if (isExternal && !base.startsWith("外挂")) "外挂 · $base" else base
            val fmtTag = when (sampleMimeType?.lowercase()) {
                MimeTypes.TEXT_SSA -> "ASS"
                MimeTypes.TEXT_VTT -> "VTT"
                MimeTypes.APPLICATION_SUBRIP -> "SRT"
                MimeTypes.APPLICATION_PGS -> "PGS"
                MimeTypes.APPLICATION_DVBSUBS -> "DVB"
                else -> null
            }
            return if (fmtTag != null && !prefixed.contains(fmtTag, ignoreCase = true)) {
                "$prefixed ($fmtTag)"
            } else {
                prefixed
            }
        }

        internal data class ProxyUrlMetadata(
            val targetUrl: String? = null,
            val ua: String? = null,
            val referer: String? = null,
            val origin: String? = null,
            val cookie: String? = null,
            val extraHeaders: Map<String, String> = emptyMap(),
            val isCloud: Boolean = false,
        )

        internal fun extractProxyMetadata(url: String): ProxyUrlMetadata {
            return runCatching {
                val parsed = java.net.URI(url)
                if (parsed.path?.contains("/api/proxy") != true) return ProxyUrlMetadata()
                val query = parsed.rawQuery ?: return ProxyUrlMetadata()
                val params = AndroidDexSpiderHost.parseQueryParams(query)
                val extra = LinkedHashMap<String, String>()
                params["eh"]?.takeIf { it.isNotBlank() }?.let { rawEh ->
                    runCatching {
                        val parsedJson = Json.parseToJsonElement(rawEh) as? JsonObject ?: return@runCatching
                        for ((rawK, rawV) in parsedJson) {
                            val k = rawK.trim()
                            val v = (rawV as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                            if (k.isNotEmpty() && v.isNotEmpty() && !k.startsWith("X-Auv-", ignoreCase = true)) {
                                extra[k] = v
                            }
                        }
                    }
                }
                ProxyUrlMetadata(
                    targetUrl = params["url"]?.takeIf { it.isNotBlank() },
                    ua = params["ua"]?.takeIf { it.isNotBlank() },
                    referer = params["referer"]?.takeIf { it.isNotBlank() },
                    origin = params["origin"]?.takeIf { it.isNotBlank() },
                    cookie = params["cookie"]?.takeIf { it.isNotBlank() },
                    extraHeaders = extra,
                    isCloud = params["cloud"] == "1",
                )
            }.getOrDefault(ProxyUrlMetadata())
        }

        fun formatFriendlyError(
            errorCode: Int,
            localizedMessage: String?,
            isLive: Boolean,
            httpStatusCode: Int? = null,
        ): String {
            return when (errorCode) {
                PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
                    "网络连接超时，请重试或切换线路"
                PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS -> {
                    val subject = if (isLive) "当前直播频道" else "当前线路"
                    when (httpStatusCode) {
                        401, 403 -> "${subject}暂时无法播放或链接已过期，请切换其他线路"
                        404, 410 -> "${subject}资源已失效或已下架，请切换其他线路"
                        429 -> "${subject}当前观看人数较多，请稍后重试或切换其他线路"
                        in 500..599 -> "${subject}片源服务器开小差了，请稍后重试或切换其他线路"
                        null -> "${subject}暂时无法播放，请切换其他线路"
                        else -> "${subject}暂时无法播放，请切换其他线路"
                    }
                }
                PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
                PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
                PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
                PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED ->
                    if (isLive) "当前直播画面暂时无法加载，请切换其他线路" else "当前视频暂时无法加载，请切换其他线路"
                PlaybackException.ERROR_CODE_DECODER_INIT_FAILED,
                PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED,
                PlaybackException.ERROR_CODE_DECODING_FAILED,
                PlaybackException.ERROR_CODE_DECODING_FORMAT_UNSUPPORTED,
                PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED,
                PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED ->
                    "视频画面加载失败，请重试或切换其他线路"
                else -> {
                    val raw = localizedMessage.orEmpty()
                    if (raw.isBlank() || raw.contains("Source error", ignoreCase = true)) {
                        "当前线路无法播放，请切换其他线路重试"
                    } else {
                        NetdiskSyncErrorFormatter.humanizePlaybackError(raw, "当前线路无法播放，请切换其他线路重试")
                    }
                }
            }
        }

        fun isDecoderOrSurfaceError(errorCode: Int): Boolean {
            return errorCode == PlaybackException.ERROR_CODE_DECODER_INIT_FAILED ||
                errorCode == PlaybackException.ERROR_CODE_DECODER_QUERY_FAILED ||
                errorCode == PlaybackException.ERROR_CODE_DECODING_FAILED ||
                errorCode == PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSOR_INIT_FAILED ||
                errorCode == PlaybackException.ERROR_CODE_VIDEO_FRAME_PROCESSING_FAILED
        }

        fun shouldRetrySameStreamOnError(
            hasReachedReady: Boolean,
            retriedSameStream: Boolean,
            errorCode: Int,
        ): Boolean {
            if (retriedSameStream) return false
            return hasReachedReady || isDecoderOrSurfaceError(errorCode)
        }

        fun formatVideoResolutionBadge(
            width: Int,
            height: Int,
            fallbackLabel: String? = null,
        ): String? {
            if (width > 0 && height > 0) {
                val longEdge = maxOf(width, height)
                val shortEdge = minOf(width, height)
                val tier = when {
                    longEdge >= 3800 || shortEdge >= 2100 -> "4K"
                    longEdge >= 2500 || shortEdge >= 1400 -> "2K"
                    longEdge >= 1800 || shortEdge >= 1000 -> "1080P"
                    longEdge >= 1200 || shortEdge >= 700 -> "720P"
                    else -> "${shortEdge}P"
                }
                return "$tier · ${width}×${height}"
            }
            return fallbackLabel?.trim()?.takeIf { it.isNotEmpty() }
        }

        /**
         * Returns true ONLY when a line is confirmed dead (actual playback failed, or static
         * direct link explicitly returned HTTP 404/410), and NEVER when the line is actively playing.
         * Transient 2.5s probe timeouts or dynamic spider resolution errors are treated as unknown
         * rather than falsely labeling a playable source "不可用".
         */
        fun shouldShowLineUnavailable(
            probe: StreamProbeResult?,
            playbackFailed: Boolean = false,
            isPlayingNow: Boolean = false,
        ): Boolean {
            if (isPlayingNow) return false
            if (playbackFailed) return true
            if (probe == null || probe.alive) return false
            val err = probe.error.orEmpty()
            return err.contains("HTTP 404", ignoreCase = true) ||
                err.contains("HTTP 410", ignoreCase = true) ||
                err.contains("磁力", ignoreCase = true)
        }

        fun formatLinePillLabel(
            lineName: String,
            probe: StreamProbeResult?,
            isProbing: Boolean = false,
            playbackFailed: Boolean = false,
            isPlayingNow: Boolean = false,
        ): String {
            if (isPlayingNow) {
                return if (probe != null && probe.alive && probe.speedKbps > 0L && probe.speedLabel.isNotBlank()) {
                    "$lineName · ⚡ ${probe.speedLabel}"
                } else {
                    lineName
                }
            }
            if (probe != null && probe.alive && probe.speedKbps > 0L && probe.speedLabel.isNotBlank()) {
                return "$lineName · ⚡ ${probe.speedLabel}"
            }
            if (shouldShowLineUnavailable(probe, playbackFailed = playbackFailed, isPlayingNow = false)) {
                return "$lineName · 不可用"
            }
            if (probe == null && isProbing) {
                return "$lineName · 测速中"
            }
            return lineName
        }

        fun formatLineSecondaryTag(
            episodeCount: Int,
            probe: StreamProbeResult?,
            playbackFailed: Boolean = false,
            isPlayingNow: Boolean = false,
        ): String {
            if (isPlayingNow) {
                return if (probe != null && probe.alive && probe.speedKbps > 0L && probe.speedLabel.isNotBlank()) {
                    "⚡ ${probe.speedLabel} · ${episodeCount} 集"
                } else {
                    "播放中 · ${episodeCount} 集"
                }
            }
            if (probe != null && probe.alive && probe.speedKbps > 0L && probe.speedLabel.isNotBlank()) {
                return "⚡ ${probe.speedLabel} · ${episodeCount} 集"
            }
            if (shouldShowLineUnavailable(probe, playbackFailed = playbackFailed, isPlayingNow = false)) {
                return "不可用"
            }
            return "${episodeCount} 集"
        }
    }
}
