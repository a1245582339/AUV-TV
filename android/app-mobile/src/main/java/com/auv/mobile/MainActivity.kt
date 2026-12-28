package com.auv.mobile

import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import coil.Coil
import coil.ImageLoader
import com.auv.core.AuvAnalytics
import com.auv.core.AuvHttpClients

class MainActivity : ComponentActivity() {
    private val vm: MobileViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AuvAnalytics.init(
            store = vm.repo.store,
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = BuildConfig.VERSION_NAME,
        )
        Coil.setImageLoader(
            ImageLoader.Builder(applicationContext)
                .okHttpClient { AuvHttpClients.createPosterImageClient() }
                .crossfade(true)
                .build(),
        )
        FollowUpdateWorker.schedulePeriodic(applicationContext)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        handleNotificationIntent(intent)

        setContent {
            val lifecycleOwner = LocalLifecycleOwner.current
            DisposableEffect(lifecycleOwner) {
                val observer = LifecycleEventObserver { _, event ->
                    when (event) {
                        Lifecycle.Event.ON_START -> vm.onAppForegrounded()
                        Lifecycle.Event.ON_STOP -> vm.onAppBackgrounded()
                        else -> {}
                    }
                }
                lifecycleOwner.lifecycle.addObserver(observer)
                onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
            }
            AuvMobileTheme {
                MobileRootScreen(vm)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleNotificationIntent(intent)
    }

    private fun handleNotificationIntent(intent: Intent?) {
        val normKey = intent?.getStringExtra(FollowUpdateWorker.EXTRA_FOLLOW_NORM_KEY)?.trim().orEmpty()
        if (normKey.isNotEmpty()) {
            intent?.removeExtra(FollowUpdateWorker.EXTRA_FOLLOW_NORM_KEY)
            vm.openFollowFromNotification(normKey)
        }
    }
}
