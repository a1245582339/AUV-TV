package com.auv.tv

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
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
 * Real Android ART verification + Compose UI smoke test for `app-tv`.
 */
@RunWith(AndroidJUnit4::class)
class TvArtVerifyAndPlayerSmokeTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Suppress("DEPRECATION")
    @Test
    fun allAuvTvClassesVerifyCleanlyOnArt() {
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

        assertTrue("Expected at least 30 com.auv.* classes in TV APK, checked=$checked", checked >= 30)
        assertTrue(
            "ART class verification failures (${failures.size}):\n${failures.joinToString("\n")}",
            failures.isEmpty(),
        )
    }

    @Test
    fun tvPlayerScreenRendersEpisodeWithoutCrash() {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application
        val vm = TvViewModel(app)
        val detail = VodDetail(
            siteKey = "nuomi_test",
            siteName = "糯米｜秒播",
            vodId = "hp_stone_tv",
            vodName = "哈利·波特与魔法石",
            vodPic = "",
            vodRemarks = "HD中字",
            vodYear = "2001",
            vodArea = "美国",
            vodScore = "9.1",
            vodContent = "TV 回归测试片源详情",
            playLines = listOf(
                VodPlayLine(
                    name = "糯米｜秒播 · 线路1",
                    siteKey = "nuomi_test",
                    siteName = "糯米｜秒播",
                    episodes = listOf(
                        VodEpisode(name = "HD中字", url = "https://example.invalid/hp1.m3u8"),
                    ),
                ),
            ),
        )

        composeRule.setContent {
            TvPlayerScreen(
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
    }
}
