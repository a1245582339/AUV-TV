package com.auv.tv

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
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
    private val vm: TvViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AuvAnalytics.init(
            store = vm.repo.store,
            appPlatform = AuvAnalytics.PLATFORM_TV,
            appVersion = BuildConfig.VERSION_NAME,
        )
        Coil.setImageLoader(
            ImageLoader.Builder(applicationContext)
                .okHttpClient { AuvHttpClients.createPosterImageClient() }
                .crossfade(true)
                .build(),
        )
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
            AuvTvTheme {
                TvRootScreen(vm)
            }
        }
    }
}
