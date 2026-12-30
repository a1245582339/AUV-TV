package com.auv.core

import android.content.Context
import android.content.Intent
import android.net.Uri

/**
 * Single source of truth for 地道影视 · AUV official website & embedded docs URLs
 * shared by Android Mobile and Android TV clients.
 */
object AuvOfficialLinks {
    const val OFFICIAL_WEBSITE_URL = "https://docs.auvtv.ccwu.cc"
    const val PRIVACY_POLICY_URL = "$OFFICIAL_WEBSITE_URL/privacy"
    const val PRIVACY_POLICY_EMBED_URL = "$OFFICIAL_WEBSITE_URL/privacy?embed=1"
    const val ABOUT_US_URL = "$OFFICIAL_WEBSITE_URL/about"
    const val ABOUT_US_EMBED_URL = "$OFFICIAL_WEBSITE_URL/about?embed=1"

    /**
     * Opens [url] in the system default browser.
     * Returns true if an activity handled the intent, or false if the device lacks a browser.
     */
    fun openInSystemBrowser(context: Context, url: String): Boolean {
        return runCatching {
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    /**
     * Maps a [SyncDriveProvider] to its corresponding brand [PosterFallbackKind].
     */
    fun toFallbackKind(provider: SyncDriveProvider): PosterFallbackKind = when (provider) {
        SyncDriveProvider.QUARK -> PosterFallbackKind.QUARK
        SyncDriveProvider.UC -> PosterFallbackKind.UC
        SyncDriveProvider.BAIDU -> PosterFallbackKind.BAIDU
        SyncDriveProvider.ALI -> PosterFallbackKind.ALI
        SyncDriveProvider.PAN123 -> PosterFallbackKind.PAN123
    }
}
