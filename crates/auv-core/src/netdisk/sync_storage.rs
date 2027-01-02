use super::{
    baidu, compact_cookie_for_url, is_upstream_auth_failure, quark, uc, url_enc, AliSession,
    NetdiskRuntime, ALI_API_HOSTS, ALI_ORIGIN, BROWSER_HTML_UA, PAN123_API_HOSTS, PAN123_ORIGIN,
    QUARK_CLIENT_UA, QUARK_DRIVE_BASE, QUARK_ORIGIN, QUARK_REFERER, UC_DRIVE_ORIGIN,
    UC_DRIVE_REFERER, UC_PC_UA,
};
use crate::error::{AuvError, AuvResult};
use crate::health::now_unix_ms;
use crate::http::HttpRequest;
use crate::model::CloudProvider;
use base64::{engine::general_purpose::STANDARD as BASE64_STD, Engine as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use url::Url;

pub const SYNC_DIR_NAME: &str = "地道影视同步";
pub const SYNC_STATE_FILE_NAME: &str = "auv_sync_state.json";
pub const SYNC_PAIR_FILE_NAME: &str = "auv_sync_pair.json";
pub const SYNC_AI_VAULT_FILE_NAME: &str = "auv_ai_vault.json";
pub const SYNC_README_FILE_NAME: &str = "请勿删除-地道影视同步说明.txt";
pub const SYNC_README_CONTENT: &str = "\
地道影视 · AUV 多端同步说明
=============================

【这个文件夹和里面的文件是做什么的？】
本文件夹由「地道影视 · AUV」的「多端同步（我的设备）」功能自动创建，用于在你自己的个人网盘里保存以下同步数据：
- auv_sync_state.json：已关联设备列表、观看历史、追更记录以及订阅源配置；
- auv_sync_pair.json：关联新设备时临时生成的 5 分钟防篡改配对凭证（不含明文匹配码）；
- auv_ai_vault.json：经各设备本地非对称公私钥加密并双向签名校验的 AI 模型配置密文信封。

借助这些文件，你可以在手机、电视、电脑和网页端之间自动同步观看进度与追更列表。

【删除或修改会有什么后果？】
1. 删除 auv_sync_state.json 或整个「地道影视同步」文件夹：
   - 所有已关联设备之间的多端同步将中断，云端保存的观看历史、追更和订阅源配置会被清空；
   - 已绑定设备后续同步时可能无法读取历史记录或需要重新关联。
2. 手动修改同步文件内容导致格式损坏：
   - 会导致云端历史记录无法解析、同步失效。
3. 仅删除本说明文档：
   - 不会影响已有同步数据，但下次写入同步记录时应用会自动重新补回本说明。

【温馨提示】
- 请保持网盘有足够的可用空间；如果网盘空间已满，观看历史与多端同步将无法继续写入。
- 如果以后彻底不再使用多端同步，请先在应用「设置 → 我的设备」中断开关联，再手动删除整个文件夹，不会影响网盘里的其他个人文件。
";
pub const SYNC_NETDISK_TIMEOUT_MS: u64 = 10_000;

fn sync_file_mime_type(file_name: &str) -> &'static str {
    if file_name.to_ascii_lowercase().ends_with(".txt") {
        "text/plain; charset=utf-8"
    } else {
        "application/json"
    }
}

pub fn is_quota_error_signal(
    http_status: u16,
    code: Option<i64>,
    code_str: Option<&str>,
    msg: &str,
) -> bool {
    if http_status == 507 {
        return true;
    }
    if let Some(c) = code {
        if matches!(c, 32003 | 41008 | 41016 | 23018 | 31004 | -10 | 31112 | 31075 | 5113) {
            return true;
        }
    }
    if let Some(cs) = code_str {
        let lower = cs.to_ascii_lowercase();
        if lower.contains("quotaexhausted")
            || lower.contains("capacitynotenough")
            || lower.contains("spacenotenough")
            || lower.contains("insufficientstorage")
        {
            return true;
        }
    }
    let lower_msg = msg.to_ascii_lowercase();
    msg.contains("空间不足")
        || msg.contains("容量不足")
        || msg.contains("空间已满")
        || msg.contains("容量已满")
        || msg.contains("剩余空间")
        || msg.contains("超出容量")
        || msg.contains("超出空间")
        || msg.contains("存储空间")
        || lower_msg.contains("[quota_exceeded")
        || lower_msg.contains("quota")
        || lower_msg.contains("insufficient storage")
        || lower_msg.contains("no space left")
        || lower_msg.contains("not enough space")
        || lower_msg.contains("capacity")
        || lower_msg.contains("disk full")
}

fn quota_exceeded_error(provider: CloudProvider, display_name: &str) -> AuvError {
    AuvError::Network(format!(
        "[QUOTA_EXCEEDED:{}] {}空间不足，观看历史同步已不可用，请清理网盘空间后重试",
        provider.as_str(),
        display_name
    ))
}

fn is_quota_auv_error(err: &AuvError) -> bool {
    is_quota_error_signal(0, None, None, &err.to_string())
}

const OSS_USER_AGENT: &str =
    "aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit";

pub fn is_supported_sync_provider(provider: CloudProvider) -> bool {
    matches!(
        provider,
        CloudProvider::Quark
            | CloudProvider::Uc
            | CloudProvider::Ali
            | CloudProvider::Baidu
            | CloudProvider::Pan123
    )
}

fn validate_sync_file_name(file_name: &str) -> AuvResult<&str> {
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(AuvError::Parse(format!("非法同步文件名: {}", file_name)));
    }
    Ok(trimmed)
}

/// Unified async reader for sync JSON files stored under `/地道影视同步/<file_name>`
/// across all 5 supported personal cloud drives (`Quark | Uc | Ali | Baidu | Pan123`).
pub async fn read_sync_file(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    file_name: &str,
) -> AuvResult<Option<String>> {
    let clean_name = validate_sync_file_name(file_name)?;
    match provider {
        CloudProvider::Quark => read_quark_like(rt, QUARK_CFG, clean_name).await,
        CloudProvider::Uc => read_quark_like(rt, UC_CFG, clean_name).await,
        CloudProvider::Ali => read_ali(rt, clean_name).await,
        CloudProvider::Baidu => read_baidu(rt, clean_name).await,
        CloudProvider::Pan123 => read_pan123(rt, clean_name).await,
        CloudProvider::Bili => Err(AuvError::Other(
            "该平台不支持网盘文件同步，请选择夸克 / UC / 阿里云盘 / 百度网盘 / 123云盘".into(),
        )),
    }
}

/// Unified async writer for sync files stored under `/地道影视同步/<file_name>`
/// across all 5 supported personal cloud drives (`Quark | Uc | Ali | Baidu | Pan123`).
/// Whenever writing a sync record (other than the README itself), ensures the sync folder
/// contains `请勿删除-地道影视同步说明.txt` (creating it once if missing, skipping if already present).
pub async fn write_sync_file(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    file_name: &str,
    content: &str,
) -> AuvResult<()> {
    let clean_name = validate_sync_file_name(file_name)?;
    let mut quark_had_readme: Option<bool> = None;
    match provider {
        CloudProvider::Quark => {
            quark_had_readme = Some(
                write_quark_like(rt, QUARK_CFG, clean_name, content, None).await?,
            );
        }
        CloudProvider::Uc => {
            quark_had_readme = Some(
                write_quark_like(rt, UC_CFG, clean_name, content, None).await?,
            );
        }
        CloudProvider::Ali => write_ali(rt, clean_name, content).await?,
        CloudProvider::Baidu => write_baidu(rt, clean_name, content).await?,
        CloudProvider::Pan123 => write_pan123(rt, clean_name, content).await?,
        CloudProvider::Bili => {
            return Err(AuvError::Other(
                "该平台不支持网盘文件同步，请选择夸克 / UC / 阿里云盘 / 百度网盘 / 123云盘"
                    .into(),
            ));
        }
    }

    if clean_name != SYNC_README_FILE_NAME {
        ensure_sync_readme_if_missing(rt, provider, quark_had_readme).await?;
    }
    Ok(())
}

fn evict_provider_sync_caches(rt: &NetdiskRuntime, provider: CloudProvider) {
    let dir_prefix = format!("sync_dir:{}:", provider.as_str());
    let readme_prefix = format!("sync_readme:{}:", provider.as_str());
    if let Ok(mut g) = rt.temp_dir_cache.lock() {
        g.retain(|k, _| !k.starts_with(&dir_prefix) && !k.starts_with(&readme_prefix));
    }
}

/// Deletes a single file inside `/地道影视同步/<file_name>` on the selected personal cloud drive.
pub async fn delete_sync_file(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    file_name: &str,
) -> AuvResult<()> {
    let clean_name = validate_sync_file_name(file_name)?;
    match provider {
        CloudProvider::Quark => delete_quark_like_file(rt, QUARK_CFG, clean_name).await,
        CloudProvider::Uc => delete_quark_like_file(rt, UC_CFG, clean_name).await,
        CloudProvider::Ali => delete_ali_file(rt, clean_name).await,
        CloudProvider::Baidu => delete_baidu_file(rt, clean_name).await,
        CloudProvider::Pan123 => delete_pan123_file(rt, clean_name).await,
        CloudProvider::Bili => Ok(()),
    }
}

/// Completely removes `/地道影视同步` (including `auv_sync_state.json`, `auv_sync_pair.json`,
/// `auv_ai_vault.json`, and `请勿删除-地道影视同步说明.txt`) from the selected personal cloud drive
/// when multi-device pairing is unlinked, and invalidates cached sync folder IDs.
pub async fn delete_all_sync_data(rt: &NetdiskRuntime, provider: CloudProvider) -> AuvResult<()> {
    evict_provider_sync_caches(rt, provider);
    match provider {
        CloudProvider::Quark => delete_quark_like_sync_dir(rt, QUARK_CFG).await?,
        CloudProvider::Uc => delete_quark_like_sync_dir(rt, UC_CFG).await?,
        CloudProvider::Ali => delete_ali_sync_dir(rt).await?,
        CloudProvider::Baidu => delete_baidu_sync_dir(rt).await?,
        CloudProvider::Pan123 => delete_pan123_sync_dir(rt).await?,
        CloudProvider::Bili => {}
    }
    evict_provider_sync_caches(rt, provider);
    Ok(())
}

async fn delete_quark_like_file(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    file_name: &str,
) -> AuvResult<()> {
    let mut cookie = ensure_quark_like_cookie(rt, cfg).await?;
    let Some(dir_fid) = quark_like_find_or_create_sync_dir(rt, cfg, &mut cookie, false).await?
    else {
        return Ok(());
    };
    let entries = quark_like_list_dir(rt, cfg, &dir_fid, &mut cookie)
        .await
        .unwrap_or_default();
    let fids: Vec<String> = entries
        .into_iter()
        .filter(|e| !e.is_dir() && e.file_name == file_name)
        .map(|e| e.fid)
        .collect();
    if !fids.is_empty() {
        quark_like_delete_fids(rt, cfg, &cookie, &fids).await;
    }
    Ok(())
}

async fn delete_quark_like_sync_dir(rt: &NetdiskRuntime, cfg: QuarkLikeConfig) -> AuvResult<()> {
    let mut cookie = ensure_quark_like_cookie(rt, cfg).await?;
    let root = quark_like_list_dir(rt, cfg, "0", &mut cookie).await?;
    let dir_fids: Vec<String> = root
        .into_iter()
        .filter(|e| e.is_dir() && e.file_name == SYNC_DIR_NAME)
        .map(|e| e.fid)
        .collect();
    if !dir_fids.is_empty() {
        quark_like_delete_fids(rt, cfg, &cookie, &dir_fids).await;
    }
    Ok(())
}

