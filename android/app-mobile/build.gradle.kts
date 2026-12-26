plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

val versionsFile = rootProject.file("../versions.json")
val versionsAndroidVer = if (versionsFile.exists()) {
    Regex(""""android"\s*:\s*\{[^}]*"version"\s*:\s*"([^"]+)"""").find(versionsFile.readText())?.groupValues?.get(1)
} else null
val rootPkgText = rootProject.file("../package.json").readText()
val appVersionName = (findProperty("versionName") as String?)?.trim()?.takeIf { it.isNotEmpty() }
    ?: versionsAndroidVer?.trim()?.takeIf { it.isNotEmpty() }
    ?: Regex(""""version"\s*:\s*"([^"]+)"""").find(rootPkgText)?.groupValues?.get(1)
    ?: "1.5.5"
val appSemVerParts = appVersionName.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
val appVersionCode = (findProperty("versionCode") as String?)?.toIntOrNull()
    ?: (appSemVerParts.getOrElse(0) { 1 } * 10000 +
        appSemVerParts.getOrElse(1) { 0 } * 100 +
        appSemVerParts.getOrElse(2) { 0 })

android {
    namespace = "com.auv.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.auv.mobile"
        minSdk = 24
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersionName

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        create("release") {
            val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (!ksPath.isNullOrBlank() && file(ksPath).exists()) {
                storeFile = file(ksPath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: ""
                keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "auv"
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: ""
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val relSign = signingConfigs.getByName("release")
            signingConfig = if (relSign.storeFile != null) relSign else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }
}

dependencies {
    implementation(project(":core-engine"))

    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("dev.chrisbanes.haze:haze:1.1.1")
}
