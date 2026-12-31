package com.auv.mobile

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.auv.core.VodDetail
import com.auv.core.VodEpisode
import com.auv.core.VodPlayLine
import dalvik.system.DexFile
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Real Android ART verification + Compose UI smoke test for `app-mobile`.
 *
 * 1. Forces ART class loading & method table resolution across ALL `com.auv.*` classes in the APK
 *    so any `java.lang.VerifyError` or `LinkageError` fails immediately.
 * 2. Launches `MobilePlayerScreen` with realistic detail data (mirroring the reported crash path:
 *    Detail -> tapping episode `HD中字`), confirming zero crash and interactive skip controls.
 */
@RunWith(AndroidJUnit4::class)
class MobileArtVerifyAndPlayerSmokeTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Suppress("DEPRECATION")
    @Test
    fun allAuvClassesVerifyCleanlyOnArt() {
        val targetContext = InstrumentationRegistry.getInstrumentation().targetContext
        val apkPath = targetContext.applicationInfo.sourceDir
        val classLoader = targetContext.classLoader
        val failures = mutableListOf<String>()
        var checked = 0

        val dexFile = DexFile(apkPath)
        try {
            val entries = dexFile.entries()
            while (entries.hasMoreElements()) {
                val name = entries.nextElement()
                if (!name.startsWith("com.auv.")) continue
                checked++
                try {
                    val clazz = Class.forName(name, false, classLoader)
                    clazz.declaredMethods
                    clazz.declaredConstructors
                } catch (err: LinkageError) {
                    failures += "$name: ${err.javaClass.simpleName}: ${err.message}"
                }
            }
        } finally {
            dexFile.close()
        }

        assertTrue("Expected at least 30 com.auv.* classes in APK, checked=$checked", checked >= 30)
        assertTrue(
            "ART class verification failures (${failures.size}):\n${failures.joinToString("\n")}",
            failures.isEmpty(),
        )
    }

    @Test
    fun mobilePlayerScreenOpensEpisodeAndTogglesSkipControlsWithoutCrash() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val vm = MobileViewModel(app)
        val detail = VodDetail(
            siteKey = "nuomi_test",
            siteName = "糯米｜秒播",
            vodId = "hp_stone_1",
            vodName = "哈利·波特与魔法石",
            vodPic = "",
            vodRemarks = "HD中字",
            vodYear = "2001",
            vodArea = "美国",
            vodScore = "9.1",
            vodContent = "回归测试片源详情",
            playLines = listOf(
                VodPlayLine(
                    name = "糯米｜秒播 · 线路1",
                    siteKey = "nuomi_test",
                    siteName = "糯米｜秒播",
                    episodes = listOf(
                        VodEpisode(name = "HD中字", url = "https://example.invalid/hp1.m3u8"),
                        VodEpisode(name = "国语高清", url = "https://example.invalid/hp2.m3u8"),
                    ),
                ),
            ),
        )

        composeRule.setContent {
            MobilePlayerScreen(
                vm = vm,
                detail = detail,
                initialLineIndex = 0,
                initialEpisodeIndex = 0,
                startPositionMs = 0L,
                onBack = {},
            )
        }

        composeRule.waitForIdle()
        composeRule.onAllNodesWithText("哈利·波特与魔法石", substring = true).onFirst().assertIsDisplayed()
        composeRule.onAllNodesWithText("HD中字", substring = true).onFirst().assertIsDisplayed()

        // Open the "更多" bottom sheet and verify per-resource Skip Intro / Outro controls work cleanly
        composeRule.onNodeWithContentDescription("更多").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("跳过片头").assertIsDisplayed()
        composeRule.onNodeWithText("跳过片尾").assertIsDisplayed()
        composeRule.onAllNodesWithText("90秒").onFirst().performClick()
        composeRule.waitForIdle()
        assertTrue(
            "Expected per-resource introSkipSec to persist 90s",
            vm.getVodSkipConfig(detail).introSec == 90,
        )
    }
}
