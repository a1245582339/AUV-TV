package com.auv.core

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

sealed interface ApkUpdateDownloadState {
    data object Idle : ApkUpdateDownloadState

    data class Downloading(
        val sessionId: Long,
        val version: String,
        val progress: ApkDownloadProgress,
    ) : ApkUpdateDownloadState

    data class ReadyToInstall(
        val sessionId: Long,
        val version: String,
        val apkPath: String,
        val fileProviderAuthority: String,
    ) : ApkUpdateDownloadState

    data class Failed(
        val sessionId: Long,
        val version: String,
        val message: String,
    ) : ApkUpdateDownloadState
}

internal data class PendingApkDownloadRequest(
    val sessionId: Long,
    val update: AvailableApkUpdate,
    val fileProviderAuthority: String,
)

/**
 * Process-wide APK update download coordinator backed by [ApkUpdateDownloadService].
 *
 * Guarantees:
 * - Instant, crash-free cancellation: bumping [activeSession] immediately invalidates all
 *   in-flight callbacks and updates UI state via thread-safe [StateFlow], while canceling [activeJob]
 *   aborts all active OkHttp sockets within milliseconds.
 * - Full-speed background downloads: runs inside a `dataSync` foreground service with a bounded
 *   partial wake lock so Android / OEM background network restrictions never throttle downloads to 0 KB/s.
 */
object ApkUpdateDownloadController {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val activeSession = AtomicLong(0L)
    private val activeJobRef = AtomicReference<Job?>(null)
    private val pendingRequestRef = AtomicReference<PendingApkDownloadRequest?>(null)
    private val runningServiceRef = AtomicReference<ApkUpdateDownloadService?>(null)

    private val _state = MutableStateFlow<ApkUpdateDownloadState>(ApkUpdateDownloadState.Idle)
    val state: StateFlow<ApkUpdateDownloadState> = _state.asStateFlow()

    internal fun currentSessionId(): Long = activeSession.get()

    internal fun attachService(service: ApkUpdateDownloadService) {
        runningServiceRef.set(service)
    }

    internal fun detachService(service: ApkUpdateDownloadService) {
        runningServiceRef.compareAndSet(service, null)
    }

    internal fun peekPendingRequest(sessionId: Long): PendingApkDownloadRequest? {
        val req = pendingRequestRef.get()
        return if (req != null && req.sessionId == sessionId) req else null
    }

    fun startDownload(
        context: Context,
        update: AvailableApkUpdate,
        fileProviderAuthority: String,
    ): Long {
        val appCtx = context.applicationContext
        val sid = activeSession.incrementAndGet()
        activeJobRef.getAndSet(null)?.cancel()

        val initialProgress = ApkDownloadProgress(fraction = 0f, stageLabel = "正在优选最快通道…")
        val request = PendingApkDownloadRequest(
            sessionId = sid,
            update = update,
            fileProviderAuthority = fileProviderAuthority,
        )
        pendingRequestRef.set(request)
        _state.value = ApkUpdateDownloadState.Downloading(
            sessionId = sid,
            version = update.version,
            progress = initialProgress,
        )
        clearReadyNotification(appCtx)

        val startedService = runCatching {
            val intent = Intent(appCtx, ApkUpdateDownloadService::class.java).apply {
                action = ApkUpdateDownloadService.ACTION_START
                putExtra(ApkUpdateDownloadService.EXTRA_SESSION_ID, sid)
                putExtra(ApkUpdateDownloadService.EXTRA_VERSION, update.version)
            }
            ContextCompat.startForegroundService(appCtx, intent)
            true
        }.getOrDefault(false)

        if (!startedService) {
            // Fallback on restricted OEM ROMs where foreground service start is blocked.
            launchDownloadJob(appCtx, request, service = null)
        }
        return sid
    }

    fun cancelDownload(context: Context) {
        val appCtx = context.applicationContext
        activeSession.incrementAndGet()
        pendingRequestRef.set(null)
        activeJobRef.getAndSet(null)?.cancel()
        _state.value = ApkUpdateDownloadState.Idle

        runningServiceRef.get()?.stopFromController()
        clearProgressNotification(appCtx)
    }

    fun consumeTerminalEvent(sessionId: Long) {
        val cur = _state.value
        val matches = when (cur) {
            is ApkUpdateDownloadState.ReadyToInstall -> cur.sessionId == sessionId
            is ApkUpdateDownloadState.Failed -> cur.sessionId == sessionId
            else -> false
        }
        if (matches) {
            _state.value = ApkUpdateDownloadState.Idle
        }
    }

    fun clearReadyNotification(context: Context) {
        runCatching {
            val nm = context.applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(ApkUpdateDownloadService.READY_NOTIF_ID)
        }
    }

