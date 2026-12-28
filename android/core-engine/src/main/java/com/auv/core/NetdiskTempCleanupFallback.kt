package com.auv.core

/**
 * Fallback extensions shadowed by member methods on [AuvRepository] once netdisk cleanup APIs are
 * present. Keeps `app-mobile` and `app-tv` compiling cleanly against standalone core builds while
 * statically binding to [AuvRepository]'s member implementations whenever available.
 */
@Suppress("EXTENSION_SHADOWED_BY_MEMBER")
fun AuvRepository.purgeNetdiskTempOnStartup() {
    // Shadowed by AuvRepository.purgeNetdiskTempOnStartup() member implementation.
}

@Suppress("EXTENSION_SHADOWED_BY_MEMBER", "UNUSED_PARAMETER")
fun AuvRepository.releaseNetdiskTempForEpisode(episodeUrl: String?) {
    // Shadowed by AuvRepository.releaseNetdiskTempForEpisode(episodeUrl) member implementation.
}