async fn ali_delete_fid_best_effort(
    rt: &NetdiskRuntime,
    access_token: &str,
    drive_id: &str,
    file_id: &str,
) {
    let mut perm_req = HttpRequest::post_json(
        format!("{}/adrive/v3/file/delete", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    perm_req.ua = Some(BROWSER_HTML_UA.to_string());
    perm_req.origin = Some(ALI_ORIGIN.to_string());
    perm_req.referer = Some(format!("{}/", ALI_ORIGIN));
    perm_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    perm_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    if let Ok(res) = rt.transport.send(perm_req).await {
        if res.is_ok() {
            return;
        }
    }

    let mut trash_req = HttpRequest::post_json(
        format!("{}/adrive/v2/recyclebin/trash", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    trash_req.ua = Some(BROWSER_HTML_UA.to_string());
    trash_req.origin = Some(ALI_ORIGIN.to_string());
    trash_req.referer = Some(format!("{}/", ALI_ORIGIN));
    trash_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    trash_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    let _ = rt.transport.send(trash_req).await;

    let mut del2_req = HttpRequest::post_json(
        format!("{}/adrive/v2/file/delete", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    del2_req.ua = Some(BROWSER_HTML_UA.to_string());
    del2_req.origin = Some(ALI_ORIGIN.to_string());
    del2_req.referer = Some(format!("{}/", ALI_ORIGIN));
    del2_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    del2_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    let _ = rt.transport.send(del2_req).await;
}

async fn delete_ali_file(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<()> {
    let session = get_ali_session(rt).await?;
    let drive_id = ali_sync_drive_id(&session);
    let Some(dir_id) = ali_find_or_create_sync_dir(rt, &session, false).await? else {
        return Ok(());
    };
    let list_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/list",
        json!({
            "drive_id": drive_id,
            "parent_file_id": dir_id,
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        }),
    )
    .await?;
    if let Some(items) = list_val.get("items").and_then(|v| v.as_array()) {
        for item in items {
            if item.get("type").and_then(|v| v.as_str()) == Some("file")
                && item.get("name").and_then(|v| v.as_str()) == Some(file_name)
            {
                if let Some(fid) = item.get("file_id").and_then(|v| v.as_str()) {
                    ali_delete_fid_best_effort(rt, &session.access_token, drive_id, fid).await;
                }
            }
        }
    }
    Ok(())
}

async fn delete_ali_sync_dir(rt: &NetdiskRuntime) -> AuvResult<()> {
    let session = get_ali_session(rt).await?;
    let drive_id = ali_sync_drive_id(&session);
    if drive_id.is_empty() {
        return Ok(());
    }
    let root_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/list",
        json!({
            "drive_id": drive_id,
            "parent_file_id": "root",
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        }),
    )
    .await?;
    if let Some(items) = root_val.get("items").and_then(|v| v.as_array()) {
        for item in items {
            if item.get("type").and_then(|v| v.as_str()) == Some("folder")
                && item.get("name").and_then(|v| v.as_str()) == Some(SYNC_DIR_NAME)
            {
                if let Some(dir_fid) = item.get("file_id").and_then(|v| v.as_str()) {
                    // Delete child files first, then delete the sync directory itself
                    if let Ok(children_val) = ali_post_json(
                        rt,
                        &session.access_token,
                        "/adrive/v2/file/list",
                        json!({
                            "drive_id": drive_id,
                            "parent_file_id": dir_fid,
                            "limit": 100,
                        }),
                    )
                    .await
                    {
                        if let Some(children) = children_val.get("items").and_then(|v| v.as_array())
                        {
                            for child in children {
                                if let Some(cfid) = child.get("file_id").and_then(|v| v.as_str()) {
                                    ali_delete_fid_best_effort(
                                        rt,
                                        &session.access_token,
                                        drive_id,
                                        cfid,
                                    )
                                    .await;
                                }
                            }
                        }
                    }
                    ali_delete_fid_best_effort(rt, &session.access_token, drive_id, dir_fid).await;
                }
            }
        }
    }
    Ok(())
}

async fn purge_baidu_sync_recycle(rt: &NetdiskRuntime, cookie: &str, bdstoken: &str) {
    let mut list_u = Url::parse("https://pan.baidu.com/api/recycle/list").unwrap();
    list_u
        .query_pairs_mut()
        .append_pair("num", "100")
        .append_pair("page", "1")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        list_u.query_pairs_mut().append_pair("bdstoken", bdstoken);
    }
    let mut req = HttpRequest::get(list_u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let Ok(res) = rt.transport.send(req).await else {
        return;
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(arr) = val.get("list").and_then(|v| v.as_array()) else {
        return;
    };
    let sync_root = format!("/{}", SYNC_DIR_NAME);
    let sync_prefix = format!("/{}/", SYNC_DIR_NAME);
    let mut fids = Vec::<i64>::new();
    for it in arr {
        let path = it.get("path").and_then(|v| v.as_str()).unwrap_or("");
        if path != sync_root && !path.starts_with(&sync_prefix) {
            continue;
        }
        if let Some(fid) = value_as_i64(it.get("fs_id")) {
            fids.push(fid);
        }
    }
    if fids.is_empty() {
        return;
    }
    let mut del_u = Url::parse("https://pan.baidu.com/api/recycle/delete").unwrap();
    del_u
        .query_pairs_mut()
        .append_pair("async", "2")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        del_u.query_pairs_mut().append_pair("bdstoken", bdstoken);
    }
    let fid_json = serde_json::to_string(&fids).unwrap_or_else(|_| "[]".to_string());
    let mut del_req = HttpRequest::post_form(
        del_u.to_string(),
        format!("fidlist={}", url_enc(&fid_json)),
    );
    del_req.ua = Some(BROWSER_HTML_UA.to_string());
    del_req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    del_req.cookie = Some(cookie.to_string());
    del_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let _ = rt.transport.send(del_req).await;
}

async fn delete_baidu_file(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<()> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Ok(());
    }
    let bdstoken =
        baidu::fetch_bdstoken_public(rt, &cookie, "https://pan.baidu.com/disk/main").await;
    let target = vec![format!("/{}/{}", SYNC_DIR_NAME, file_name)];
    baidu::delete_paths(
        rt,
        &target,
        &cookie,
        "https://pan.baidu.com/disk/main",
        &bdstoken,
    )
    .await;
    purge_baidu_sync_recycle(rt, &cookie, &bdstoken).await;
    Ok(())
}

async fn delete_baidu_sync_dir(rt: &NetdiskRuntime) -> AuvResult<()> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Ok(());
    }
    let bdstoken =
        baidu::fetch_bdstoken_public(rt, &cookie, "https://pan.baidu.com/disk/main").await;
    let target = vec![format!("/{}", SYNC_DIR_NAME)];
    baidu::delete_paths(
        rt,
        &target,
        &cookie,
        "https://pan.baidu.com/disk/main",
        &bdstoken,
    )
    .await;
    purge_baidu_sync_recycle(rt, &cookie, &bdstoken).await;
    Ok(())
}

async fn pan123_trash_and_purge_entries(
    rt: &NetdiskRuntime,
    auth_header: &str,
    entries: &[Value],
) {
    if entries.is_empty() {
        return;
    }
    let host = PAN123_API_HOSTS[0];
    let mut trash_req = HttpRequest::post_json(
        format!("{}/b/api/file/trash", host),
        json!({
            "driveId": 0,
            "fileTrashInfoList": entries,
            "operation": true,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut trash_req, auth_header);
    let _ = rt.transport.send(trash_req).await;

    let mut del_req = HttpRequest::post_json(
        format!("{}/b/api/file/delete", host),
        json!({
            "driveId": 0,
            "fileTrashInfoList": entries,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut del_req, auth_header);
    let _ = rt.transport.send(del_req).await;
}

async fn delete_pan123_file(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<()> {
    let Ok(auth_header) = pan123_auth_header(&rt.credentials().pan123_token) else {
        return Ok(());
    };
    let Some(dir_id) = pan123_find_or_create_sync_dir(rt, &auth_header, false).await? else {
        return Ok(());
    };
    let items = pan123_list_dir(rt, &auth_header, dir_id).await?;
    let targets: Vec<Value> = items
        .into_iter()
        .filter(|it| {
            it.get("Type").and_then(|v| v.as_i64()) == Some(0)
                && it.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) == 0
                && it.get("FileName").and_then(|v| v.as_str()) == Some(file_name)
        })
        .collect();
    pan123_trash_and_purge_entries(rt, &auth_header, &targets).await;
    Ok(())
}

async fn delete_pan123_sync_dir(rt: &NetdiskRuntime) -> AuvResult<()> {
    let Ok(auth_header) = pan123_auth_header(&rt.credentials().pan123_token) else {
        return Ok(());
    };
    let root = pan123_list_dir(rt, &auth_header, 0).await?;
    let dirs: Vec<Value> = root
        .into_iter()
        .filter(|it| {
            it.get("Type").and_then(|v| v.as_i64()) == Some(1)
                && it.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) == 0
                && it.get("FileName").and_then(|v| v.as_str()) == Some(SYNC_DIR_NAME)
        })
        .collect();
    pan123_trash_and_purge_entries(rt, &auth_header, &dirs).await;
    Ok(())
}

fn readme_cache_key(rt: &NetdiskRuntime, provider: CloudProvider) -> String {
    let creds = rt.credentials();
    let raw = match provider {
        CloudProvider::Quark => creds.quark_cookie,
        CloudProvider::Uc => creds.uc_cookie,
        CloudProvider::Ali => creds.ali_refresh_token,
        CloudProvider::Baidu => creds.baidu_cookie,
        CloudProvider::Pan123 => creds.pan123_token,
        CloudProvider::Bili => String::new(),
    };
    let prefix: String = raw.chars().take(32).collect();
    format!("sync_readme:{}:{}", provider.as_str(), prefix)
}

async fn ensure_sync_readme_if_missing(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    quark_had_readme: Option<bool>,
) -> AuvResult<()> {
    let cache_key = readme_cache_key(rt, provider);
    if let Ok(g) = rt.temp_dir_cache.lock() {
        if g.contains_key(&cache_key) {
            return Ok(());
        }
    }

    let result: AuvResult<()> = async {
        let already_exists = match provider {
            CloudProvider::Quark => {
                if let Some(has) = quark_had_readme {
                    has
                } else {
                    quark_like_file_exists(rt, QUARK_CFG, SYNC_README_FILE_NAME).await?
                }
            }
            CloudProvider::Uc => {
                if let Some(has) = quark_had_readme {
                    has
                } else {
                    quark_like_file_exists(rt, UC_CFG, SYNC_README_FILE_NAME).await?
                }
            }
            CloudProvider::Ali => ali_file_exists(rt, SYNC_README_FILE_NAME).await?,
            CloudProvider::Baidu => baidu_file_exists(rt, SYNC_README_FILE_NAME).await?,
            CloudProvider::Pan123 => pan123_file_exists(rt, SYNC_README_FILE_NAME).await?,
            CloudProvider::Bili => true,
        };

        if !already_exists {
            match provider {
                CloudProvider::Quark => {
                    let _ = write_quark_like(
                        rt,
                        QUARK_CFG,
                        SYNC_README_FILE_NAME,
                        SYNC_README_CONTENT,
                        Some(Vec::new()),
                    )
                    .await?;
                }
                CloudProvider::Uc => {
                    let _ = write_quark_like(
                        rt,
                        UC_CFG,
                        SYNC_README_FILE_NAME,
                        SYNC_README_CONTENT,
                        Some(Vec::new()),
                    )
                    .await?;
                }
                CloudProvider::Ali => {
                    write_ali(rt, SYNC_README_FILE_NAME, SYNC_README_CONTENT).await?;
                }
                CloudProvider::Baidu => {
                    write_baidu(rt, SYNC_README_FILE_NAME, SYNC_README_CONTENT).await?;
                }
                CloudProvider::Pan123 => {
                    write_pan123(rt, SYNC_README_FILE_NAME, SYNC_README_CONTENT).await?;
                }
                CloudProvider::Bili => {}
            }
        }

        if let Ok(mut g) = rt.temp_dir_cache.lock() {
            g.insert(cache_key, "1".to_string());
        }
        Ok(())
    }
    .await;

    match result {
        Ok(()) => Ok(()),
        Err(err) if is_quota_auv_error(&err) => Err(err),
        // Non-quota helper README errors should not fail an already-committed sync write
        Err(_) => Ok(()),
    }
}

// ============================================================================
// Pure-Rust RFC 1321 MD5, FIPS 180-4 SHA-1, and RFC 1123 GMT HTTP Date
// ============================================================================

pub(crate) fn md5_digest(data: &[u8]) -> [u8; 16] {
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20,
        5, 9, 14, 20, 5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613,
        0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193,
        0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d,
        0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
        0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122,
        0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa,
        0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244,
        0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb,
        0xeb86d391,
    ];

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            m[i] = u32::from_le_bytes([word[0], word[1], word[2], word[3]]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = match i {
                0..=15 => ((b & c) | ((!b) & d), i),
                16..=31 => ((d & b) | ((!d) & c), (5 * i + 1) % 16),
                32..=47 => (b ^ c ^ d, (3 * i + 5) % 16),
                _ => (c ^ (b | (!d)), (7 * i) % 16),
            };
            let temp = a
                .wrapping_add(f)
                .wrapping_add(K[i])
                .wrapping_add(m[g]);
            a = d;
            d = c;
            c = b;
            b = b.wrapping_add(temp.rotate_left(S[i]));
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }

    let mut out = [0u8; 16];
    out[0..4].copy_from_slice(&a0.to_le_bytes());
    out[4..8].copy_from_slice(&b0.to_le_bytes());
    out[8..12].copy_from_slice(&c0.to_le_bytes());
    out[12..16].copy_from_slice(&d0.to_le_bytes());
    out
}

pub(crate) fn md5_hex(data: &[u8]) -> String {
    hex::encode(md5_digest(data))
}

pub(crate) fn sha1_digest(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xefcdab89;
    let mut h2: u32 = 0x98badcfe;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xc3d2e1f0;

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    msg.extend_from_slice(data);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for i in 0..80 {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5a827999u32),
                20..=39 => (b ^ c ^ d, 0x6ed9eba1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8f1bbcdcu32),
                _ => (b ^ c ^ d, 0xca62c1d6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(w[i]);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

pub(crate) fn sha1_hex(data: &[u8]) -> String {
    hex::encode(sha1_digest(data))
}

pub(crate) fn format_http_date_rfc1123(unix_secs: i64) -> String {
    const WDAYS: [&str; 7] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;
    let wday = WDAYS[(days + 4).rem_euclid(7) as usize];

    // Howard Hinnant's civil_from_days algorithm (exact proleptic Gregorian calendar)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        y += 1;
    }

    format!(
        "{}, {:02} {} {:04} {:02}:{:02}:{:02} GMT",
        wday,
        day,
        MONTHS[(month - 1) as usize],
        y,
        hour,
        minute,
        second
    )
}

fn now_http_date_rfc1123() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    format_http_date_rfc1123(secs)
}

// ============================================================================
// 1 & 2. Quark & UC Parameterized OSS Storage
// ============================================================================

#[derive(Clone, Copy)]
struct QuarkLikeConfig {
    provider: CloudProvider,
    api_base: &'static str,
    pr: &'static str,
    ua: &'static str,
    origin: &'static str,
    referer: &'static str,
    display_name: &'static str,
}

const QUARK_CFG: QuarkLikeConfig = QuarkLikeConfig {
    provider: CloudProvider::Quark,
    api_base: QUARK_DRIVE_BASE,
    pr: "ucpro",
    ua: QUARK_CLIENT_UA,
    origin: QUARK_ORIGIN,
    referer: QUARK_REFERER,
    display_name: "夸克网盘",
};

const UC_CFG: QuarkLikeConfig = QuarkLikeConfig {
    provider: CloudProvider::Uc,
    api_base: "https://pc-api.uc.cn/1/clouddrive/",
    pr: "UCBrowser",
    ua: UC_PC_UA,
    origin: UC_DRIVE_ORIGIN,
    referer: UC_DRIVE_REFERER,
    display_name: "UC 网盘",
};

#[derive(Debug, Clone, Deserialize)]
struct QuarkLikeEntry {
    fid: String,
    file_name: String,
    #[serde(default)]
    dir: Option<bool>,
    #[serde(default)]
    file: Option<bool>,
    #[serde(default)]
    updated_at: Option<i64>,
}

impl QuarkLikeEntry {
    fn is_dir(&self) -> bool {
        if let Some(d) = self.dir {
            d
        } else if let Some(f) = self.file {
            !f
        } else {
            false
        }
    }
}

async fn ensure_quark_like_cookie(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
) -> AuvResult<String> {
    let creds = rt.credentials();
    let raw = match cfg.provider {
        CloudProvider::Quark => creds.quark_cookie,
        CloudProvider::Uc => creds.uc_cookie,
        _ => String::new(),
    };
    if raw.trim().is_empty() {
        return Err(AuvError::auth_required(
            cfg.provider,
            format!("请先登录{}", cfg.display_name),
        ));
    }
    let cookie = match cfg.provider {
        CloudProvider::Quark => quark::ensure_fresh_session_cookie(rt, &raw, false).await,
        CloudProvider::Uc => uc::ensure_fresh_session_cookie(rt, &raw, false).await,
        _ => raw,
    };
    if cookie.trim().is_empty() {
        return Err(AuvError::auth_required(
            cfg.provider,
            format!("{}登录已失效，请重新登录", cfg.display_name),
        ));
    }
    Ok(cookie)
}

fn check_quark_like_auth(
    cfg: QuarkLikeConfig,
    http_status: u16,
    val: &Value,
) -> AuvResult<()> {
    if is_upstream_auth_failure(
        http_status,
        val.get("code").and_then(|v| v.as_i64()),
        val.get("status").and_then(|v| v.as_i64()),
        val.get("message").and_then(|v| v.as_str()),
    ) {
        return Err(AuvError::auth_required(
            cfg.provider,
            format!("{}登录已失效，请重新扫码登录", cfg.display_name),
        ));
    }
    Ok(())
}

async fn quark_like_list_dir(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    pdir_fid: &str,
    cookie: &mut String,
) -> AuvResult<Vec<QuarkLikeEntry>> {
    let mut u = Url::parse(&format!("{}file/sort", cfg.api_base))
        .map_err(|e| AuvError::Parse(e.to_string()))?;
    u.query_pairs_mut()
        .append_pair("pr", cfg.pr)
        .append_pair("fr", "pc")
        .append_pair("pdir_fid", pdir_fid)
        .append_pair("_page", "1")
        .append_pair("_size", "100")
        .append_pair("_sort", "file_type:asc,updated_at:desc");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(cfg.ua.to_string());
    req.origin = Some(cfg.origin.to_string());
    req.referer = Some(cfg.referer.to_string());
    req.cookie = Some(cookie.clone());
    req.capture_cookies = true;
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let res = rt.transport.send(req).await?;
    *cookie = rt.sync_rotated_cookie(cfg.provider, cookie, &res.set_cookies);
    let val: Value = res.json().unwrap_or(Value::Null);
    check_quark_like_auth(cfg, res.status, &val)?;
    if is_quota_error_signal(
        res.status,
        val.get("code").and_then(|v| v.as_i64()),
        None,
        val.get("message").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(cfg.provider, cfg.display_name));
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "{}列出目录失败 (HTTP {})",
            cfg.display_name, res.status
        )));
    }
    let list: Vec<QuarkLikeEntry> = val
        .pointer("/data/list")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    Ok(list)
}