    internal fun clearProgressNotification(context: Context) {
        runCatching {
            val nm = context.applicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(ApkUpdateDownloadService.PROGRESS_NOTIF_ID)
        }
    }

    internal fun launchDownloadJob(
        appContext: Context,
        request: PendingApkDownloadRequest,
        service: ApkUpdateDownloadService?,
    ) {
        val sid = request.sessionId
        if (activeSession.get() != sid) {
            service?.stopIfSessionMatches(sid)
            return
        }

        var lastNotifMs = 0L
        var lastNotifPct = -1

        val job = scope.launch {
            var downloadedFile: File? = null
            var cancelled = false
            try {
                downloadedFile = ApkUpdater.downloadApkFile(
                    context = appContext,
                    downloadUrl = request.update.downloadUrl,
                    mirrors = request.update.mirrors,
                    onProgressUpdate = { progress ->
                        if (activeSession.get() != sid) return@downloadApkFile
                        _state.value = ApkUpdateDownloadState.Downloading(
                            sessionId = sid,
                            version = request.update.version,
                            progress = progress,
                        )
                        val now = System.currentTimeMillis()
                        val pct = (progress.fraction.coerceIn(0f, 1f) * 100f).toInt()
                        if (service != null && (now - lastNotifMs >= 450L || pct != lastNotifPct && pct % 5 == 0)) {
                            lastNotifMs = now
                            lastNotifPct = pct
                            service.updateProgressNotification(sid, request.update.version, progress)
                        }
                    },
                )
            } catch (_: CancellationException) {
                cancelled = true
            } catch (_: Throwable) {
                downloadedFile = null
            } finally {
                if (activeSession.get() == sid) {
                    activeJobRef.compareAndSet(coroutineContext[Job], null)
                }
            }

            if (cancelled || activeSession.get() != sid) {
                service?.stopIfSessionMatches(sid)
                return@launch
            }

            val apkFile = downloadedFile
            if (apkFile != null && apkFile.exists()) {
                _state.value = ApkUpdateDownloadState.ReadyToInstall(
                    sessionId = sid,
                    version = request.update.version,
                    apkPath = apkFile.absolutePath,
                    fileProviderAuthority = request.fileProviderAuthority,
                )
                service?.postReadyNotification(
                    version = request.update.version,
                    apkFile = apkFile,
                    fileProviderAuthority = request.fileProviderAuthority,
                )
            } else {
                _state.value = ApkUpdateDownloadState.Failed(
                    sessionId = sid,
                    version = request.update.version,
                    message = "更新包下载失败，请稍后重试",
                )
            }
            service?.stopIfSessionMatches(sid)
        }

        val prev = activeJobRef.getAndSet(job)
        if (prev != null && prev !== job) {
            prev.cancel()
        }
        // Guard against cancel arriving right before activeJobRef was set.
        if (activeSession.get() != sid) {
            job.cancel()
            activeJobRef.compareAndSet(job, null)
            service?.stopIfSessionMatches(sid)
        }
    }
}

/**
 * Foreground service (`dataSync`) keeping APK update downloads running at full speed even when
 * the app is moved to background or the screen turns off.
 */
class ApkUpdateDownloadService : Service() {
    @Volatile
    private var currentSessionId: Long = -1L
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ApkUpdateDownloadController.attachService(this)
        ensureNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action.orEmpty()
        if (action == ACTION_CANCEL) {
            ApkUpdateDownloadController.cancelDownload(applicationContext)
            exitForegroundAndStop()
            return START_NOT_STICKY
        }

        val sid = intent?.getLongExtra(EXTRA_SESSION_ID, -1L) ?: -1L
        val version = intent?.getStringExtra(EXTRA_VERSION).orEmpty()
        currentSessionId = sid

        // Always enter foreground immediately to honor Android 8-15 startForegroundService contract.
        enterForeground(
            version = version,
            progress = ApkDownloadProgress(fraction = 0f, stageLabel = "正在优选最快通道…"),
        )

        val request = ApkUpdateDownloadController.peekPendingRequest(sid)
        if (sid <= 0L || request == null || ApkUpdateDownloadController.currentSessionId() != sid) {
            exitForegroundAndStop()
            return START_NOT_STICKY
        }

