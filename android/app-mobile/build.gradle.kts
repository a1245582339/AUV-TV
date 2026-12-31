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
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        create("release") {
            val envKsPath = System.getenv("ANDROID_KEYSTORE_PATH")?.trim().orEmpty()
            val localEnvFile = file("${System.getProperty("user.home")}/.config/auv-android/keystore.env")
            val localProps = if (envKsPath.isEmpty() && localEnvFile.exists()) {
                localEnvFile.readLines()
                    .mapNotNull { line ->
                        val idx = line.indexOf('=')
                        if (idx > 0 && !line.trimStart().startsWith("#")) {
                            line.substring(0, idx).trim() to line.substring(idx + 1).trim()
                        } else null
                    }
                    .toMap()
            } else emptyMap()

            val ksPath = envKsPath.ifEmpty { localProps["ANDROID_KEYSTORE_PATH"].orEmpty() }
            if (ksPath.isNotBlank() && file(ksPath).exists()) {
                storeFile = file(ksPath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                    ?: localProps["ANDROID_KEYSTORE_PASSWORD"].orEmpty()
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                    ?: localProps["ANDROID_KEY_ALIAS"].orEmpty().ifBlank { "auv" }
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
                    ?: localProps["ANDROID_KEY_PASSWORD"].orEmpty()
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            val relSign = signingConfigs.getByName("release")
            if (relSign.storeFile != null) {
                signingConfig = relSign
            } else if (System.getenv("CI").equals("true", ignoreCase = true) &&
                !System.getenv("ALLOW_DEBUG_RELEASE_SIGNING").equals("true", ignoreCase = true)
            ) {
                throw org.gradle.api.GradleException(
                    "Release signing keystore is required in CI (set ANDROID_KEYSTORE_BASE64 secret)."
                )
            } else {
                signingConfig = signingConfigs.getByName("debug")
            }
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

    testImplementation("junit:junit:4.13.2")

    androidTestImplementation(composeBom)
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