async fn quark_like_find_or_create_sync_dir(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    cookie: &mut String,
    create_if_missing: bool,
) -> AuvResult<Option<String>> {
    let prefix: String = cookie.chars().take(48).collect();
    let cache_key = format!("sync_dir:{}:{}", cfg.provider.as_str(), prefix);
    if let Ok(g) = rt.temp_dir_cache.lock() {
        if let Some(hit) = g.get(&cache_key) {
            return Ok(Some(hit.clone()));
        }
    }

    let root = quark_like_list_dir(rt, cfg, "0", cookie).await?;
    if let Some(existing) = root
        .iter()
        .find(|e| e.is_dir() && e.file_name == SYNC_DIR_NAME)
    {
        if let Ok(mut g) = rt.temp_dir_cache.lock() {
            g.insert(cache_key, existing.fid.clone());
        }
        return Ok(Some(existing.fid.clone()));
    }

    if !create_if_missing {
        return Ok(None);
    }

    let mut req = HttpRequest::post_json(
        format!("{}file?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({
            "pdir_fid": "0",
            "file_name": SYNC_DIR_NAME,
            "dir_path": "",
            "dir_init_lock": false,
        })
        .to_string(),
    );
    req.ua = Some(cfg.ua.to_string());
    req.origin = Some(cfg.origin.to_string());
    req.referer = Some(cfg.referer.to_string());
    req.cookie = Some(cookie.clone());
    req.capture_cookies = true;
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let res = rt.transport.send(req).await?;
    *cookie = rt.sync_rotated_cookie(cfg.provider, cookie, &res.set_cookies);
    let val: Value = res.json().unwrap_or(Value::Null);
    check_quark_like_auth(cfg, res.status, &val)?;
    if is_quota_error_signal(
        res.status,
        val.get("code").and_then(|v| v.as_i64()),
        None,
        val.get("message").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(cfg.provider, cfg.display_name));
    }

    if let Some(fid) = val.pointer("/data/fid").and_then(|v| v.as_str()) {
        if !fid.is_empty() {
            if let Ok(mut g) = rt.temp_dir_cache.lock() {
                g.insert(cache_key, fid.to_string());
            }
            return Ok(Some(fid.to_string()));
        }
    }

    // Re-check root in case directory was created concurrently
    let root2 = quark_like_list_dir(rt, cfg, "0", cookie).await?;
    if let Some(existing) = root2
        .iter()
        .find(|e| e.is_dir() && e.file_name == SYNC_DIR_NAME)
    {
        if let Ok(mut g) = rt.temp_dir_cache.lock() {
            g.insert(cache_key, existing.fid.clone());
        }
        return Ok(Some(existing.fid.clone()));
    }

    Err(AuvError::Network(format!(
        "{}创建同步目录 {} 失败",
        cfg.display_name, SYNC_DIR_NAME
    )))
}

async fn read_quark_like(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    file_name: &str,
) -> AuvResult<Option<String>> {
    let mut cookie = ensure_quark_like_cookie(rt, cfg).await?;
    let Some(dir_fid) = quark_like_find_or_create_sync_dir(rt, cfg, &mut cookie, false).await?
    else {
        return Ok(None);
    };

    let entries = match quark_like_list_dir(rt, cfg, &dir_fid, &mut cookie).await {
        Ok(list) => list,
        Err(AuvError::AuthRequired { provider, message }) => {
            return Err(AuvError::AuthRequired { provider, message });
        }
        Err(_) => {
            // Invalidate possibly stale cached sync directory ID and re-check root once
            let prefix: String = cookie.chars().take(48).collect();
            let cache_key = format!("sync_dir:{}:{}", cfg.provider.as_str(), prefix);
            if let Ok(mut g) = rt.temp_dir_cache.lock() {
                g.remove(&cache_key);
            }
            let Some(fresh_dir) =
                quark_like_find_or_create_sync_dir(rt, cfg, &mut cookie, false).await?
            else {
                return Ok(None);
            };
            quark_like_list_dir(rt, cfg, &fresh_dir, &mut cookie).await?
        }
    };
    let mut matches: Vec<QuarkLikeEntry> = entries
        .into_iter()
        .filter(|e| !e.is_dir() && e.file_name == file_name)
        .collect();
    if matches.is_empty() {
        return Ok(None);
    }
    matches.sort_by(|a, b| b.updated_at.unwrap_or(0).cmp(&a.updated_at.unwrap_or(0)));
    let target_fid = &matches[0].fid;

    let mut dl_req = HttpRequest::post_json(
        format!("{}file/download?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({ "fids": [target_fid] }).to_string(),
    );
    dl_req.ua = Some(cfg.ua.to_string());
    dl_req.origin = Some(cfg.origin.to_string());
    dl_req.referer = Some(cfg.referer.to_string());
    dl_req.cookie = Some(cookie.clone());
    dl_req.capture_cookies = true;
    dl_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let dl_res = rt.transport.send(dl_req).await?;
    cookie = rt.sync_rotated_cookie(cfg.provider, &cookie, &dl_res.set_cookies);
    let dl_val: Value = dl_res.json().unwrap_or(Value::Null);
    check_quark_like_auth(cfg, dl_res.status, &dl_val)?;

    let dl_url = dl_val
        .pointer("/data/0/download_url")
        .or_else(|| dl_val.pointer("/data/0/url"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            AuvError::Network(format!(
                "{}获取同步文件下载链接失败",
                cfg.display_name
            ))
        })?;

    let mut get_req = HttpRequest::get(dl_url);
    get_req.ua = Some(cfg.ua.to_string());
    get_req.origin = Some(cfg.origin.to_string());
    get_req.referer = Some(cfg.referer.to_string());
    get_req.cookie = Some(compact_cookie_for_url(&cookie));
    get_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let file_res = rt.transport.send(get_req).await?;
    if file_res.status == 404 {
        return Ok(None);
    }
    if !file_res.is_ok() {
        return Err(AuvError::Network(format!(
            "{}读取同步文件失败 (HTTP {})",
            cfg.display_name, file_res.status
        )));
    }
    Ok(Some(file_res.text()))
}

fn build_oss_object_url(upload_url: &str, bucket: &str, obj_key: &str, query: &str) -> String {
    let raw_host = upload_url
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/');
    let host = if !bucket.is_empty() && !raw_host.starts_with(&format!("{}.", bucket)) {
        format!("{}.{}", bucket, raw_host)
    } else {
        raw_host.to_string()
    };
    let clean_key = obj_key.trim_start_matches('/');
    format!("https://{}/{}?{}", host, clean_key, query)
}

async fn quark_like_upload_auth(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    cookie: &mut String,
    task_id: &str,
    auth_info: &str,
    auth_meta: &str,
) -> AuvResult<String> {
    let mut req = HttpRequest::post_json(
        format!("{}file/upload/auth?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({
            "auth_info": auth_info,
            "auth_meta": auth_meta,
            "task_id": task_id,
        })
        .to_string(),
    );
    req.ua = Some(cfg.ua.to_string());
    req.origin = Some(cfg.origin.to_string());
    req.referer = Some(cfg.referer.to_string());
    req.cookie = Some(cookie.clone());
    req.capture_cookies = true;
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let res = rt.transport.send(req).await?;
    *cookie = rt.sync_rotated_cookie(cfg.provider, cookie, &res.set_cookies);
    let val: Value = res.json().unwrap_or(Value::Null);
    check_quark_like_auth(cfg, res.status, &val)?;
    if is_quota_error_signal(
        res.status,
        val.get("code").and_then(|v| v.as_i64()),
        None,
        val.get("message").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(cfg.provider, cfg.display_name));
    }
    val.pointer("/data/auth_key")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .ok_or_else(|| {
            AuvError::Network(format!("{}获取上传鉴权 auth_key 失败", cfg.display_name))
        })
}

async fn quark_like_delete_fids(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    cookie: &str,
    fids: &[String],
) {
    if fids.is_empty() {
        return;
    }
    let mut req = HttpRequest::post_json(
        format!("{}file/delete?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({
            "action_type": 2,
            "filelist": fids,
            "exclude_fids": [],
        })
        .to_string(),
    );
    req.ua = Some(cfg.ua.to_string());
    req.origin = Some(cfg.origin.to_string());
    req.referer = Some(cfg.referer.to_string());
    req.cookie = Some(cookie.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let _ = rt.transport.send(req).await;
}

async fn quark_like_rename_fid(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    cookie: &str,
    fid: &str,
    new_name: &str,
) {
    if fid.is_empty() || new_name.is_empty() {
        return;
    }
    let mut req = HttpRequest::post_json(
        format!("{}file/rename?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({
            "fid": fid,
            "file_name": new_name,
        })
        .to_string(),
    );
    req.ua = Some(cfg.ua.to_string());
    req.origin = Some(cfg.origin.to_string());
    req.referer = Some(cfg.referer.to_string());
    req.cookie = Some(cookie.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let _ = rt.transport.send(req).await;
}

async fn quark_like_file_exists(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    file_name: &str,
) -> AuvResult<bool> {
    let mut cookie = ensure_quark_like_cookie(rt, cfg).await?;
    let Some(dir_fid) = quark_like_find_or_create_sync_dir(rt, cfg, &mut cookie, false).await?
    else {
        return Ok(false);
    };
    let entries = quark_like_list_dir(rt, cfg, &dir_fid, &mut cookie).await?;
    Ok(entries.iter().any(|e| !e.is_dir() && e.file_name == file_name))
}