        acquireWakeLock()
        ApkUpdateDownloadController.launchDownloadJob(
            appContext = applicationContext,
            request = request,
            service = this,
        )
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) {
        ApkUpdateDownloadController.cancelDownload(applicationContext)
        exitForegroundAndStop()
    }

    override fun onDestroy() {
        releaseWakeLock()
        ApkUpdateDownloadController.detachService(this)
        super.onDestroy()
    }

    internal fun stopFromController() {
        exitForegroundAndStop()
    }

    internal fun stopIfSessionMatches(sessionId: Long) {
        if (currentSessionId == sessionId || ApkUpdateDownloadController.currentSessionId() != currentSessionId) {
            exitForegroundAndStop()
        }
    }

    internal fun updateProgressNotification(sessionId: Long, version: String, progress: ApkDownloadProgress) {
        if (ApkUpdateDownloadController.currentSessionId() != sessionId) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        runCatching {
            nm.notify(PROGRESS_NOTIF_ID, buildProgressNotification(version, progress))
        }
    }

    internal fun postReadyNotification(version: String, apkFile: File, fileProviderAuthority: String) {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        val verLabel = if (version.isNotBlank()) "v${version.trimStart('v', 'V')}" else "新版本"
        val installIntent = runCatching {
            val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                FileProvider.getUriForFile(applicationContext, fileProviderAuthority, apkFile)
            } else {
                android.net.Uri.fromFile(apkFile)
            }
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }.getOrNull() ?: packageManager.getLaunchIntentForPackage(packageName) ?: return

        val pendingIntent = PendingIntent.getActivity(
            applicationContext,
            READY_NOTIF_ID,
            installIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val notif = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle("新版本 $verLabel 已下载完成")
            .setContentText("点击立即安装更新")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
        runCatching { nm.notify(READY_NOTIF_ID, notif) }
    }

    private fun enterForeground(version: String, progress: ApkDownloadProgress) {
        val notif = buildProgressNotification(version, progress)
        val fgsType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        } else {
            0
        }
        runCatching {
            ServiceCompat.startForeground(this, PROGRESS_NOTIF_ID, notif, fgsType)
        }
    }

    private fun exitForegroundAndStop() {
        releaseWakeLock()
        runCatching {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        }
        ApkUpdateDownloadController.clearProgressNotification(applicationContext)
        stopSelf()
    }

    private fun buildProgressNotification(version: String, progress: ApkDownloadProgress): Notification {
        val verLabel = if (version.isNotBlank()) "v${version.trimStart('v', 'V')}" else "新版本"
        val frac = progress.fraction.coerceIn(0f, 1f)
        val pct = (frac * 100f).toInt()
        val isPreparing = progress.stageLabel.isNotBlank() && frac <= 0f && progress.downloadedBytes <= 0L

        val contentText = when {
            isPreparing -> progress.stageLabel
            progress.totalBytes > 0L -> {
                val speed = if (progress.speedBytesPerSec > 0L) {
                    "${ApkUpdater.formatDownloadSpeed(progress.speedBytesPerSec)} · "
                } else ""
                "$speed${ApkUpdater.formatByteSize(progress.downloadedBytes)} / ${ApkUpdater.formatByteSize(progress.totalBytes)}"
            }
            progress.downloadedBytes > 0L -> ApkUpdater.formatByteSize(progress.downloadedBytes)
            else -> "正在下载安装包…"
        }

        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        val contentPendingIntent = launchIntent?.let {
            PendingIntent.getActivity(
                applicationContext,
                PROGRESS_NOTIF_ID,
                it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        val cancelIntent = Intent(applicationContext, ApkUpdateDownloadService::class.java).apply {
            action = ACTION_CANCEL
        }
        val cancelPendingIntent = PendingIntent.getService(
            applicationContext,
            CANCEL_ACTION_REQ_CODE,
            cancelIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        return NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(if (isPreparing) "正在更新 $verLabel" else "正在下载 $verLabel ($pct%)")
            .setContentText(contentText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_PROGRESS)
            .setProgress(100, pct, isPreparing || progress.totalBytes <= 0L)
            .apply {
                if (contentPendingIntent != null) setContentIntent(contentPendingIntent)
            }
            .addAction(0, "取消下载", cancelPendingIntent)
            .build()
    }

    private fun ensureNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "应用更新下载",
                    NotificationManager.IMPORTANCE_LOW,
                ).apply {
                    description = "在后台持续下载地道影视应用更新包"
                    setShowBadge(false)
                }
                nm.createNotificationChannel(channel)
            }
        }
    }

    private fun acquireWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) return
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            val wl = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "auv:apk-update-download").apply {
                setReferenceCounted(false)
                acquire(15 * 60 * 1000L) // 15-minute safety cap
            }
            wakeLock = wl
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            val wl = wakeLock
            wakeLock = null
            if (wl != null && wl.isHeld) {
                wl.release()
            }
        }
    }

    companion object {
        const val CHANNEL_ID = "auv_app_update_download_v1"
        const val ACTION_START = "com.auv.core.action.START_APK_DOWNLOAD"
        const val ACTION_CANCEL = "com.auv.core.action.CANCEL_APK_DOWNLOAD"
        const val EXTRA_SESSION_ID = "extra_session_id"
        const val EXTRA_VERSION = "extra_version"
        const val PROGRESS_NOTIF_ID = 2001
        const val READY_NOTIF_ID = 2002
        private const val CANCEL_ACTION_REQ_CODE = 2003
    }
}
