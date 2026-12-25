package com.auv.mobile

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.auv.core.AuvRepository
import com.auv.core.FollowedSeriesItem
import uniffi.auv_core_ffi.NativeProxyProfile
import java.util.concurrent.TimeUnit

/**
 * Periodic 6-hour unmetered (Wi-Fi) background worker checking followed series for new
 * main-feature episodes via Rust `auv-core` and posting system notifications on Android mobile.
 */
class FollowUpdateWorker(
    appContext: Context,
    workerParams: WorkerParameters,
) : CoroutineWorker(appContext, workerParams) {

    override suspend fun doWork(): Result {
        return runCatching {
            val repo = AuvRepository.getOrCreate(applicationContext, NativeProxyProfile.MOBILE)
            if (repo.store.loadFollows().isEmpty()) {
                return@runCatching Result.success()
            }
            val newlyUpdated = repo.checkFollowedUpdates(maxSitesPerItem = 4)
            if (newlyUpdated.isNotEmpty()) {
                postNotifications(applicationContext, newlyUpdated)
                repo.syncPushQuietly()
            }
            Result.success()
        }.getOrElse {
            Result.retry()
        }
    }

    private fun postNotifications(context: Context, updatedItems: List<FollowedSeriesItem>) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) return
        }
        val nm = NotificationManagerCompat.from(context)
        if (!nm.areNotificationsEnabled()) return

        ensureChannel(context)

        updatedItems.forEach { item ->
            val launchIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(EXTRA_FOLLOW_NORM_KEY, item.normKey)
            }
            val notifId = (item.normKey.hashCode() and 0x7FFFFFFF).coerceAtLeast(1001)
            val pendingIntent = PendingIntent.getActivity(
                context,
                notifId,
                launchIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val bodyText = "《${item.title}》已更新至第 ${item.latestEpisodeCount} 集，点击立即观看"
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle("追更剧集有更新")
                .setContentText(bodyText)
                .setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .build()
            runCatching { nm.notify(notifId, notification) }
        }
    }

    private fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val existing = mgr.getNotificationChannel(CHANNEL_ID)
            if (existing == null) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    "追更剧集更新提醒",
                    NotificationManager.IMPORTANCE_DEFAULT,
                ).apply {
                    description = "当已追更的剧集更新正片集数时发送提醒"
                }
                mgr.createNotificationChannel(channel)
            }
        }
    }

    companion object {
        private const val WORK_NAME = "auv_follow_update_periodic_v1"
        const val CHANNEL_ID = "auv_follow_updates_v1"
        const val EXTRA_FOLLOW_NORM_KEY = "extra_follow_norm_key"

        fun schedulePeriodic(context: Context) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.UNMETERED)
                .build()
            val req = PeriodicWorkRequestBuilder<FollowUpdateWorker>(6, TimeUnit.HOURS)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context.applicationContext).enqueueUniquePeriodicWork(
                WORK_NAME,
                ExistingPeriodicWorkPolicy.KEEP,
                req,
            )
        }
    }
}