async fn write_quark_like(
    rt: &NetdiskRuntime,
    cfg: QuarkLikeConfig,
    file_name: &str,
    content: &str,
    prelisted_entries: Option<Vec<QuarkLikeEntry>>,
) -> AuvResult<bool> {
    let mut cookie = ensure_quark_like_cookie(rt, cfg).await?;
    let dir_fid = quark_like_find_or_create_sync_dir(rt, cfg, &mut cookie, true)
        .await?
        .ok_or_else(|| {
            AuvError::Network(format!("{}无法定位同步目录", cfg.display_name))
        })?;

    // Snapshot existing same-name file IDs so we clean them up ONLY after the new upload finishes
    let existing = match prelisted_entries {
        Some(list) => list,
        None => quark_like_list_dir(rt, cfg, &dir_fid, &mut cookie).await?,
    };
    let had_readme = existing
        .iter()
        .any(|e| !e.is_dir() && e.file_name == SYNC_README_FILE_NAME);
    let old_fids: Vec<String> = existing
        .into_iter()
        .filter(|e| !e.is_dir() && e.file_name == file_name)
        .map(|e| e.fid)
        .collect();

    let bytes = content.as_bytes();
    let size = bytes.len() as u64;
    let file_md5 = md5_hex(bytes);
    let file_sha1 = sha1_hex(bytes);
    let now_ms = now_unix_ms();
    let mime_type = sync_file_mime_type(file_name);

    // Step 1: file/upload/pre
    let mut pre_req = HttpRequest::post_json(
        format!("{}file/upload/pre?pr={}&fr=pc", cfg.api_base, cfg.pr),
        json!({
            "ccp_hash_update": true,
            "dir_name": "",
            "file_name": file_name,
            "format_type": mime_type,
            "l_created_at": now_ms,
            "l_updated_at": now_ms,
            "pdir_fid": dir_fid,
            "size": size,
        })
        .to_string(),
    );
    pre_req.ua = Some(cfg.ua.to_string());
    pre_req.origin = Some(cfg.origin.to_string());
    pre_req.referer = Some(cfg.referer.to_string());
    pre_req.cookie = Some(cookie.clone());
    pre_req.capture_cookies = true;
    pre_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let pre_res = rt.transport.send(pre_req).await?;
    cookie = rt.sync_rotated_cookie(cfg.provider, &cookie, &pre_res.set_cookies);
    let pre_val: Value = pre_res.json().unwrap_or(Value::Null);
    check_quark_like_auth(cfg, pre_res.status, &pre_val)?;
    if is_quota_error_signal(
        pre_res.status,
        pre_val.get("code").and_then(|v| v.as_i64()),
        None,
        pre_val
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(cfg.provider, cfg.display_name));
    }
    if !pre_res.is_ok()
        || pre_val
            .get("code")
            .and_then(|v| v.as_i64())
            .map(|c| c != 0)
            .unwrap_or(false)
    {
        return Err(AuvError::Network(format!(
            "{}预上传失败: {}",
            cfg.display_name,
            pre_val
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown error")
        )));
    }

    let mut new_fid = pre_val
        .pointer("/data/fid")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut actual_name = pre_val
        .pointer("/data/file_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let pre_finished = pre_val
        .pointer("/data/finish")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !pre_finished {
        let task_id = pre_val
            .pointer("/data/task_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let upload_id = pre_val
            .pointer("/data/upload_id")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let obj_key = pre_val
            .pointer("/data/obj_key")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let bucket = pre_val
            .pointer("/data/bucket")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let upload_url = pre_val
            .pointer("/data/upload_url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let auth_info = pre_val
            .pointer("/data/auth_info")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let callback_val = pre_val.pointer("/data/callback").cloned();

        // Step 2: file/update/hash (MD5 + SHA1 rapid upload check)
        let mut hash_req = HttpRequest::post_json(
            format!("{}file/update/hash?pr={}&fr=pc", cfg.api_base, cfg.pr),
            json!({
                "task_id": task_id,
                "md5": file_md5,
                "sha1": file_sha1,
            })
            .to_string(),
        );
        hash_req.ua = Some(cfg.ua.to_string());
        hash_req.origin = Some(cfg.origin.to_string());
        hash_req.referer = Some(cfg.referer.to_string());
        hash_req.cookie = Some(cookie.clone());
        hash_req.capture_cookies = true;
        hash_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

        let hash_res = rt.transport.send(hash_req).await?;
        cookie = rt.sync_rotated_cookie(cfg.provider, &cookie, &hash_res.set_cookies);
        let hash_val: Value = hash_res.json().unwrap_or(Value::Null);
        check_quark_like_auth(cfg, hash_res.status, &hash_val)?;

        let hash_finished = hash_val
            .pointer("/data/finish")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if let Some(f) = hash_val.pointer("/data/fid").and_then(|v| v.as_str()) {
            if !f.is_empty() {
                new_fid = f.to_string();
            }
        }
        if let Some(n) = hash_val.pointer("/data/file_name").and_then(|v| v.as_str()) {
            if !n.is_empty() {
                actual_name = n.to_string();
            }
        }

        if !hash_finished {
            if upload_url.is_empty() || obj_key.is_empty() || upload_id.is_empty() {
                return Err(AuvError::Network(format!(
                    "{}预上传缺少 OSS 上传参数",
                    cfg.display_name
                )));
            }

            // Step 3a: file/upload/auth for Part 1 PUT
            let clean_obj_key = obj_key.trim_start_matches('/');
            let gmt_date = now_http_date_rfc1123();
            let put_query = format!("partNumber=1&uploadId={}", upload_id);
            let put_auth_meta = format!(
                "PUT\n\n{}\n{}\nx-oss-date:{}\nx-oss-user-agent:{}\n/{}/{}?{}",
                mime_type, gmt_date, gmt_date, OSS_USER_AGENT, bucket, clean_obj_key, put_query
            );
            let put_auth_key = quark_like_upload_auth(
                rt,
                cfg,
                &mut cookie,
                &task_id,
                &auth_info,
                &put_auth_meta,
            )
            .await?;

            // Step 3b: OSS PUT Part 1
            let oss_put_url = build_oss_object_url(&upload_url, &bucket, clean_obj_key, &put_query);
            let mut put_req = HttpRequest::put_bytes(
                oss_put_url,
                bytes.to_vec(),
                Some(mime_type.to_string()),
            );
            put_req.ua = Some(cfg.ua.to_string());
            put_req.origin = Some(cfg.origin.to_string());
            put_req.referer = Some(cfg.referer.to_string());
            put_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
            put_req
                .extra_headers
                .insert("Authorization".to_string(), put_auth_key);
            put_req
                .extra_headers
                .insert("x-oss-date".to_string(), gmt_date);
            put_req
                .extra_headers
                .insert("x-oss-user-agent".to_string(), OSS_USER_AGENT.to_string());

            let put_res = rt.transport.send(put_req).await?;
            if !put_res.is_ok() {
                return Err(AuvError::Network(format!(
                    "{} OSS 分片上传失败 (HTTP {})",
                    cfg.display_name, put_res.status
                )));
            }
            let etag = put_res
                .header("etag")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("\"{}\"", file_md5.to_ascii_uppercase()));

            // Step 4: OSS CompleteMultipartUpload XML POST
            let xml_body = format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<CompleteMultipartUpload>\n<Part>\n<PartNumber>1</PartNumber>\n<ETag>{}</ETag>\n</Part>\n</CompleteMultipartUpload>",
                etag
            );
            let xml_md5_b64 = BASE64_STD.encode(md5_digest(xml_body.as_bytes()));
            let callback_b64 = callback_val
                .filter(|v| v.is_object() && !v.as_object().map(|o| o.is_empty()).unwrap_or(true))
                .and_then(|v| serde_json::to_string(&v).ok())
                .map(|s| BASE64_STD.encode(s.as_bytes()));

            let gmt_date2 = now_http_date_rfc1123();
            let complete_query = format!("uploadId={}", upload_id);
            let complete_auth_meta = if let Some(ref cb) = callback_b64 {
                format!(
                    "POST\n{}\napplication/xml\n{}\nx-oss-callback:{}\nx-oss-date:{}\nx-oss-user-agent:{}\n/{}/{}?{}",
                    xml_md5_b64,
                    gmt_date2,
                    cb,
                    gmt_date2,
                    OSS_USER_AGENT,
                    bucket,
                    clean_obj_key,
                    complete_query
                )
            } else {
                format!(
                    "POST\n{}\napplication/xml\n{}\nx-oss-date:{}\nx-oss-user-agent:{}\n/{}/{}?{}",
                    xml_md5_b64,
                    gmt_date2,
                    gmt_date2,
                    OSS_USER_AGENT,
                    bucket,
                    clean_obj_key,
                    complete_query
                )
            };
            let complete_auth_key = quark_like_upload_auth(
                rt,
                cfg,
                &mut cookie,
                &task_id,
                &auth_info,
                &complete_auth_meta,
            )
            .await?;

            let oss_complete_url =
                build_oss_object_url(&upload_url, &bucket, clean_obj_key, &complete_query);
            let mut comp_req = HttpRequest::post_bytes(
                oss_complete_url,
                xml_body.into_bytes(),
                Some("application/xml".to_string()),
            );
            comp_req.ua = Some(cfg.ua.to_string());
            comp_req.origin = Some(cfg.origin.to_string());
            comp_req.referer = Some(cfg.referer.to_string());
            comp_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
            comp_req
                .extra_headers
                .insert("Authorization".to_string(), complete_auth_key);
            comp_req
                .extra_headers
                .insert("Content-MD5".to_string(), xml_md5_b64);
            comp_req
                .extra_headers
                .insert("x-oss-date".to_string(), gmt_date2);
            comp_req
                .extra_headers
                .insert("x-oss-user-agent".to_string(), OSS_USER_AGENT.to_string());
            if let Some(cb) = callback_b64 {
                comp_req
                    .extra_headers
                    .insert("x-oss-callback".to_string(), cb);
            }

            let comp_res = rt.transport.send(comp_req).await?;
            if !comp_res.is_ok() {
                return Err(AuvError::Network(format!(
                    "{} OSS 合并分片失败 (HTTP {})",
                    cfg.display_name, comp_res.status
                )));
            }

            // Step 5: file/upload/finish
            let mut fin_req = HttpRequest::post_json(
                format!("{}file/upload/finish?pr={}&fr=pc", cfg.api_base, cfg.pr),
                json!({
                    "obj_key": obj_key,
                    "task_id": task_id,
                })
                .to_string(),
            );
            fin_req.ua = Some(cfg.ua.to_string());
            fin_req.origin = Some(cfg.origin.to_string());
            fin_req.referer = Some(cfg.referer.to_string());
            fin_req.cookie = Some(cookie.clone());
            fin_req.capture_cookies = true;
            fin_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

            let fin_res = rt.transport.send(fin_req).await?;
            cookie = rt.sync_rotated_cookie(cfg.provider, &cookie, &fin_res.set_cookies);
            let fin_val: Value = fin_res.json().unwrap_or(Value::Null);
            check_quark_like_auth(cfg, fin_res.status, &fin_val)?;
            if is_quota_error_signal(
                fin_res.status,
                fin_val.get("code").and_then(|v| v.as_i64()),
                None,
                fin_val
                    .get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
            ) {
                return Err(quota_exceeded_error(cfg.provider, cfg.display_name));
            }
            if !fin_res.is_ok()
                || fin_val
                    .get("code")
                    .and_then(|v| v.as_i64())
                    .map(|c| c != 0)
                    .unwrap_or(false)
            {
                return Err(AuvError::Network(format!(
                    "{}完成上传失败: {}",
                    cfg.display_name,
                    fin_val
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown error")
                )));
            }
            if let Some(f) = fin_val.pointer("/data/fid").and_then(|v| v.as_str()) {
                if !f.is_empty() {
                    new_fid = f.to_string();
                }
            }
            if let Some(n) = fin_val.pointer("/data/file_name").and_then(|v| v.as_str()) {
                if !n.is_empty() {
                    actual_name = n.to_string();
                }
            }
        }
    }

    // Step 6: Delete superseded same-name file IDs safely AFTER the new file is committed
    let stale_fids: Vec<String> = old_fids
        .into_iter()
        .filter(|fid| fid != &new_fid)
        .collect();
    if !stale_fids.is_empty() {
        quark_like_delete_fids(rt, cfg, &cookie, &stale_fids).await;
    }
    if !new_fid.is_empty() && !actual_name.is_empty() && actual_name != file_name {
        quark_like_rename_fid(rt, cfg, &cookie, &new_fid, file_name).await;
    }

    Ok(had_readme)
}

// ============================================================================
// 3. Ali (阿里云盘)
// ============================================================================

async fn get_ali_session(rt: &NetdiskRuntime) -> AuvResult<AliSession> {
    let refresh_token = rt.credentials().ali_refresh_token;
    if refresh_token.trim().is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            "请先登录阿里云盘",
        ));
    }
    let key: String = refresh_token.chars().take(32).collect();
    if let Ok(g) = rt.ali_session_cache.lock() {
        if let Some(hit) = g.get(&key) {
            if hit.expires_at > Instant::now() {
                return Ok(hit.clone());
            }
        }
    }

    let mut req = HttpRequest::post_json(
        "https://auth.aliyundrive.com/v2/account/token",
        json!({
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
        })
        .to_string(),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(access_token) = val.get("access_token").and_then(|v| v.as_str()) else {
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            val.get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("阿里云盘登录已过期，请重新扫码登录"),
        ));
    };
    if let Some(new_rt) = val.get("refresh_token").and_then(|v| v.as_str()) {
        if !new_rt.is_empty() && new_rt != refresh_token {
            rt.update_credentials(|c| c.ali_refresh_token = new_rt.to_string());
        }
    }
    let default_drive_id = val
        .get("default_drive_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let resource_drive_id = val
        .get("resource_drive_id")
        .and_then(|v| v.as_str())
        .unwrap_or(&default_drive_id)
        .to_string();
    let session = AliSession {
        access_token: access_token.to_string(),
        default_drive_id,
        resource_drive_id,
        expires_at: Instant::now() + Duration::from_secs(10 * 60),
    };
    if let Ok(mut g) = rt.ali_session_cache.lock() {
        g.insert(key, session.clone());
    }
    Ok(session)
}

fn ali_sync_drive_id(session: &AliSession) -> &str {
    if !session.default_drive_id.is_empty() {
        &session.default_drive_id
    } else {
        &session.resource_drive_id
    }
}

async fn ali_post_json(
    rt: &NetdiskRuntime,
    access_token: &str,
    path: &str,
    body: Value,
) -> AuvResult<Value> {
    let url = format!("{}{}", ALI_API_HOSTS[1], path);
    let mut req = HttpRequest::post_json(url, body.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(ALI_ORIGIN.to_string());
    req.referer = Some(format!("{}/", ALI_ORIGIN));
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    req.extra_headers.insert(
        "Authorization".to_string(),
        format!("Bearer {}", access_token),
    );
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    if res.status == 401
        || val
            .get("code")
            .and_then(|v| v.as_str())
            .map(|c| c.eq_ignore_ascii_case("AccessTokenInvalid") || c.eq_ignore_ascii_case("AccessTokenExpired"))
            .unwrap_or(false)
    {
        if let Ok(mut g) = rt.ali_session_cache.lock() {
            g.clear();
        }
        return Err(AuvError::auth_required(
            CloudProvider::Ali,
            "阿里云盘登录已失效，请重新扫码登录",
        ));
    }
    if is_quota_error_signal(
        res.status,
        None,
        val.get("code").and_then(|v| v.as_str()),
        val.get("message").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(CloudProvider::Ali, "阿里云盘"));
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "阿里云盘请求失败 (HTTP {}): {}",
            res.status,
            val.get("message")
                .and_then(|v| v.as_str())
                .or_else(|| val.get("code").and_then(|v| v.as_str()))
                .unwrap_or("")
        )));
    }
    Ok(val)
}

