package com.auv.core

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

data class TrackOption(
    val groupIndex: Int,
    val trackIndex: Int,
    val label: String,
    val selected: Boolean,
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
    val errorMessage: String? = null,
    val audioTracks: List<TrackOption> = emptyList(),
    val subtitleTracks: List<TrackOption> = emptyList(),
)

/**
 * Native Android Media3 (ExoPlayer) engine shared by both `app-mobile` and `app-tv`.
 * Streams through local Rust `auv-proxy` (127.0.0.1) so cloud netdisks get full parallel speed
 * and custom headers (UA/Referer/Cookie) automatically.
 */
@OptIn(UnstableApi::class)
class AuvMediaPlayer(context: Context, isTvLowMem: Boolean = false) {
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    val exoPlayer: ExoPlayer

    private val _state = MutableStateFlow(PlaybackUiState())
    val state: StateFlow<PlaybackUiState> = _state.asStateFlow()

    private var lastOpenUrl: String? = null
    private var lastFallbackDirectUrl: String? = null
    private var lastIsLive: Boolean = false
    private var lastUsedMimeType: String? = null
    private var retriedMimeFlip: Boolean = false
    private var retriedDirectFallback: Boolean = false

    init {
        val dataSourceFactory = OkHttpDataSource.Factory(httpClient)
            .setUserAgent("okhttp/3.15")
            .setDefaultRequestProperties(mapOf("Accept" to "*/*"))

        val renderersFactory = DefaultRenderersFactory(context.applicationContext)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_PREFER)
            .setEnableDecoderFallback(true)

        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                if (isTvLowMem) 10_000 else 15_000,
                if (isTvLowMem) 35_000 else 60_000,
                1_500,
                3_000,
            )
            .build()

        exoPlayer = ExoPlayer.Builder(context.applicationContext, renderersFactory)
            .setMediaSourceFactory(DefaultMediaSourceFactory(dataSourceFactory))
            .setLoadControl(loadControl)
            .build()

        exoPlayer.addListener(object : Player.Listener {
            override fun onPlaybackStateChanged(playbackState: Int) {
                refreshState()
            }

            override fun onIsPlayingChanged(isPlaying: Boolean) {
                refreshState()
            }

            override fun onVideoSizeChanged(videoSize: VideoSize) {
                _state.value = _state.value.copy(
                    videoWidth = videoSize.width,
                    videoHeight = videoSize.height,
                )
            }

            override fun onTracksChanged(tracks: Tracks) {
                parseTracks(tracks)
            }

            override fun onPlayerError(error: PlaybackException) {
                val currentUrl = lastOpenUrl
                if (currentUrl != null && !retriedMimeFlip && isFormatOrSourceError(error)) {
                    retriedMimeFlip = true
                    val flippedMime = if (lastUsedMimeType == MimeTypes.APPLICATION_M3U8) {
                        null
                    } else {
                        MimeTypes.APPLICATION_M3U8
                    }
                    prepareMediaItem(currentUrl, 0L, flippedMime)
                    return
                }
                val direct = lastFallbackDirectUrl
                if (!direct.isNullOrBlank() && !retriedDirectFallback && direct != currentUrl) {
                    retriedDirectFallback = true
                    val directMime = inferMimeType(direct, lastIsLive)
                    prepareMediaItem(direct, 0L, directMime)
                    return
                }
                _state.value = _state.value.copy(
                    isPlaying = false,
                    isBuffering = false,
                    errorMessage = formatFriendlyPlaybackError(error),
                )
            }
        })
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

    private fun inferMimeType(url: String, isLive: Boolean): String? {
        val target = extractTargetUrl(url).lowercase()
        return when {
            target.contains(".m3u8") || target.contains("m3u8") || target.contains("/hls/") ->
                MimeTypes.APPLICATION_M3U8
            target.contains(".mpd") ->
                MimeTypes.APPLICATION_MPD
            target.contains(".flv") ->
                "video/x-flv"
            target.contains(".ts") && !target.contains(".m3u8") ->
                MimeTypes.VIDEO_MP2T
            isLive ->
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

    private fun formatFriendlyPlaybackError(error: PlaybackException): String {
        return when (error.errorCode) {
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT ->
                "网络连接超时，请重试或切换线路"
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS ->
                "源站拒绝访问或已失效，请切换其他线路"
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED ->
                "当前直播流格式暂不支持，请切换线路"
            else -> {
                val raw = error.localizedMessage.orEmpty()
                if (raw.isBlank() || raw.contains("Source error", ignoreCase = true)) {
                    "当前线路无法播放，请切换其他线路重试"
                } else {
                    "播放失败：$raw"
                }
            }
        }
    }

    private fun prepareMediaItem(url: String, startPositionMs: Long, mimeType: String?) {
        lastUsedMimeType = mimeType
        val builder = MediaItem.Builder().setUri(Uri.parse(url))
        if (!mimeType.isNullOrBlank()) {
            builder.setMimeType(mimeType)
        }
        exoPlayer.setMediaItem(builder.build())
        exoPlayer.prepare()
        if (startPositionMs > 2_000L) {
            exoPlayer.seekTo(startPositionMs)
        }
        exoPlayer.playWhenReady = true
    }

    fun open(
        url: String,
        startPositionMs: Long = 0L,
        isLive: Boolean = false,
        fallbackDirectUrl: String? = null,
    ) {
        _state.value = _state.value.copy(errorMessage = null, isBuffering = true)
        lastOpenUrl = url
        lastFallbackDirectUrl = fallbackDirectUrl
        lastIsLive = isLive
        retriedMimeFlip = false
        retriedDirectFallback = false
        val mimeType = inferMimeType(url, isLive)
        prepareMediaItem(url, startPositionMs, mimeType)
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

    fun selectTrack(trackType: Int, option: TrackOption) {
        val groups = exoPlayer.currentTracks.groups
        val group = groups.getOrNull(option.groupIndex) ?: return
        val builder = exoPlayer.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(trackType)
            .addOverride(TrackSelectionOverride(group.mediaTrackGroup, option.trackIndex))
        exoPlayer.trackSelectionParameters = builder.build()
    }

    fun pollProgress() {
        refreshState()
    }

    fun stop() {
        exoPlayer.stop()
        exoPlayer.clearMediaItems()
    }

    fun release() {
        exoPlayer.release()
    }

    private fun refreshState() {
        val dur = exoPlayer.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        _state.value = _state.value.copy(
            isPlaying = exoPlayer.isPlaying,
            isBuffering = exoPlayer.playbackState == Player.STATE_BUFFERING,
            positionMs = exoPlayer.currentPosition.coerceAtLeast(0L),
            durationMs = dur,
            bufferedMs = exoPlayer.bufferedPosition.coerceAtLeast(0L),
        )
    }

    private fun parseTracks(tracks: Tracks) {
        val audio = mutableListOf<TrackOption>()
        val subs = mutableListOf<TrackOption>()
        tracks.groups.forEachIndexed { gIdx, group ->
            val type = group.type
            if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) return@forEachIndexed
            for (tIdx in 0 until group.length) {
                val fmt = group.getTrackFormat(tIdx)
                val lang = fmt.language ?: ""
                val label = fmt.label ?: if (lang.isNotBlank()) lang.uppercase() else "轨道 ${tIdx + 1}"
                val opt = TrackOption(
                    groupIndex = gIdx,
                    trackIndex = tIdx,
                    label = label,
                    selected = group.isTrackSelected(tIdx),
                )
                if (type == C.TRACK_TYPE_AUDIO) audio.add(opt) else subs.add(opt)
            }
        }
        _state.value = _state.value.copy(audioTracks = audio, subtitleTracks = subs)
    }
}
