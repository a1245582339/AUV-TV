plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
}

android {
    namespace = "com.auv.core"
    compileSdk = 35

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}

dependencies {
    api("net.java.dev.jna:jna:5.15.0@aar")
    api("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    api("androidx.core:core-ktx:1.15.0")
    api("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")

    // Media3 (ExoPlayer) native playback engine (1.9.5: MKV bitstream ColorInfo HDR parsing + API 35 SurfaceView fixes)
    api("androidx.media3:media3-exoplayer:1.9.5")
    api("androidx.media3:media3-exoplayer-hls:1.9.5")
    api("androidx.media3:media3-ui:1.9.5")
    api("androidx.media3:media3-datasource-okhttp:1.9.5")

    // Shared runtime libs also exposed to TVBox DEX `.jar` spiders via DexClassLoader parent delegation
    api("com.squareup.okhttp3:okhttp:4.12.0")
    api("com.google.code.gson:gson:2.11.0")
    api("org.jsoup:jsoup:1.18.3")

    // Offline QR generation for cloud login & TV LAN push
    api("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
}