async fn ali_find_or_create_sync_dir(
    rt: &NetdiskRuntime,
    session: &AliSession,
    create_if_missing: bool,
) -> AuvResult<Option<String>> {
    let drive_id = ali_sync_drive_id(session);
    if drive_id.is_empty() {
        return Err(AuvError::Other("阿里云盘缺少 default_drive_id".into()));
    }
    let cache_key = format!("sync_dir:ali:{}", drive_id);
    if let Ok(g) = rt.temp_dir_cache.lock() {
        if let Some(hit) = g.get(&cache_key) {
            return Ok(Some(hit.clone()));
        }
    }

    let list_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/list",
        json!({
            "drive_id": drive_id,
            "parent_file_id": "root",
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        }),
    )
    .await?;

    if let Some(items) = list_val.get("items").and_then(|v| v.as_array()) {
        for item in items {
            if item.get("type").and_then(|v| v.as_str()) == Some("folder")
                && item.get("name").and_then(|v| v.as_str()) == Some(SYNC_DIR_NAME)
            {
                if let Some(fid) = item.get("file_id").and_then(|v| v.as_str()) {
                    if let Ok(mut g) = rt.temp_dir_cache.lock() {
                        g.insert(cache_key, fid.to_string());
                    }
                    return Ok(Some(fid.to_string()));
                }
            }
        }
    }

    if !create_if_missing {
        return Ok(None);
    }

    let create_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/createWithFolders",
        json!({
            "drive_id": drive_id,
            "parent_file_id": "root",
            "name": SYNC_DIR_NAME,
            "type": "folder",
            "check_name_mode": "refuse",
        }),
    )
    .await?;

    if let Some(fid) = create_val.get("file_id").and_then(|v| v.as_str()) {
        if !fid.is_empty() {
            if let Ok(mut g) = rt.temp_dir_cache.lock() {
                g.insert(cache_key, fid.to_string());
            }
            return Ok(Some(fid.to_string()));
        }
    }

    Err(AuvError::Network("阿里云盘创建同步目录失败".into()))
}

async fn read_ali(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<Option<String>> {
    let session = get_ali_session(rt).await?;
    let drive_id = ali_sync_drive_id(&session);
    let Some(dir_id) = ali_find_or_create_sync_dir(rt, &session, false).await? else {
        return Ok(None);
    };

    let list_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/list",
        json!({
            "drive_id": drive_id,
            "parent_file_id": dir_id,
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        }),
    )
    .await?;

    let target_file_id = list_val
        .get("items")
        .and_then(|v| v.as_array())
        .and_then(|items| {
            items.iter().find_map(|item| {
                if item.get("type").and_then(|v| v.as_str()) == Some("file")
                    && item.get("name").and_then(|v| v.as_str()) == Some(file_name)
                {
                    item.get("file_id")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                } else {
                    None
                }
            })
        });

    let Some(file_id) = target_file_id else {
        return Ok(None);
    };

    let dl_val = ali_post_json(
        rt,
        &session.access_token,
        "/v2/file/get_download_url",
        json!({
            "drive_id": drive_id,
            "file_id": file_id,
            "expire_sec": 300,
        }),
    )
    .await?;

    let dl_url = dl_val
        .get("url")
        .or_else(|| dl_val.get("download_url"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("阿里云盘获取下载链接失败".into()))?;

    let mut req = HttpRequest::get(dl_url);
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some(format!("{}/", ALI_ORIGIN));
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let res = rt.transport.send(req).await?;
    if res.status == 404 {
        return Ok(None);
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "阿里云盘下载同步文件失败 (HTTP {})",
            res.status
        )));
    }
    Ok(Some(res.text()))
}

async fn ali_file_exists(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<bool> {
    let session = get_ali_session(rt).await?;
    let drive_id = ali_sync_drive_id(&session);
    let Some(dir_id) = ali_find_or_create_sync_dir(rt, &session, false).await? else {
        return Ok(false);
    };
    let list_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/list",
        json!({
            "drive_id": drive_id,
            "parent_file_id": dir_id,
            "limit": 100,
            "order_by": "updated_at",
            "order_direction": "DESC",
        }),
    )
    .await?;
    let found = list_val
        .get("items")
        .and_then(|v| v.as_array())
        .map(|items| {
            items.iter().any(|item| {
                item.get("type").and_then(|v| v.as_str()) == Some("file")
                    && item.get("name").and_then(|v| v.as_str()) == Some(file_name)
            })
        })
        .unwrap_or(false);
    Ok(found)
}

async fn write_ali(rt: &NetdiskRuntime, file_name: &str, content: &str) -> AuvResult<()> {
    let session = get_ali_session(rt).await?;
    let drive_id = ali_sync_drive_id(&session);
    let dir_id = ali_find_or_create_sync_dir(rt, &session, true)
        .await?
        .ok_or_else(|| AuvError::Network("阿里云盘无法定位同步目录".into()))?;

    let bytes = content.as_bytes();
    let create_val = ali_post_json(
        rt,
        &session.access_token,
        "/adrive/v2/file/createWithFolders",
        json!({
            "drive_id": drive_id,
            "parent_file_id": dir_id,
            "name": file_name,
            "type": "file",
            "check_name_mode": "overwrite",
            "size": bytes.len(),
            "part_info_list": [{ "part_number": 1 }],
        }),
    )
    .await?;

    if create_val
        .get("rapid_upload")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Ok(());
    }

    let file_id = create_val
        .get("file_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("阿里云盘创建文件缺少 file_id".into()))?;
    let upload_id = create_val
        .get("upload_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("阿里云盘创建文件缺少 upload_id".into()))?;
    let upload_url = create_val
        .pointer("/part_info_list/0/upload_url")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("阿里云盘创建文件缺少预签名 upload_url".into()))?;

    let mut put_req = HttpRequest::put_bytes(upload_url, bytes.to_vec(), None);
    put_req.ua = Some(BROWSER_HTML_UA.to_string());
    put_req.referer = Some(format!("{}/", ALI_ORIGIN));
    put_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let put_res = rt.transport.send(put_req).await?;
    if !put_res.is_ok() {
        return Err(AuvError::Network(format!(
            "阿里云盘上传同步文件内容失败 (HTTP {})",
            put_res.status
        )));
    }

    let _ = ali_post_json(
        rt,
        &session.access_token,
        "/v2/file/complete",
        json!({
            "drive_id": drive_id,
            "file_id": file_id,
            "upload_id": upload_id,
        }),
    )
    .await?;

    Ok(())
}

// ============================================================================
// 4. Baidu (百度网盘)
// ============================================================================

async fn baidu_fetch_bdstoken(rt: &NetdiskRuntime, cookie: &str) -> String {
    let mut u = Url::parse("https://pan.baidu.com/api/gettemplatevariable").unwrap();
    u.query_pairs_mut()
        .append_pair("fields", r#"["bdstoken"]"#)
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    if let Ok(res) = rt.transport.send(req).await {
        let val: Value = res.json().unwrap_or(Value::Null);
        return val
            .pointer("/result/bdstoken")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }
    String::new()
}

async fn baidu_ensure_sync_dir(rt: &NetdiskRuntime, cookie: &str) -> AuvResult<()> {
    let dir_path = format!("/{}", SYNC_DIR_NAME);
    let bdstoken = baidu_fetch_bdstoken(rt, cookie).await;
    let mut u = Url::parse("https://pan.baidu.com/api/create").unwrap();
    u.query_pairs_mut()
        .append_pair("a", "commit")
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");
    if !bdstoken.is_empty() {
        u.query_pairs_mut().append_pair("bdstoken", &bdstoken);
    }

    let mut req = HttpRequest::post_form(
        u.to_string(),
        format!("path={}&isdir=1&block_list=%5B%5D", url_enc(&dir_path)),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie.to_string());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    if matches!(val.get("errno").and_then(|v| v.as_i64()), Some(-6) | Some(-4))
        || res.status == 401
    {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    if is_quota_error_signal(
        res.status,
        val.get("errno").and_then(|v| v.as_i64()),
        None,
        val.get("errmsg").and_then(|v| v.as_str()).unwrap_or(""),
    ) {
        return Err(quota_exceeded_error(CloudProvider::Baidu, "百度网盘"));
    }
    Ok(())
}

async fn baidu_file_exists(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<bool> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Ok(false);
    }
    let dir_path = format!("/{}", SYNC_DIR_NAME);
    let mut u = Url::parse("https://pan.baidu.com/api/list").unwrap();
    u.query_pairs_mut()
        .append_pair("dir", &dir_path)
        .append_pair("web", "1")
        .append_pair("channel", "chunlei")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0")
        .append_pair("num", "100")
        .append_pair("page", "1");
    let mut req = HttpRequest::get(u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie);
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let res = rt.transport.send(req).await?;
    if !res.is_ok() {
        return Ok(false);
    }
    let val: Value = res.json().unwrap_or(Value::Null);
    let found = val
        .get("list")
        .and_then(|v| v.as_array())
        .map(|items| {
            items.iter().any(|item| {
                item.get("isdir").and_then(|v| v.as_i64()).unwrap_or(0) == 0
                    && item.get("server_filename").and_then(|v| v.as_str()) == Some(file_name)
            })
        })
        .unwrap_or(false);
    Ok(found)
}

fn is_baidu_pcs_not_found(status: u16, body_text: &str) -> bool {
    if status == 404 {
        return true;
    }
    if let Ok(val) = serde_json::from_str::<Value>(body_text) {
        if matches!(
            val.get("error_code").and_then(|v| v.as_i64()),
            Some(31066) | Some(31061)
        ) {
            return true;
        }
    }
    false
}

fn is_baidu_pcs_auth_error(status: u16, body_text: &str) -> bool {
    if status == 401 {
        return true;
    }
    if let Ok(val) = serde_json::from_str::<Value>(body_text) {
        if matches!(
            val.get("error_code").and_then(|v| v.as_i64()),
            Some(31045) | Some(31023) | Some(-6)
        ) {
            return true;
        }
    }
    false
}

async fn read_baidu(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<Option<String>> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "请先登录百度网盘",
        ));
    }

    let remote_path = format!("/{}/{}", SYNC_DIR_NAME, file_name);
    let mut dl_u = Url::parse("https://d.pcs.baidu.com/rest/2.0/pcs/file").unwrap();
    dl_u.query_pairs_mut()
        .append_pair("method", "download")
        .append_pair("app_id", "250528")
        .append_pair("path", &remote_path);

    let mut req = HttpRequest::get(dl_u.to_string());
    req.ua = Some("netdisk;P2SP;3.0.0.8".to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie.clone());
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    if let Ok(res) = rt.transport.send(req).await {
        let txt = res.text();
        if is_baidu_pcs_auth_error(res.status, &txt) {
            return Err(AuvError::auth_required(
                CloudProvider::Baidu,
                "百度网盘登录已失效，请重新扫码登录",
            ));
        }
        if is_baidu_pcs_not_found(res.status, &txt) {
            return Ok(None);
        }
        if res.is_ok() {
            let has_pcs_error = serde_json::from_str::<Value>(&txt)
                .ok()
                .and_then(|v| v.get("error_code").and_then(|c| c.as_i64()))
                .map(|c| c != 0)
                .unwrap_or(false);
            if !has_pcs_error {
                return Ok(Some(txt));
            }
        }
    }

    // Fallback: api/filemetas dlink
    let mut meta_u = Url::parse("https://pan.baidu.com/api/filemetas").unwrap();
    meta_u
        .query_pairs_mut()
        .append_pair("dlink", "1")
        .append_pair("target", &format!(r#"["{}"]"#, remote_path))
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0");

    let mut meta_req = HttpRequest::get(meta_u.to_string());
    meta_req.ua = Some("netdisk;P2SP;3.0.0.8".to_string());
    meta_req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    meta_req.cookie = Some(cookie.clone());
    meta_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let meta_res = rt.transport.send(meta_req).await?;
    let meta_val: Value = meta_res.json().unwrap_or(Value::Null);
    if matches!(
        meta_val.get("errno").and_then(|v| v.as_i64()),
        Some(-6) | Some(-4)
    ) || meta_res.status == 401
    {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }

    let Some(dlink) = meta_val
        .pointer("/info/0/dlink")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };

    let mut fb_req = HttpRequest::get(dlink);
    fb_req.ua = Some("netdisk;P2SP;3.0.0.8".to_string());
    fb_req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    fb_req.cookie = Some(cookie);
    fb_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let fb_res = rt.transport.send(fb_req).await?;
    if fb_res.status == 404 {
        return Ok(None);
    }
    if !fb_res.is_ok() {
        return Err(AuvError::Network(format!(
            "百度网盘回退下载同步文件失败 (HTTP {})",
            fb_res.status
        )));
    }
    Ok(Some(fb_res.text()))
}

