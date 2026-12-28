package com.auv.core

/**
 * Normalizes netdisk provider keys/aliases coming from Rust core or spiders
 * (e.g. `"123"`, `"123pan"`, `"pan123"`, `"aliyun"`, `"bd"`, `"dudu"`, `"kuake"`)
 * into canonical [SyncDriveProvider] entries for login prompts and retry matching.
 */
object NetdiskProviderResolver {
    fun resolve(raw: String?): SyncDriveProvider? {
        val norm = raw?.trim()?.lowercase().orEmpty()
        if (norm.isEmpty()) return null
        SyncDriveProvider.fromKey(norm)?.let { return it }
        return when {
            norm == "123" || norm == "123pan" || norm == "pan123" || norm.contains("123盘") -> SyncDriveProvider.PAN123
            norm == "ali" || norm == "aliyun" || norm == "aliyundrive" || norm == "alipan" || norm.contains("阿里") || norm.contains("阿狸") -> SyncDriveProvider.ALI
            norm == "baidu" || norm == "bd" || norm == "baidupan" || norm == "dudu" || norm.contains("百度") || norm.contains("度盘") || norm.contains("嘟嘟") -> SyncDriveProvider.BAIDU
            norm == "quark" || norm == "kuake" || norm == "kuafu" || norm.contains("夸克") || norm.contains("夸父") -> SyncDriveProvider.QUARK
            norm == "uc" || norm == "ucpan" || norm == "youxi" || norm.contains("优汐") -> SyncDriveProvider.UC
            else -> null
        }
    }

    fun canonicalKey(raw: String?): String = resolve(raw)?.key ?: raw?.trim()?.lowercase().orEmpty()

    fun displayName(raw: String?): String = resolve(raw)?.displayName ?: "网盘"
}