async fn write_baidu(rt: &NetdiskRuntime, file_name: &str, content: &str) -> AuvResult<()> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "请先登录百度网盘",
        ));
    }

    baidu_ensure_sync_dir(rt, &cookie).await?;

    let remote_path = format!("/{}/{}", SYNC_DIR_NAME, file_name);
    let mut up_u = Url::parse("https://c.pcs.baidu.com/rest/2.0/pcs/file").unwrap();
    up_u.query_pairs_mut()
        .append_pair("method", "upload")
        .append_pair("app_id", "250528")
        .append_pair("path", &remote_path)
        .append_pair("ondup", "overwrite");

    let boundary = format!("----AuvSyncBoundary{:x}", now_unix_ms());
    let mut multipart = Vec::with_capacity(content.len() + 256);
    multipart.extend_from_slice(
        format!(
            "--{}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n",
            boundary,
            file_name,
            sync_file_mime_type(file_name)
        )
        .as_bytes(),
    );
    multipart.extend_from_slice(content.as_bytes());
    multipart.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());

    let mut req = HttpRequest::post_bytes(
        up_u.to_string(),
        multipart,
        Some(format!("multipart/form-data; boundary={}", boundary)),
    );
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie);
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);

    let res = rt.transport.send(req).await?;
    let txt = res.text();
    if is_baidu_pcs_auth_error(res.status, &txt) {
        return Err(AuvError::auth_required(
            CloudProvider::Baidu,
            "百度网盘登录已失效，请重新扫码登录",
        ));
    }
    if let Ok(val) = serde_json::from_str::<Value>(&txt) {
        let code = val
            .get("error_code")
            .and_then(|v| v.as_i64())
            .or_else(|| val.get("errno").and_then(|v| v.as_i64()));
        let msg = val
            .get("error_msg")
            .and_then(|v| v.as_str())
            .or_else(|| val.get("errmsg").and_then(|v| v.as_str()))
            .unwrap_or(&txt);
        if is_quota_error_signal(res.status, code, None, msg) {
            return Err(quota_exceeded_error(CloudProvider::Baidu, "百度网盘"));
        }
        if let Some(ec) = code {
            if ec != 0 {
                return Err(AuvError::Network(format!(
                    "百度网盘上传返回错误 ({}): {}",
                    ec, msg
                )));
            }
        }
    } else if is_quota_error_signal(res.status, None, None, &txt) {
        return Err(quota_exceeded_error(CloudProvider::Baidu, "百度网盘"));
    }
    if !res.is_ok() {
        return Err(AuvError::Network(format!(
            "百度网盘上传同步文件失败 (HTTP {}): {}",
            res.status, txt
        )));
    }
    Ok(())
}

// ============================================================================
// 5. Pan123 (123云盘)
// ============================================================================

fn pan123_auth_header(raw_token: &str) -> AuvResult<String> {
    let trimmed = raw_token.trim();
    if trimmed.is_empty() {
        return Err(AuvError::auth_required(
            CloudProvider::Pan123,
            "请先登录 123 云盘",
        ));
    }
    if trimmed.starts_with("Bearer ") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("Bearer {}", trimmed))
    }
}

fn attach_pan123_headers(req: &mut HttpRequest, auth_header: &str) {
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(PAN123_ORIGIN.to_string());
    req.referer = Some(format!("{}/", PAN123_ORIGIN));
    req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    req.extra_headers
        .insert("Authorization".to_string(), auth_header.to_string());
    req.extra_headers
        .insert("platform".to_string(), "web".to_string());
    req.extra_headers
        .insert("App-Version".to_string(), "3".to_string());
}

fn check_pan123_response(http_status: u16, val: &Value, op: &str) -> AuvResult<()> {
    let code = val.get("code").and_then(|v| v.as_i64());
    if http_status == 401 || code == Some(401) {
        return Err(AuvError::auth_required(
            CloudProvider::Pan123,
            "123 云盘登录已失效，请重新登录",
        ));
    }
    let msg = val.get("message").and_then(|v| v.as_str()).unwrap_or("");
    if is_quota_error_signal(http_status, code, None, msg) {
        return Err(quota_exceeded_error(CloudProvider::Pan123, "123 云盘"));
    }
    if !((200..300).contains(&http_status)) {
        return Err(AuvError::Network(format!(
            "123 云盘{}失败 (HTTP {})",
            op, http_status
        )));
    }
    if let Some(c) = code {
        if c != 0 {
            return Err(AuvError::Network(format!(
                "123 云盘{}失败 (code {}): {}",
                op, c, msg
            )));
        }
    }
    Ok(())
}

fn value_as_i64(v: Option<&Value>) -> Option<i64> {
    let v = v?;
    v.as_i64()
        .or_else(|| v.as_u64().map(|u| u as i64))
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

async fn pan123_list_dir(
    rt: &NetdiskRuntime,
    auth_header: &str,
    parent_file_id: i64,
) -> AuvResult<Vec<Value>> {
    let host = PAN123_API_HOSTS[0];
    let mut u = Url::parse(&format!("{}/b/api/file/list/new", host))
        .map_err(|e| AuvError::Parse(e.to_string()))?;
    u.query_pairs_mut()
        .append_pair("driveId", "0")
        .append_pair("limit", "100")
        .append_pair("next", "0")
        .append_pair("orderBy", "file_id")
        .append_pair("orderDirection", "desc")
        .append_pair("parentFileId", &parent_file_id.to_string())
        .append_pair("trashed", "false")
        .append_pair("SearchData", "")
        .append_pair("Page", "1")
        .append_pair("OnlyLookAbnormalFile", "0");

    let mut req = HttpRequest::get(u.to_string());
    attach_pan123_headers(&mut req, auth_header);
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    check_pan123_response(res.status, &val, "列出目录")?;

    Ok(val
        .pointer("/data/InfoList")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default())
}

async fn pan123_find_or_create_sync_dir(
    rt: &NetdiskRuntime,
    auth_header: &str,
    create_if_missing: bool,
) -> AuvResult<Option<i64>> {
    let prefix: String = auth_header.chars().take(40).collect();
    let cache_key = format!("sync_dir:pan123:{}", prefix);
    if let Ok(g) = rt.temp_dir_cache.lock() {
        if let Some(hit) = g.get(&cache_key).and_then(|s| s.parse::<i64>().ok()) {
            return Ok(Some(hit));
        }
    }

    let root = pan123_list_dir(rt, auth_header, 0).await?;
    for item in &root {
        let is_dir = item.get("Type").and_then(|v| v.as_i64()) == Some(1);
        let trashed = item.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) != 0;
        let name = item.get("FileName").and_then(|v| v.as_str()).unwrap_or("");
        if is_dir && !trashed && name == SYNC_DIR_NAME {
            if let Some(fid) = value_as_i64(item.get("FileId")) {
                if let Ok(mut g) = rt.temp_dir_cache.lock() {
                    g.insert(cache_key, fid.to_string());
                }
                return Ok(Some(fid));
            }
        }
    }

    if !create_if_missing {
        return Ok(None);
    }

    let host = PAN123_API_HOSTS[0];
    let mut req = HttpRequest::post_json(
        format!("{}/b/api/file/upload_request", host),
        json!({
            "driveId": 0,
            "etag": "",
            "fileName": SYNC_DIR_NAME,
            "parentFileId": 0,
            "size": 0,
            "type": 1,
            "duplicate": 1,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut req, auth_header);
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    check_pan123_response(res.status, &val, "创建同步目录")?;

    if let Some(fid) = value_as_i64(val.pointer("/data/Info/FileId"))
        .or_else(|| value_as_i64(val.pointer("/data/FileId")))
    {
        if fid > 0 {
            if let Ok(mut g) = rt.temp_dir_cache.lock() {
                g.insert(cache_key, fid.to_string());
            }
            return Ok(Some(fid));
        }
    }

    let root2 = pan123_list_dir(rt, auth_header, 0).await?;
    for item in &root2 {
        if item.get("Type").and_then(|v| v.as_i64()) == Some(1)
            && item.get("FileName").and_then(|v| v.as_str()) == Some(SYNC_DIR_NAME)
        {
            if let Some(fid) = value_as_i64(item.get("FileId")) {
                if let Ok(mut g) = rt.temp_dir_cache.lock() {
                    g.insert(cache_key, fid.to_string());
                }
                return Ok(Some(fid));
            }
        }
    }

    Err(AuvError::Network("123 云盘创建同步目录失败".into()))
}

async fn read_pan123(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<Option<String>> {
    let auth_header = pan123_auth_header(&rt.credentials().pan123_token)?;
    let Some(dir_id) = pan123_find_or_create_sync_dir(rt, &auth_header, false).await? else {
        return Ok(None);
    };

    let items = pan123_list_dir(rt, &auth_header, dir_id).await?;
    let target = items.into_iter().find(|it| {
        it.get("Type").and_then(|v| v.as_i64()).unwrap_or(0) == 0
            && it.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) == 0
            && it.get("FileName").and_then(|v| v.as_str()) == Some(file_name)
    });
    let Some(item) = target else {
        return Ok(None);
    };

    let file_id = value_as_i64(item.get("FileId")).unwrap_or(0);
    let etag = item.get("Etag").and_then(|v| v.as_str()).unwrap_or("");
    let s3_key_flag = item
        .get("S3KeyFlag")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let size = item.get("Size").and_then(|v| v.as_u64()).unwrap_or(0);

    let host = PAN123_API_HOSTS[0];
    let mut dl_req = HttpRequest::post_json(
        format!("{}/b/api/file/download_info", host),
        json!({
            "driveId": 0,
            "etag": etag,
            "fileId": file_id,
            "s3keyFlag": s3_key_flag,
            "type": 0,
            "fileName": file_name,
            "size": size,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut dl_req, &auth_header);
    let dl_res = rt.transport.send(dl_req).await?;
    let dl_val: Value = dl_res.json().unwrap_or(Value::Null);
    check_pan123_response(dl_res.status, &dl_val, "获取下载信息")?;

    let dl_url = dl_val
        .pointer("/data/DownloadUrl")
        .or_else(|| dl_val.pointer("/data/DownloadURL"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("123 云盘获取同步文件下载链接失败".into()))?;

    let mut get_req = HttpRequest::get(dl_url);
    get_req.ua = Some(BROWSER_HTML_UA.to_string());
    get_req.referer = Some(format!("{}/", PAN123_ORIGIN));
    get_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let file_res = rt.transport.send(get_req).await?;
    if file_res.status == 404 {
        return Ok(None);
    }
    if !file_res.is_ok() {
        return Err(AuvError::Network(format!(
            "123 云盘下载同步文件失败 (HTTP {})",
            file_res.status
        )));
    }
    Ok(Some(file_res.text()))
}

async fn pan123_file_exists(rt: &NetdiskRuntime, file_name: &str) -> AuvResult<bool> {
    let auth_header = pan123_auth_header(&rt.credentials().pan123_token)?;
    let Some(dir_id) = pan123_find_or_create_sync_dir(rt, &auth_header, false).await? else {
        return Ok(false);
    };
    let items = pan123_list_dir(rt, &auth_header, dir_id).await?;
    Ok(items.iter().any(|it| {
        it.get("Type").and_then(|v| v.as_i64()).unwrap_or(0) == 0
            && it.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) == 0
            && it.get("FileName").and_then(|v| v.as_str()) == Some(file_name)
    }))
}

async fn write_pan123(rt: &NetdiskRuntime, file_name: &str, content: &str) -> AuvResult<()> {
    let auth_header = pan123_auth_header(&rt.credentials().pan123_token)?;
    let dir_id = pan123_find_or_create_sync_dir(rt, &auth_header, true)
        .await?
        .ok_or_else(|| AuvError::Network("123 云盘无法定位同步目录".into()))?;

    let host = PAN123_API_HOSTS[0];
    let bytes = content.as_bytes();
    let etag = md5_hex(bytes);

    // Step 1: upload_request (duplicate: 2 -> overwrite)
    let mut up_req = HttpRequest::post_json(
        format!("{}/b/api/file/upload_request", host),
        json!({
            "driveId": 0,
            "etag": etag,
            "fileName": file_name,
            "parentFileId": dir_id,
            "size": bytes.len(),
            "type": 0,
            "duplicate": 2,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut up_req, &auth_header);
    let up_res = rt.transport.send(up_req).await?;
    let up_val: Value = up_res.json().unwrap_or(Value::Null);
    check_pan123_response(up_res.status, &up_val, "发起上传")?;

    if up_val
        .pointer("/data/Reuse")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        return Ok(());
    }

    let bucket = up_val
        .pointer("/data/Bucket")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let key = up_val
        .pointer("/data/Key")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let upload_id = up_val
        .pointer("/data/UploadId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let file_id = value_as_i64(up_val.pointer("/data/FileId")).unwrap_or(0);
    let storage_node = up_val
        .pointer("/data/StorageNode")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    // Step 2: s3_repare_upload_parts_batch
    let mut prep_req = HttpRequest::post_json(
        format!("{}/b/api/file/s3_repare_upload_parts_batch", host),
        json!({
            "bucket": bucket,
            "key": key,
            "partNumberEnd": 2,
            "partNumberStart": 1,
            "uploadId": upload_id,
            "StorageNode": storage_node,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut prep_req, &auth_header);
    let prep_res = rt.transport.send(prep_req).await?;
    let prep_val: Value = prep_res.json().unwrap_or(Value::Null);
    check_pan123_response(prep_res.status, &prep_val, "获取分片上传链接")?;

    let part_url = prep_val
        .pointer("/data/presignedUrls/1")
        .or_else(|| prep_val.pointer("/data/PresignedUrls/1"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AuvError::Network("123 云盘缺少分片预签名 URL".into()))?;

    // Step 3: PUT part bytes
    let mut put_req = HttpRequest::put_bytes(part_url, bytes.to_vec(), None);
    put_req.timeout_ms = Some(SYNC_NETDISK_TIMEOUT_MS);
    let put_res = rt.transport.send(put_req).await?;
    if !put_res.is_ok() {
        return Err(AuvError::Network(format!(
            "123 云盘上传分片失败 (HTTP {})",
            put_res.status
        )));
    }

    // Step 4: s3_complete_multipart_upload
    let mut s3_comp_req = HttpRequest::post_json(
        format!("{}/b/api/file/s3_complete_multipart_upload", host),
        json!({
            "bucket": bucket,
            "key": key,
            "uploadId": upload_id,
            "StorageNode": storage_node,
        })
        .to_string(),
    );
    attach_pan123_headers(&mut s3_comp_req, &auth_header);
    let s3_comp_res = rt.transport.send(s3_comp_req).await?;
    let s3_comp_val: Value = s3_comp_res.json().unwrap_or(Value::Null);
    check_pan123_response(s3_comp_res.status, &s3_comp_val, "合并 S3 分片")?;

    // Step 5: upload_complete
    let mut fin_req = HttpRequest::post_json(
        format!("{}/b/api/file/upload_complete", host),
        json!({ "fileId": file_id }).to_string(),
    );
    attach_pan123_headers(&mut fin_req, &auth_header);
    let fin_res = rt.transport.send(fin_req).await?;
    let fin_val: Value = fin_res.json().unwrap_or(Value::Null);
    check_pan123_response(fin_res.status, &fin_val, "完成上传")?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::MemorySecretStore;
    use crate::http::{HttpResponse, HttpTransport};
    use crate::model::CloudCredentials;
    use async_trait::async_trait;
    use std::collections::HashMap;
    use std::sync::{atomic::AtomicU16, Arc, Mutex};

    struct FnTransport<F>(F);

    #[async_trait]
    impl<F> HttpTransport for FnTransport<F>
    where
        F: Fn(HttpRequest) -> HttpResponse + Send + Sync,
    {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            Ok((self.0)(req))
        }
    }

    fn json_resp(status: u16, val: Value) -> HttpResponse {
        HttpResponse {
            status,
            body: val.to_string().into_bytes(),
            ..Default::default()
        }
    }

    fn make_runtime<F>(creds: CloudCredentials, handler: F) -> NetdiskRuntime
    where
        F: Fn(HttpRequest) -> HttpResponse + Send + Sync + 'static,
    {
        let store = Arc::new(MemorySecretStore::new());
        crate::host::save_credentials(store.as_ref(), &creds);
        NetdiskRuntime::new(
            Arc::new(FnTransport(handler)),
            store,
            Arc::new(AtomicU16::new(0)),
        )
    }

    #[test]
    fn test_md5_sha1_and_http_date_standard_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"abcdefghijklmnopqrstuvwxyz"),
            "c3fcd3d76192e4007dfb496cca67e13b"
        );
        assert_eq!(
            sha1_hex(b""),
            "da39a3ee5e6b4b0d3255bfef95601890afd80709"
        );
        assert_eq!(
            sha1_hex(b"abc"),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(
            sha1_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(format_http_date_rfc1123(0), "Thu, 01 Jan 1970 00:00:00 GMT");
        assert_eq!(
            format_http_date_rfc1123(1_700_000_000),
            "Tue, 14 Nov 2023 22:13:20 GMT"
        );
        assert_eq!(
            format_http_date_rfc1123(1_798_205_914),
            "Fri, 25 Dec 2026 13:38:34 GMT"
        );
    }

    #[tokio::test]
    async fn test_quark_and_uc_full_oss_write_cleanup_and_read_roundtrip() {
        for (provider, host_prefix) in [
            (CloudProvider::Quark, "drive-pc.quark.cn"),
            (CloudProvider::Uc, "pc-api.uc.cn"),
        ] {
            let stored = Arc::new(Mutex::new(HashMap::<String, (String, String)>::new()));
            let deleted_fids = Arc::new(Mutex::new(Vec::<String>::new()));
            let saw_oss_put = Arc::new(Mutex::new(false));
            let saw_complete_xml = Arc::new(Mutex::new(false));

            // Pre-populate an old file to verify post-commit cleanup
            stored.lock().unwrap().insert(
                "old_fid_1".to_string(),
                (SYNC_STATE_FILE_NAME.to_string(), r#"{"old":true}"#.to_string()),
            );

            let st_c = stored.clone();
            let del_c = deleted_fids.clone();
            let put_c = saw_oss_put.clone();
            let xml_c = saw_complete_xml.clone();
            let pending_name = Arc::new(Mutex::new(String::new()));
            let pname_c = pending_name.clone();
            let pending_content = Arc::new(Mutex::new(String::new()));
            let pend_c = pending_content.clone();

            let mut creds = CloudCredentials::default();
            match provider {
                CloudProvider::Quark => creds.quark_cookie = "__pus=ok; __puus=ok".into(),
                CloudProvider::Uc => creds.uc_cookie = "__pus=ok; __puus=ok".into(),
                _ => {}
            }

            let rt = make_runtime(creds, move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("auth/pc/flush") {
                    let mut r = json_resp(200, json!({ "code": 0 }));
                    r.set_cookies = "__puus=fresh_puus".into();
                    return r;
                }
                if req.url.contains(host_prefix) && req.url.contains("file/sort") {
                    assert_eq!(req.timeout_ms, Some(SYNC_NETDISK_TIMEOUT_MS));
                    if req.url.contains("pdir_fid=0") {
                        return json_resp(
                            200,
                            json!({
                                "code": 0,
                                "data": {
                                    "list": [{ "fid": "sync_dir_99", "file_name": SYNC_DIR_NAME, "dir": true }]
                                }
                            }),
                        );
                    }
                    let list: Vec<Value> = st_c
                        .lock()
                        .unwrap()
                        .iter()
                        .map(|(fid, (name, _))| {
                            json!({
                                "fid": fid,
                                "file_name": name,
                                "dir": false,
                                "file": true,
                                "updated_at": if fid == "new_fid_2" { 2000 } else { 1000 }
                            })
                        })
                        .collect();
                    return json_resp(200, json!({ "code": 0, "data": { "list": list } }));
                }
                if req.url.contains("file/upload/pre") {
                    let fname = body_val["file_name"].as_str().unwrap().to_string();
                    assert!(fname == SYNC_STATE_FILE_NAME || fname == SYNC_README_FILE_NAME);
                    *pname_c.lock().unwrap() = fname.clone();
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "finish": false,
                                "task_id": "t_1",
                                "upload_id": "u_1",
                                "obj_key": format!("obj/{}", fname),
                                "bucket": "bkt-sync",
                                "upload_url": "oss-cn-shanghai.aliyuncs.com",
                                "auth_info": "ai_1",
                                "callback": { "callbackUrl": "https://cb.example" }
                            }
                        }),
                    );
                }
                if req.url.contains("file/update/hash") {
                    assert!(body_val["md5"].as_str().unwrap().len() == 32);
                    assert!(body_val["sha1"].as_str().unwrap().len() == 40);
                    return json_resp(200, json!({ "code": 0, "data": { "finish": false } }));
                }
                if req.url.contains("file/upload/auth") {
                    return json_resp(
                        200,
                        json!({ "code": 0, "data": { "auth_key": "OSS ak:sig" } }),
                    );
                }
                if req.url.contains("bkt-sync.oss-cn-shanghai.aliyuncs.com") {
                    if req.method == "PUT" {
                        *put_c.lock().unwrap() = true;
                        let s = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                        *pend_c.lock().unwrap() = s;
                        let mut headers = HashMap::new();
                        headers.insert("etag".into(), "\"ETAG12345\"".into());
                        return HttpResponse {
                            status: 200,
                            headers,
                            ..Default::default()
                        };
                    }
                    if req.method == "POST" {
                        let xml = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                        assert!(xml.contains("<CompleteMultipartUpload>"));
                        assert!(xml.contains("<ETag>\"ETAG12345\"</ETag>"));
                        *xml_c.lock().unwrap() = true;
                        return HttpResponse {
                            status: 200,
                            ..Default::default()
                        };
                    }
                }
                if req.url.contains("file/upload/finish") {
                    let fname = pname_c.lock().unwrap().clone();
                    let content = pend_c.lock().unwrap().clone();
                    let fid = if fname == SYNC_STATE_FILE_NAME {
                        "new_fid_2".to_string()
                    } else {
                        "readme_fid_1".to_string()
                    };
                    st_c.lock().unwrap().insert(fid.clone(), (fname, content));
                    return json_resp(200, json!({ "code": 0, "data": { "fid": fid } }));
                }
                if req.url.contains("file/delete") {
                    for fid in body_val["filelist"].as_array().unwrap() {
                        let s = fid.as_str().unwrap().to_string();
                        del_c.lock().unwrap().push(s.clone());
                        st_c.lock().unwrap().remove(&s);
                    }
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("file/download") {
                    let fid = body_val["fids"][0].as_str().unwrap();
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": [{ "download_url": format!("https://dl.mock/{}", fid) }]
                        }),
                    );
                }
                if req.url.starts_with("https://dl.mock/") {
                    let fid = req.url.trim_start_matches("https://dl.mock/");
                    let body = st_c
                        .lock()
                        .unwrap()
                        .get(fid)
                        .map(|(_, c)| c.clone())
                        .unwrap_or_default();
                    return HttpResponse {
                        status: 200,
                        body: body.into_bytes(),
                        ..Default::default()
                    };
                }
                json_resp(404, json!({}))
            });

            let payload = r#"{"schemaVersion":2,"groupId":"g_qk","version":3}"#;
            write_sync_file(&rt, provider, SYNC_STATE_FILE_NAME, payload)
                .await
                .unwrap();
            assert!(*saw_oss_put.lock().unwrap());
            assert!(*saw_complete_xml.lock().unwrap());
            assert_eq!(*deleted_fids.lock().unwrap(), vec!["old_fid_1".to_string()]);

            let read_back = read_sync_file(&rt, provider, SYNC_STATE_FILE_NAME)
                .await
                .unwrap();
            assert_eq!(read_back.as_deref(), Some(payload));
            let readme_back = read_sync_file(&rt, provider, SYNC_README_FILE_NAME)
                .await
                .unwrap();
            assert_eq!(readme_back.as_deref(), Some(SYNC_README_CONTENT));
        }
    }

    #[tokio::test]
    async fn test_quark_rapid_hash_upload_skips_oss() {
        let oss_called = Arc::new(Mutex::new(false));
        let oss_c = oss_called.clone();
        let rt = make_runtime(
            CloudCredentials {
                quark_cookie: "__pus=ok; __puus=ok".into(),
                ..Default::default()
            },
            move |req| {
                if req.url.contains("auth/pc/flush") {
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("file/sort") {
                    if req.url.contains("pdir_fid=0") {
                        return json_resp(
                            200,
                            json!({ "code": 0, "data": { "list": [{ "fid": "d1", "file_name": SYNC_DIR_NAME, "dir": true }] } }),
                        );
                    }
                    return json_resp(200, json!({ "code": 0, "data": { "list": [] } }));
                }
                if req.url.contains("file/upload/pre") {
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "finish": false,
                                "task_id": "t_fast",
                                "upload_id": "u_fast",
                                "obj_key": "k",
                                "bucket": "b",
                                "upload_url": "oss.example.com",
                                "auth_info": "a"
                            }
                        }),
                    );
                }
                if req.url.contains("file/update/hash") {
                    return json_resp(
                        200,
                        json!({ "code": 0, "data": { "finish": true, "fid": "rapid_fid" } }),
                    );
                }
                if req.url.contains("oss.example.com") {
                    *oss_c.lock().unwrap() = true;
                }
                json_resp(200, json!({ "code": 0 }))
            },
        );

        write_sync_file(&rt, CloudProvider::Quark, SYNC_PAIR_FILE_NAME, r#"{"code":"087309"}"#)
            .await
            .unwrap();
        assert!(!*oss_called.lock().unwrap());
    }

    #[tokio::test]
    async fn test_ali_write_and_read_roundtrip() {
        let stored = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let st_c = stored.clone();
        let completed = Arc::new(Mutex::new(false));
        let comp_c = completed.clone();

        let rt = make_runtime(
            CloudCredentials {
                ali_refresh_token: "ali_rt_1".into(),
                ..Default::default()
            },
            move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("v2/account/token") {
                    return json_resp(
                        200,
                        json!({
                            "access_token": "ali_at_1",
                            "default_drive_id": "drv_default",
                            "resource_drive_id": "drv_res"
                        }),
                    );
                }
                if req.url.contains("/adrive/v2/file/list") {
                    if body_val["parent_file_id"] == "root" {
                        return json_resp(
                            200,
                            json!({
                                "items": [{ "file_id": "ali_dir_1", "name": SYNC_DIR_NAME, "type": "folder" }]
                            }),
                        );
                    }
                    let items: Vec<Value> = st_c
                        .lock()
                        .unwrap()
                        .keys()
                        .map(|name| json!({ "file_id": format!("fid_{}", name), "name": name, "type": "file" }))
                        .collect();
                    return json_resp(200, json!({ "items": items }));
                }
                if req.url.contains("/adrive/v2/file/createWithFolders") {
                    assert_eq!(body_val["check_name_mode"], "overwrite");
                    let name = body_val["name"].as_str().unwrap();
                    return json_resp(
                        200,
                        json!({
                            "file_id": format!("fid_{}", name),
                            "upload_id": "ali_up_1",
                            "rapid_upload": false,
                            "part_info_list": [{ "part_number": 1, "upload_url": format!("https://ali-oss.mock/{}", name) }]
                        }),
                    );
                }
                if req.url.starts_with("https://ali-oss.mock/") && req.method == "PUT" {
                    let name = req.url.trim_start_matches("https://ali-oss.mock/").to_string();
                    let content = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                    st_c.lock().unwrap().insert(name, content);
                    return HttpResponse {
                        status: 200,
                        ..Default::default()
                    };
                }
                if req.url.contains("/v2/file/complete") {
                    *comp_c.lock().unwrap() = true;
                    return json_resp(200, json!({ "file_id": body_val["file_id"] }));
                }
                if req.url.contains("/v2/file/get_download_url") {
                    let fid = body_val["file_id"].as_str().unwrap();
                    let name = fid.trim_start_matches("fid_");
                    return json_resp(
                        200,
                        json!({ "url": format!("https://ali-dl.mock/{}", name) }),
                    );
                }
                if req.url.starts_with("https://ali-dl.mock/") {
                    let name = req.url.trim_start_matches("https://ali-dl.mock/");
                    let body = st_c.lock().unwrap().get(name).cloned().unwrap_or_default();
                    return HttpResponse {
                        status: 200,
                        body: body.into_bytes(),
                        ..Default::default()
                    };
                }
                json_resp(404, json!({}))
            },
        );

        let payload = r#"{"schemaVersion":2,"groupId":"g_ali"}"#;
        write_sync_file(&rt, CloudProvider::Ali, SYNC_STATE_FILE_NAME, payload)
            .await
            .unwrap();
        assert!(*completed.lock().unwrap());
        let got = read_sync_file(&rt, CloudProvider::Ali, SYNC_STATE_FILE_NAME)
            .await
            .unwrap();
        assert_eq!(got.as_deref(), Some(payload));
    }

    #[tokio::test]
    async fn test_baidu_upload_download_and_filemetas_fallback() {
        let stored = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let fail_direct_dl = Arc::new(Mutex::new(false));
        let st_c = stored.clone();
        let fail_c = fail_direct_dl.clone();

        let rt = make_runtime(
            CloudCredentials {
                baidu_cookie: "BDUSS=abc; STOKEN=def".into(),
                ..Default::default()
            },
            move |req| {
                if req.url.contains("api/gettemplatevariable") {
                    return json_resp(200, json!({ "result": { "bdstoken": "bd_tok_1" } }));
                }
                if req.url.contains("api/create") {
                    return json_resp(200, json!({ "errno": 0 }));
                }
                if req.url.contains("c.pcs.baidu.com/rest/2.0/pcs/file")
                    && req.url.contains("method=upload")
                {
                    assert!(req.url.contains("ondup=overwrite"));
                    let parsed_u = Url::parse(&req.url).unwrap();
                    let path_val = parsed_u
                        .query_pairs()
                        .find(|(k, _)| k == "path")
                        .map(|(_, v)| v.to_string())
                        .unwrap_or_default();
                    let fname = path_val
                        .rsplit('/')
                        .next()
                        .unwrap_or(SYNC_STATE_FILE_NAME)
                        .to_string();
                    let raw = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                    let json_start = raw.find("\r\n\r\n").unwrap() + 4;
                    let json_end = raw.rfind("\r\n--").unwrap();
                    st_c.lock()
                        .unwrap()
                        .insert(fname, raw[json_start..json_end].to_string());
                    return json_resp(200, json!({ "path": path_val }));
                }
                if req.url.contains("pan.baidu.com/api/list") {
                    let list: Vec<Value> = st_c
                        .lock()
                        .unwrap()
                        .keys()
                        .map(|name| json!({ "server_filename": name, "isdir": 0 }))
                        .collect();
                    return json_resp(200, json!({ "errno": 0, "list": list }));
                }
                if req.url.contains("d.pcs.baidu.com/rest/2.0/pcs/file")
                    && req.url.contains("method=download")
                {
                    if *fail_c.lock().unwrap() {
                        return HttpResponse {
                            status: 503,
                            body: b"busy".to_vec(),
                            ..Default::default()
                        };
                    }
                    let body = st_c
                        .lock()
                        .unwrap()
                        .get(SYNC_STATE_FILE_NAME)
                        .cloned()
                        .unwrap_or_default();
                    return HttpResponse {
                        status: 200,
                        body: body.into_bytes(),
                        ..Default::default()
                    };
                }
                if req.url.contains("pan.baidu.com/api/filemetas") {
                    return json_resp(
                        200,
                        json!({ "errno": 0, "info": [{ "dlink": "https://dlink.baidu.mock/file" }] }),
                    );
                }
                if req.url == "https://dlink.baidu.mock/file" {
                    let body = st_c
                        .lock()
                        .unwrap()
                        .get(SYNC_STATE_FILE_NAME)
                        .cloned()
                        .unwrap_or_default();
                    return HttpResponse {
                        status: 200,
                        body: body.into_bytes(),
                        ..Default::default()
                    };
                }
                json_resp(404, json!({}))
            },
        );

        let payload = r#"{"schemaVersion":2,"groupId":"g_baidu"}"#;
        write_sync_file(&rt, CloudProvider::Baidu, SYNC_STATE_FILE_NAME, payload)
            .await
            .unwrap();
        assert_eq!(
            read_sync_file(&rt, CloudProvider::Baidu, SYNC_STATE_FILE_NAME)
                .await
                .unwrap()
                .as_deref(),
            Some(payload)
        );

        // Force direct PCS download 503 -> verify api/filemetas dlink fallback succeeds!
        *fail_direct_dl.lock().unwrap() = true;
        assert_eq!(
            read_sync_file(&rt, CloudProvider::Baidu, SYNC_STATE_FILE_NAME)
                .await
                .unwrap()
                .as_deref(),
            Some(payload)
        );
    }

    #[tokio::test]
    async fn test_pan123_upload_and_download_roundtrip() {
        let stored = Arc::new(Mutex::new(HashMap::<String, String>::new()));
        let st_c = stored.clone();
        let steps = Arc::new(Mutex::new(Vec::<String>::new()));
        let steps_c = steps.clone();

        let rt = make_runtime(
            CloudCredentials {
                pan123_token: "tok_123_secret".into(),
                ..Default::default()
            },
            move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("/b/api/file/list/new") {
                    assert_eq!(
                        req.extra_headers.get("Authorization").map(|s| s.as_str()),
                        Some("Bearer tok_123_secret")
                    );
                    if req.url.contains("parentFileId=0") {
                        return json_resp(
                            200,
                            json!({
                                "code": 0,
                                "data": {
                                    "InfoList": [{ "FileId": 888, "FileName": SYNC_DIR_NAME, "Type": 1, "Trashed": 0 }]
                                }
                            }),
                        );
                    }
                    let list: Vec<Value> = st_c
                        .lock()
                        .unwrap()
                        .keys()
                        .map(|name| {
                            json!({
                                "FileId": 999,
                                "FileName": name,
                                "Type": 0,
                                "Trashed": 0,
                                "Etag": "etag123",
                                "S3KeyFlag": "s3_flag",
                                "Size": 64
                            })
                        })
                        .collect();
                    return json_resp(200, json!({ "code": 0, "data": { "InfoList": list } }));
                }
                if req.url.contains("/b/api/file/upload_request") {
                    assert_eq!(body_val["duplicate"], 2);
                    let fname = body_val["fileName"].as_str().unwrap_or(SYNC_STATE_FILE_NAME);
                    if fname == SYNC_STATE_FILE_NAME {
                        steps_c.lock().unwrap().push("upload_request".into());
                    }
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "Reuse": false,
                                "Bucket": "pan123-bkt",
                                "Key": fname,
                                "UploadId": "u_123",
                                "FileId": 999,
                                "StorageNode": "node_a"
                            }
                        }),
                    );
                }
                if req.url.contains("/b/api/file/s3_repare_upload_parts_batch") {
                    let key = body_val["key"].as_str().unwrap_or(SYNC_STATE_FILE_NAME);
                    if key == SYNC_STATE_FILE_NAME {
                        steps_c.lock().unwrap().push("prepare_parts".into());
                    }
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "presignedUrls": { "1": format!("https://s3-123.mock/{}", key) }
                            }
                        }),
                    );
                }
                if req.url.starts_with("https://s3-123.mock/") && req.method == "PUT" {
                    let key = req.url.trim_start_matches("https://s3-123.mock/").to_string();
                    if key == SYNC_STATE_FILE_NAME {
                        steps_c.lock().unwrap().push("put_part".into());
                    }
                    let s = String::from_utf8(req.body.unwrap_or_default()).unwrap();
                    st_c.lock().unwrap().insert(key, s);
                    return HttpResponse {
                        status: 200,
                        ..Default::default()
                    };
                }
                if req.url.contains("/b/api/file/s3_complete_multipart_upload") {
                    if body_val["key"].as_str() == Some(SYNC_STATE_FILE_NAME) {
                        steps_c.lock().unwrap().push("s3_complete".into());
                    }
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("/b/api/file/upload_complete") {
                    if steps_c.lock().unwrap().last().map(|s| s.as_str()) == Some("s3_complete") {
                        steps_c.lock().unwrap().push("upload_complete".into());
                    }
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("/b/api/file/download_info") {
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": { "DownloadUrl": "https://dl-123.mock/sync.json" }
                        }),
                    );
                }
                if req.url == "https://dl-123.mock/sync.json" {
                    let body = st_c
                        .lock()
                        .unwrap()
                        .get(SYNC_STATE_FILE_NAME)
                        .cloned()
                        .unwrap_or_default();
                    return HttpResponse {
                        status: 200,
                        body: body.into_bytes(),
                        ..Default::default()
                    };
                }
                json_resp(404, json!({}))
            },
        );

        let payload = r#"{"schemaVersion":2,"groupId":"g_123"}"#;
        write_sync_file(&rt, CloudProvider::Pan123, SYNC_STATE_FILE_NAME, payload)
            .await
            .unwrap();
        assert_eq!(
            *steps.lock().unwrap(),
            vec![
                "upload_request",
                "prepare_parts",
                "put_part",
                "s3_complete",
                "upload_complete"
            ]
        );
        let got = read_sync_file(&rt, CloudProvider::Pan123, SYNC_STATE_FILE_NAME)
            .await
            .unwrap();
        assert_eq!(got.as_deref(), Some(payload));
    }

    #[tokio::test]
    async fn test_missing_sync_dir_read_returns_none_and_write_creates_dir() {
        let dir_created = Arc::new(Mutex::new(false));
        let dc_c = dir_created.clone();
        let rt = make_runtime(
            CloudCredentials {
                ali_refresh_token: "ali_rt_new".into(),
                ..Default::default()
            },
            move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("v2/account/token") {
                    return json_resp(
                        200,
                        json!({ "access_token": "at_1", "default_drive_id": "drv_new" }),
                    );
                }
                if req.url.contains("/adrive/v2/file/list") {
                    return json_resp(200, json!({ "items": [] }));
                }
                if req.url.contains("/adrive/v2/file/createWithFolders") {
                    if body_val["type"] == "folder" {
                        assert_eq!(body_val["name"], SYNC_DIR_NAME);
                        *dc_c.lock().unwrap() = true;
                        return json_resp(200, json!({ "file_id": "new_dir_id" }));
                    }
                    assert_eq!(body_val["parent_file_id"], "new_dir_id");
                    return json_resp(
                        200,
                        json!({ "file_id": "f1", "upload_id": "u1", "rapid_upload": true }),
                    );
                }
                json_resp(404, json!({}))
            },
        );

        // Reading when `/地道影视同步` does not exist yet must return Ok(None) without creating it
        let none_res = read_sync_file(&rt, CloudProvider::Ali, SYNC_STATE_FILE_NAME)
            .await
            .unwrap();
        assert!(none_res.is_none());
        assert!(!*dir_created.lock().unwrap());

        // Writing creates `/地道影视同步` and succeeds
        write_sync_file(&rt, CloudProvider::Ali, SYNC_STATE_FILE_NAME, r#"{"schemaVersion":2}"#)
            .await
            .unwrap();
        assert!(*dir_created.lock().unwrap());

        // Bili is rejected as a sync provider
        assert!(read_sync_file(&rt, CloudProvider::Bili, SYNC_STATE_FILE_NAME)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn test_readme_skipped_when_already_present_and_quota_error_tagged() {
        let uploaded_names = Arc::new(Mutex::new(Vec::<String>::new()));
        let up_c = uploaded_names.clone();
        // Existing folder ALREADY has SYNC_README_FILE_NAME -> must NOT re-upload README
        let rt_existing = make_runtime(
            CloudCredentials {
                quark_cookie: "__pus=ok; __puus=ok".into(),
                ..Default::default()
            },
            move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("auth/pc/flush") {
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("file/sort") {
                    if req.url.contains("pdir_fid=0") {
                        return json_resp(
                            200,
                            json!({ "code": 0, "data": { "list": [{ "fid": "d1", "file_name": SYNC_DIR_NAME, "dir": true }] } }),
                        );
                    }
                    return json_resp(
                        200,
                        json!({ "code": 0, "data": { "list": [{ "fid": "rm_1", "file_name": SYNC_README_FILE_NAME, "dir": false }] } }),
                    );
                }
                if req.url.contains("file/upload/pre") {
                    up_c.lock()
                        .unwrap()
                        .push(body_val["file_name"].as_str().unwrap().to_string());
                    return json_resp(
                        200,
                        json!({ "code": 0, "data": { "finish": true, "fid": "state_fid" } }),
                    );
                }
                json_resp(200, json!({ "code": 0 }))
            },
        );
        write_sync_file(
            &rt_existing,
            CloudProvider::Quark,
            SYNC_STATE_FILE_NAME,
            r#"{"schemaVersion":2}"#,
        )
        .await
        .unwrap();
        assert_eq!(*uploaded_names.lock().unwrap(), vec![SYNC_STATE_FILE_NAME.to_string()]);

        // Quota full on Quark -> returns tagged [QUOTA_EXCEEDED:quark] error
        let rt_quota = make_runtime(
            CloudCredentials {
                quark_cookie: "__pus=ok; __puus=ok".into(),
                ..Default::default()
            },
            move |req| {
                if req.url.contains("auth/pc/flush") {
                    return json_resp(200, json!({ "code": 0 }));
                }
                if req.url.contains("file/sort") {
                    if req.url.contains("pdir_fid=0") {
                        return json_resp(
                            200,
                            json!({ "code": 0, "data": { "list": [{ "fid": "d1", "file_name": SYNC_DIR_NAME, "dir": true }] } }),
                        );
                    }
                    return json_resp(200, json!({ "code": 0, "data": { "list": [] } }));
                }
                if req.url.contains("file/upload/pre") {
                    return json_resp(
                        400,
                        json!({ "code": 32003, "message": "网盘空间不足" }),
                    );
                }
                json_resp(200, json!({ "code": 0 }))
            },
        );
        let err = write_sync_file(
            &rt_quota,
            CloudProvider::Quark,
            SYNC_STATE_FILE_NAME,
            r#"{"schemaVersion":2}"#,
        )
        .await
        .unwrap_err();
        let err_str = err.to_string();
        assert!(err_str.contains("[QUOTA_EXCEEDED:quark]"), "got: {}", err_str);
        assert!(err_str.contains("夸克网盘空间不足"), "got: {}", err_str);
    }
}
