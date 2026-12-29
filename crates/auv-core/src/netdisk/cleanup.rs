use super::{
    ali, baidu, quark, uc, url_enc, NetdiskRuntime, TrackedTempFile, ALI_API_HOSTS, ALI_ORIGIN,
    BROWSER_HTML_UA, CLOUD_TEMP_DIR_NAME, NETDISK_PRIORITY_ORDER, PAN123_API_HOSTS, PAN123_ORIGIN,
    QUARK_CLIENT_UA, QUARK_DRIVE_BASE, QUARK_ORIGIN, QUARK_REFERER, UC_DRIVE_ORIGIN,
    UC_DRIVE_REFERER, UC_PC_API_BASE, UC_PC_UA,
};
use crate::error::{AuvError, AuvResult};
use crate::http::HttpRequest;
use crate::model::CloudProvider;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use url::Url;

const SYNC_DIR_GUARD: &str = "地道影视同步";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTempCleanupResult {
    pub provider: String,
    pub deleted_count: usize,
    pub recycle_purged_count: usize,
    pub skipped: bool,
    pub error: Option<String>,
}

fn is_safe_baidu_temp_path(path: &str) -> bool {
    let prefix = format!("/{}/", CLOUD_TEMP_DIR_NAME);
    path.starts_with(&prefix)
        && path.len() > prefix.len()
        && !path.contains("..")
        && !path.contains(SYNC_DIR_GUARD)
}

pub fn looks_like_netdisk_episode_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("nd:")
        || lower.starts_with("quark:")
        || lower.starts_with("quark-direct:")
        || lower.starts_with("quark-share:")
}

/// Deletes ALL leftover files inside `TVBox缓存` for `provider` (excluding `keep_ids`)
/// and purges matching entries from the provider's recycle bin so drive quota is freed immediately.
/// Never creates `TVBox缓存`, never deletes from root, and never touches `地道影视同步`.
pub async fn cleanup_provider_temp(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
    keep_ids: &[String],
) -> AuvResult<CloudTempCleanupResult> {
    if !rt.has_credentials(provider) {
        return Ok(CloudTempCleanupResult {
            provider: provider.as_str().to_string(),
            deleted_count: 0,
            recycle_purged_count: 0,
            skipped: true,
            error: None,
        });
    }
    let temp_lock = rt.temp_op_lock(provider);
    let _temp_guard = temp_lock.lock().await;

    let mut keep: HashSet<String> = keep_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if !keep.is_empty() {
        // Re-check actively tracked IDs after acquiring the lock so a concurrently started
        // playback is never deleted by an in-flight startup/background cleanup.
        for active_id in rt.active_tracked_ids_for_provider(provider) {
            keep.insert(active_id);
        }
    }

    let (deleted_count, recycle_purged_count) = match provider {
        CloudProvider::Quark => cleanup_quark_temp_unlocked(rt, &keep).await?,
        CloudProvider::Uc => cleanup_uc_temp_unlocked(rt, &keep).await?,
        CloudProvider::Baidu => cleanup_baidu_temp_unlocked(rt, &keep).await?,
        CloudProvider::Ali => cleanup_ali_temp_unlocked(rt, &keep).await?,
        CloudProvider::Pan123 => cleanup_pan123_temp_unlocked(rt, &keep).await?,
        CloudProvider::Bili => {
            return Ok(CloudTempCleanupResult {
                provider: provider.as_str().to_string(),
                deleted_count: 0,
                recycle_purged_count: 0,
                skipped: true,
                error: None,
            })
        }
    };

    Ok(CloudTempCleanupResult {
        provider: provider.as_str().to_string(),
        deleted_count,
        recycle_purged_count,
        skipped: false,
        error: None,
    })
}

/// Purges all leftover files in `TVBox缓存` across every logged-in cloud drive (quark, uc, baidu,
/// ali, pan123). Safe to run on app startup (covers kill -9 leftovers). Never fails the batch if
/// one drive returns an error.
pub async fn purge_all_temp(rt: &NetdiskRuntime, keep_active: bool) -> Vec<CloudTempCleanupResult> {
    let mut results = Vec::new();
    for &provider in NETDISK_PRIORITY_ORDER {
        if !rt.has_credentials(provider) {
            results.push(CloudTempCleanupResult {
                provider: provider.as_str().to_string(),
                deleted_count: 0,
                recycle_purged_count: 0,
                skipped: true,
                error: None,
            });
            continue;
        }
        let keep = if keep_active {
            rt.active_tracked_ids_for_provider(provider)
        } else {
            Vec::new()
        };
        match cleanup_provider_temp(rt, provider, &keep).await {
            Ok(res) => results.push(res),
            Err(err) => results.push(CloudTempCleanupResult {
                provider: provider.as_str().to_string(),
                deleted_count: 0,
                recycle_purged_count: 0,
                skipped: false,
                error: Some(err.to_string()),
            }),
        }
    }
    results
}

/// Immediately deletes the tracked `TVBox缓存` temp file(s) transferred for `episode_url`
/// (including `nd:<p>:share:...`, raw share URLs, and DEX spider episode URLs — or all tracked
/// session temp files if `episode_url` is empty) when the player exits or switches.
/// O(1) zero-I/O no-op when `active_temp_files` is empty.
pub async fn release_temp_for_episode(
    rt: &NetdiskRuntime,
    episode_url: &str,
) -> AuvResult<Vec<CloudTempCleanupResult>> {
    let trimmed = episode_url.trim();
    let tracked = rt.take_tracked_temp_for_episode(trimmed);
    if tracked.is_empty() {
        return Ok(Vec::new());
    }
    delete_tracked_temp_files(rt, tracked).await
}

pub async fn delete_tracked_temp_files(
    rt: &NetdiskRuntime,
    items: Vec<TrackedTempFile>,
) -> AuvResult<Vec<CloudTempCleanupResult>> {
    // Mark all popped temp items as deleted IMMEDIATELY (before acquiring the per-provider lock)
    // so an instantaneous re-enter sees them as doomed and never tries to reuse a ghost fid.
    let mut by_provider: std::collections::HashMap<CloudProvider, Vec<TrackedTempFile>> =
        std::collections::HashMap::new();
    for item in items {
        rt.mark_temp_deleted(item.provider, &item.item_id);
        by_provider.entry(item.provider).or_default().push(item);
    }

    let mut out = Vec::new();
    for (provider, raw_list) in by_provider {
        if !rt.has_credentials(provider) {
            continue;
        }
        let res = match provider {
            CloudProvider::Quark => delete_quark_tracked(rt, &raw_list).await,
            CloudProvider::Uc => delete_uc_tracked(rt, &raw_list).await,
            CloudProvider::Baidu => delete_baidu_tracked(rt, &raw_list).await,
            CloudProvider::Ali => delete_ali_tracked(rt, &raw_list).await,
            CloudProvider::Pan123 => delete_pan123_tracked(rt, &raw_list).await,
            CloudProvider::Bili => Ok((0, 0)),
        };
        match res {
            Ok((deleted_count, recycle_purged_count)) => out.push(CloudTempCleanupResult {
                provider: provider.as_str().to_string(),
                deleted_count,
                recycle_purged_count,
                skipped: false,
                error: None,
            }),
            Err(err) => out.push(CloudTempCleanupResult {
                provider: provider.as_str().to_string(),
                deleted_count: 0,
                recycle_purged_count: 0,
                skipped: false,
                error: Some(err.to_string()),
            }),
        }
    }
    Ok(out)
}

// ============================================================================
// Quark & UC recycle bin + TVBox缓存 cleanup
// ============================================================================

async fn purge_quark_like_recycle(
    rt: &NetdiskRuntime,
    api_base: &str,
    pr: &str,
    ua: &str,
    origin: &str,
    referer: &str,
    cookie: &str,
    temp_dir_fid: Option<&str>,
    deleted_fids: &HashSet<String>,
    deleted_names: &HashSet<String>,
) -> usize {
    if temp_dir_fid.is_none() && deleted_fids.is_empty() && deleted_names.is_empty() {
        return 0;
    }
    let list_url = format!(
        "{}file/recycle/list?pr={}&fr=pc&_page=1&_size=100",
        api_base, pr
    );
    let mut list_req = HttpRequest::get(list_url);
    list_req.ua = Some(ua.to_string());
    list_req.origin = Some(origin.to_string());
    list_req.referer = Some(referer.to_string());
    list_req.cookie = Some(cookie.to_string());
    let Ok(res) = rt.transport.send(list_req).await else {
        return 0;
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(arr) = val.pointer("/data/list").and_then(|v| v.as_array()) else {
        return 0;
    };

    let mut matched_records: Vec<String> = Vec::new();
    for it in arr {
        let fid = it.get("fid").and_then(|v| v.as_str()).unwrap_or("");
        let pdir = it.get("pdir_fid").and_then(|v| v.as_str()).unwrap_or("");
        let name = it.get("file_name").and_then(|v| v.as_str()).unwrap_or("");
        let rec_id = it
            .get("record_id")
            .or_else(|| it.get("fid"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if rec_id.is_empty() || name == SYNC_DIR_GUARD || name.contains("地道影视同步") {
            continue;
        }
        let matches_fid = !fid.is_empty() && deleted_fids.contains(fid);
        let matches_pdir = temp_dir_fid
            .map(|tf| !tf.is_empty() && tf != "0" && pdir == tf)
            .unwrap_or(false);
        let matches_name = !name.is_empty() && deleted_names.contains(name);
        if matches_fid || matches_pdir || matches_name {
            matched_records.push(rec_id.to_string());
        }
    }

    if matched_records.is_empty() {
        return 0;
    }
    let mut purged = 0usize;
    for chunk in matched_records.chunks(50) {
        let mut rm_req = HttpRequest::post_json(
            format!("{}file/recycle/remove?pr={}&fr=pc", api_base, pr),
            json!({
                "select_mode": 2,
                "record_list": chunk,
            })
            .to_string(),
        );
        rm_req.ua = Some(ua.to_string());
        rm_req.origin = Some(origin.to_string());
        rm_req.referer = Some(referer.to_string());
        rm_req.cookie = Some(cookie.to_string());
        if let Ok(rm_res) = rt.transport.send(rm_req).await {
            if rm_res.is_ok() {
                purged += chunk.len();
            }
        }
    }
    purged
}

pub(crate) async fn purge_quark_recycle_for_temp(
    rt: &NetdiskRuntime,
    cookie: &str,
    temp_dir_fid: Option<&str>,
    deleted_fids: &HashSet<String>,
    deleted_names: &HashSet<String>,
) -> usize {
    purge_quark_like_recycle(
        rt,
        QUARK_DRIVE_BASE,
        "ucpro",
        QUARK_CLIENT_UA,
        QUARK_ORIGIN,
        QUARK_REFERER,
        cookie,
        temp_dir_fid,
        deleted_fids,
        deleted_names,
    )
    .await
}

pub(crate) async fn purge_uc_recycle_for_temp(
    rt: &NetdiskRuntime,
    cookie: &str,
    temp_dir_fid: Option<&str>,
    deleted_fids: &HashSet<String>,
    deleted_names: &HashSet<String>,
) -> usize {
    let base = format!("{}/1/clouddrive/", UC_PC_API_BASE);
    purge_quark_like_recycle(
        rt,
        &base,
        "UCBrowser",
        UC_PC_UA,
        UC_DRIVE_ORIGIN,
        UC_DRIVE_REFERER,
        cookie,
        temp_dir_fid,
        deleted_fids,
        deleted_names,
    )
    .await
}

pub(crate) async fn cleanup_quark_temp_unlocked(
    rt: &NetdiskRuntime,
    keep: &HashSet<String>,
) -> AuvResult<(usize, usize)> {
    let raw = rt.credentials().quark_cookie;
    if raw.trim().is_empty() {
        return Ok((0, 0));
    }
    let cookie = quark::ensure_fresh_session_cookie(rt, &raw, false).await;
    let Some(temp_fid) = quark::find_existing_temp_dir(rt, &cookie).await? else {
        return Ok((0, 0));
    };
    if temp_fid.is_empty() || temp_fid == "0" {
        return Ok((0, 0));
    }
    let items = quark::list_dir_all_pages(rt, &temp_fid, &cookie).await?;
    let mut to_delete = Vec::new();
    let mut deleted_fids = HashSet::new();
    let mut deleted_names = HashSet::new();
    for item in items {
        if item.file_name == SYNC_DIR_GUARD || keep.contains(&item.fid) {
            continue;
        }
        deleted_fids.insert(item.fid.clone());
        deleted_names.insert(item.file_name.clone());
        to_delete.push(item.fid);
    }
    let deleted = to_delete.len();
    for chunk in to_delete.chunks(50) {
        quark::delete_temp_fids(rt, chunk, &cookie).await;
    }
    let purged =
        purge_quark_recycle_for_temp(rt, &cookie, Some(&temp_fid), &deleted_fids, &deleted_names)
            .await;
    Ok((deleted, purged))
}

async fn delete_quark_tracked(
    rt: &NetdiskRuntime,
    items: &[TrackedTempFile],
) -> AuvResult<(usize, usize)> {
    let raw = rt.credentials().quark_cookie;
    if raw.trim().is_empty() || items.is_empty() {
        return Ok((0, 0));
    }
    let cookie = quark::ensure_fresh_session_cookie(rt, &raw, false).await;
    let temp_lock = rt.temp_op_lock(CloudProvider::Quark);
    let (fids, fid_set, name_set) = {
        let _guard = temp_lock.lock().await;
        let mut fids = Vec::new();
        let mut fid_set = HashSet::new();
        let mut name_set = HashSet::new();
        for it in items {
            if !it.item_id.is_empty()
                && it.item_id != "0"
                && it.file_name != SYNC_DIR_GUARD
                && !rt.is_item_actively_tracked(CloudProvider::Quark, &it.item_id)
            {
                if fid_set.insert(it.item_id.clone()) {
                    fids.push(it.item_id.clone());
                }
                if !it.file_name.is_empty() {
                    name_set.insert(it.file_name.clone());
                }
            }
        }
        if fids.is_empty() {
            return Ok((0, 0));
        }
        for chunk in fids.chunks(50) {
            quark::delete_temp_fids(rt, chunk, &cookie).await;
        }
        (fids, fid_set, name_set)
    };
    let purged = purge_quark_recycle_for_temp(rt, &cookie, None, &fid_set, &name_set).await;
    Ok((fids.len(), purged))
}

pub(crate) async fn cleanup_uc_temp_unlocked(
    rt: &NetdiskRuntime,
    keep: &HashSet<String>,
) -> AuvResult<(usize, usize)> {
    let raw = rt.credentials().uc_cookie;
    if raw.trim().is_empty() {
        return Ok((0, 0));
    }
    let cookie = uc::ensure_fresh_session_cookie(rt, &raw, false).await;
    let Some(temp_fid) = uc::find_existing_temp_dir(rt, &cookie).await? else {
        return Ok((0, 0));
    };
    if temp_fid.is_empty() || temp_fid == "0" {
        return Ok((0, 0));
    }
    let items = uc::list_dir_all_pages(rt, &temp_fid, &cookie).await?;
    let mut to_delete = Vec::new();
    let mut deleted_fids = HashSet::new();
    let mut deleted_names = HashSet::new();
    for item in items {
        if item.file_name == SYNC_DIR_GUARD || keep.contains(&item.fid) {
            continue;
        }
        deleted_fids.insert(item.fid.clone());
        deleted_names.insert(item.file_name.clone());
        to_delete.push(item.fid);
    }
    let deleted = to_delete.len();
    for chunk in to_delete.chunks(50) {
        uc::delete_temp_fids(rt, chunk, &cookie).await;
    }
    let purged =
        purge_uc_recycle_for_temp(rt, &cookie, Some(&temp_fid), &deleted_fids, &deleted_names)
            .await;
    Ok((deleted, purged))
}

async fn delete_uc_tracked(
    rt: &NetdiskRuntime,
    items: &[TrackedTempFile],
) -> AuvResult<(usize, usize)> {
    let raw = rt.credentials().uc_cookie;
    if raw.trim().is_empty() || items.is_empty() {
        return Ok((0, 0));
    }
    let cookie = uc::ensure_fresh_session_cookie(rt, &raw, false).await;
    let temp_lock = rt.temp_op_lock(CloudProvider::Uc);
    let (fids, fid_set, name_set) = {
        let _guard = temp_lock.lock().await;
        let mut fids = Vec::new();
        let mut fid_set = HashSet::new();
        let mut name_set = HashSet::new();
        for it in items {
            if !it.item_id.is_empty()
                && it.item_id != "0"
                && it.file_name != SYNC_DIR_GUARD
                && !rt.is_item_actively_tracked(CloudProvider::Uc, &it.item_id)
            {
                if fid_set.insert(it.item_id.clone()) {
                    fids.push(it.item_id.clone());
                }
                if !it.file_name.is_empty() {
                    name_set.insert(it.file_name.clone());
                }
            }
        }
        if fids.is_empty() {
            return Ok((0, 0));
        }
        for chunk in fids.chunks(50) {
            uc::delete_temp_fids(rt, chunk, &cookie).await;
        }
        (fids, fid_set, name_set)
    };
    let purged = purge_uc_recycle_for_temp(rt, &cookie, None, &fid_set, &name_set).await;
    Ok((fids.len(), purged))
}

// ============================================================================
// Baidu TVBox缓存 + recycle bin cleanup
// ============================================================================

pub(crate) async fn purge_baidu_recycle_for_temp(
    rt: &NetdiskRuntime,
    cookie: &str,
    bdstoken: &str,
    deleted_paths: &HashSet<String>,
) -> usize {
    let mut list_u = Url::parse("https://pan.baidu.com/api/recycle/list").unwrap();
    list_u
        .query_pairs_mut()
        .append_pair("channel", "chunlei")
        .append_pair("web", "1")
        .append_pair("app_id", "250528")
        .append_pair("clienttype", "0")
        .append_pair("num", "100")
        .append_pair("page", "1")
        .append_pair("order", "time")
        .append_pair("desc", "1");
    let mut req = HttpRequest::get(list_u.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.referer = Some("https://pan.baidu.com/disk/main".to_string());
    req.cookie = Some(cookie.to_string());
    let Ok(res) = rt.transport.send(req).await else {
        return 0;
    };
    let val: Value = res.json().unwrap_or(Value::Null);
    let Some(arr) = val.get("list").and_then(|v| v.as_array()) else {
        return 0;
    };

    let mut matched_fids: Vec<i64> = Vec::new();
    for it in arr {
        let path = it.get("path").and_then(|v| v.as_str()).unwrap_or("");
        if !is_safe_baidu_temp_path(path) {
            continue;
        }
        if !deleted_paths.is_empty() && !deleted_paths.contains(path) {
            // During targeted episode release, still clean any TVBox缓存 recycle entry that matches
            // or if deleted_paths is non-empty, only purge the targeted path(s)
            continue;
        }
        if let Some(fid) = it
            .get("fs_id")
            .and_then(|v| v.as_i64().or_else(|| v.as_u64().map(|u| u as i64)))
            .or_else(|| {
                it.get("fs_id")
                    .and_then(|v| v.as_str())
                    .and_then(|s| s.parse::<i64>().ok())
            })
        {
            matched_fids.push(fid);
        }
    }

    if matched_fids.is_empty() {
        return 0;
    }

    let mut purged = 0usize;
    for chunk in matched_fids.chunks(50) {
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
        let fid_json = serde_json::to_string(chunk).unwrap_or_else(|_| "[]".to_string());
        let mut del_req = HttpRequest::post_form(
            del_u.to_string(),
            format!("fidlist={}", url_enc(&fid_json)),
        );
        del_req.ua = Some(BROWSER_HTML_UA.to_string());
        del_req.referer = Some("https://pan.baidu.com/disk/main".to_string());
        del_req.cookie = Some(cookie.to_string());
        if let Ok(del_res) = rt.transport.send(del_req).await {
            if del_res.is_ok() {
                purged += chunk.len();
            }
        }
    }
    purged
}

pub(crate) async fn cleanup_baidu_temp_unlocked(
    rt: &NetdiskRuntime,
    keep: &HashSet<String>,
) -> AuvResult<(usize, usize)> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() {
        return Ok((0, 0));
    }
    let temp_dir = format!("/{}", CLOUD_TEMP_DIR_NAME);
    let items = baidu::list_temp_dir_items(rt, &temp_dir, &cookie).await?;
    let mut to_delete = Vec::new();
    for item in items {
        if !is_safe_baidu_temp_path(&item.path) {
            continue;
        }
        if keep.contains(&item.path) || keep.contains(&item.fs_id) {
            continue;
        }
        rt.mark_temp_deleted(CloudProvider::Baidu, &item.path);
        to_delete.push(item.path);
    }
    let bdstoken = baidu::fetch_bdstoken_public(rt, &cookie, "https://pan.baidu.com/disk/main").await;
    let deleted = to_delete.len();
    for chunk in to_delete.chunks(50) {
        baidu::delete_paths(rt, chunk, &cookie, "https://pan.baidu.com/disk/main", &bdstoken).await;
    }
    // Pass empty deleted_paths so any leftover `/TVBox缓存/...` entries already in recycle bin are also purged
    let purged = purge_baidu_recycle_for_temp(rt, &cookie, &bdstoken, &HashSet::new()).await;
    Ok((deleted, purged))
}

async fn delete_baidu_tracked(
    rt: &NetdiskRuntime,
    items: &[TrackedTempFile],
) -> AuvResult<(usize, usize)> {
    let cookie = rt.credentials().baidu_cookie;
    if cookie.trim().is_empty() || items.is_empty() {
        return Ok((0, 0));
    }
    let bdstoken = baidu::fetch_bdstoken_public(rt, &cookie, "https://pan.baidu.com/disk/main").await;
    let temp_lock = rt.temp_op_lock(CloudProvider::Baidu);
    let (paths, path_set) = {
        let _guard = temp_lock.lock().await;
        let mut paths = Vec::new();
        let mut path_set = HashSet::new();
        for it in items {
            if is_safe_baidu_temp_path(&it.item_id)
                && !rt.is_item_actively_tracked(CloudProvider::Baidu, &it.item_id)
                && path_set.insert(it.item_id.clone())
            {
                paths.push(it.item_id.clone());
            }
        }
        if paths.is_empty() {
            return Ok((0, 0));
        }
        for chunk in paths.chunks(50) {
            baidu::delete_paths(rt, chunk, &cookie, "https://pan.baidu.com/disk/main", &bdstoken)
                .await;
        }
        (paths, path_set)
    };
    let purged = purge_baidu_recycle_for_temp(rt, &cookie, &bdstoken, &path_set).await;
    Ok((paths.len(), purged))
}

// ============================================================================
// Ali TVBox缓存 permanent cleanup (`/adrive/v3/file/delete` + trash fallback)
// ============================================================================

async fn ali_delete_single(
    rt: &NetdiskRuntime,
    access_token: &str,
    drive_id: &str,
    file_id: &str,
) -> bool {
    let mut perm_req = HttpRequest::post_json(
        format!("{}/adrive/v3/file/delete", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    perm_req.ua = Some(BROWSER_HTML_UA.to_string());
    perm_req.origin = Some(ALI_ORIGIN.to_string());
    perm_req.referer = Some(format!("{}/", ALI_ORIGIN));
    perm_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    if let Ok(res) = rt.transport.send(perm_req).await {
        if res.is_ok() {
            return true;
        }
    }

    let mut trash_req = HttpRequest::post_json(
        format!("{}/adrive/v2/recyclebin/trash", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    trash_req.ua = Some(BROWSER_HTML_UA.to_string());
    trash_req.origin = Some(ALI_ORIGIN.to_string());
    trash_req.referer = Some(format!("{}/", ALI_ORIGIN));
    trash_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    let trashed = rt
        .transport
        .send(trash_req)
        .await
        .map(|r| r.is_ok())
        .unwrap_or(false);

    let mut del2_req = HttpRequest::post_json(
        format!("{}/adrive/v2/file/delete", ALI_API_HOSTS[1]),
        json!({ "drive_id": drive_id, "file_id": file_id }).to_string(),
    );
    del2_req.ua = Some(BROWSER_HTML_UA.to_string());
    del2_req.origin = Some(ALI_ORIGIN.to_string());
    del2_req.referer = Some(format!("{}/", ALI_ORIGIN));
    del2_req
        .extra_headers
        .insert("Authorization".into(), format!("Bearer {}", access_token));
    let _ = rt.transport.send(del2_req).await;
    trashed
}

pub(crate) async fn cleanup_ali_temp_unlocked(
    rt: &NetdiskRuntime,
    keep: &HashSet<String>,
) -> AuvResult<(usize, usize)> {
    let refresh_token = rt.credentials().ali_refresh_token;
    if refresh_token.trim().is_empty() {
        return Ok((0, 0));
    }
    let session = ali::get_authed_session_public(rt, &refresh_token).await?;
    let mut drive_ids = Vec::new();
    if !session.resource_drive_id.is_empty() {
        drive_ids.push(session.resource_drive_id.clone());
    }
    if !session.default_drive_id.is_empty() && !drive_ids.contains(&session.default_drive_id) {
        drive_ids.push(session.default_drive_id.clone());
    }

    let mut deleted = 0usize;
    for drive_id in drive_ids {
        let Some(temp_id) =
            ali::find_existing_temp_dir(rt, &session.access_token, &drive_id).await?
        else {
            continue;
        };
        let items = ali::list_drive_dir(rt, &session.access_token, &drive_id, &temp_id).await?;
        for (fid, name) in items {
            if name == SYNC_DIR_GUARD || keep.contains(&fid) {
                continue;
            }
            if ali_delete_single(rt, &session.access_token, &drive_id, &fid).await {
                deleted += 1;
            }
        }
    }
    Ok((deleted, deleted))
}

async fn delete_ali_tracked(
    rt: &NetdiskRuntime,
    items: &[TrackedTempFile],
) -> AuvResult<(usize, usize)> {
    let refresh_token = rt.credentials().ali_refresh_token;
    if refresh_token.trim().is_empty() || items.is_empty() {
        return Ok((0, 0));
    }
    let session = ali::get_authed_session_public(rt, &refresh_token).await?;
    let default_drive = if session.resource_drive_id.is_empty() {
        session.default_drive_id.clone()
    } else {
        session.resource_drive_id.clone()
    };
    let temp_lock = rt.temp_op_lock(CloudProvider::Ali);
    let _guard = temp_lock.lock().await;
    let mut deleted = 0usize;
    for it in items {
        if it.item_id.is_empty()
            || it.item_id == "root"
            || it.file_name == SYNC_DIR_GUARD
            || rt.is_item_actively_tracked(CloudProvider::Ali, &it.item_id)
        {
            continue;
        }
        let drive = it
            .extra_drive_id
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&default_drive);
        if drive.is_empty() {
            continue;
        }
        if ali_delete_single(rt, &session.access_token, drive, &it.item_id).await {
            deleted += 1;
        }
    }
    Ok((deleted, deleted))
}

// ============================================================================
// Pan123 TVBox缓存 cleanup (trash + permanent delete)
// ============================================================================

fn pan123_auth_header(raw: &str) -> Option<String> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    if t.starts_with("Bearer ") {
        Some(t.to_string())
    } else {
        Some(format!("Bearer {}", t))
    }
}

async fn pan123_list_user_dir(
    rt: &NetdiskRuntime,
    auth: &str,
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
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some(PAN123_ORIGIN.to_string());
    req.referer = Some(format!("{}/", PAN123_ORIGIN));
    req.extra_headers.insert("platform".into(), "web".into());
    req.extra_headers.insert("App-Version".into(), "3".into());
    req.extra_headers
        .insert("Authorization".into(), auth.to_string());
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    if res.status == 401 || val.get("code").and_then(|v| v.as_i64()) == Some(401) {
        return Err(AuvError::auth_required(
            CloudProvider::Pan123,
            "123 云盘登录已失效，请重新登录",
        ));
    }
    Ok(val
        .pointer("/data/InfoList")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default())
}

async fn pan123_trash_and_delete(
    rt: &NetdiskRuntime,
    auth: &str,
    file_entries: &[Value],
) -> (usize, usize) {
    if file_entries.is_empty() {
        return (0, 0);
    }
    let host = PAN123_API_HOSTS[0];
    let mut trashed_count = 0usize;
    let mut purged_count = 0usize;
    for chunk in file_entries.chunks(50) {
        let mut trash_req = HttpRequest::post_json(
            format!("{}/b/api/file/trash", host),
            json!({
                "driveId": 0,
                "fileTrashInfoList": chunk,
                "operation": true,
            })
            .to_string(),
        );
        trash_req.ua = Some(BROWSER_HTML_UA.to_string());
        trash_req.origin = Some(PAN123_ORIGIN.to_string());
        trash_req.referer = Some(format!("{}/", PAN123_ORIGIN));
        trash_req.extra_headers.insert("platform".into(), "web".into());
        trash_req.extra_headers.insert("App-Version".into(), "3".into());
        trash_req
            .extra_headers
            .insert("Authorization".into(), auth.to_string());
        if let Ok(r) = rt.transport.send(trash_req).await {
            if r.is_ok() {
                trashed_count += chunk.len();
            }
        }

        let mut del_req = HttpRequest::post_json(
            format!("{}/b/api/file/delete", host),
            json!({
                "driveId": 0,
                "fileTrashInfoList": chunk,
            })
            .to_string(),
        );
        del_req.ua = Some(BROWSER_HTML_UA.to_string());
        del_req.origin = Some(PAN123_ORIGIN.to_string());
        del_req.referer = Some(format!("{}/", PAN123_ORIGIN));
        del_req.extra_headers.insert("platform".into(), "web".into());
        del_req.extra_headers.insert("App-Version".into(), "3".into());
        del_req
            .extra_headers
            .insert("Authorization".into(), auth.to_string());
        if let Ok(r) = rt.transport.send(del_req).await {
            if r.is_ok() {
                purged_count += chunk.len();
            }
        }
    }
    (trashed_count, purged_count)
}

pub(crate) async fn cleanup_pan123_temp_unlocked(
    rt: &NetdiskRuntime,
    keep: &HashSet<String>,
) -> AuvResult<(usize, usize)> {
    let Some(auth) = pan123_auth_header(&rt.credentials().pan123_token) else {
        return Ok((0, 0));
    };
    let root = pan123_list_user_dir(rt, &auth, 0).await?;
    let temp_dir_id = root.iter().find_map(|item| {
        let is_dir = item.get("Type").and_then(|v| v.as_i64()) == Some(1);
        let trashed = item.get("Trashed").and_then(|v| v.as_i64()).unwrap_or(0) != 0;
        let name = item.get("FileName").and_then(|v| v.as_str()).unwrap_or("");
        if is_dir && !trashed && name == CLOUD_TEMP_DIR_NAME {
            item.get("FileId")
                .and_then(|v| v.as_i64().or_else(|| v.as_u64().map(|u| u as i64)))
        } else {
            None
        }
    });
    let Some(dir_id) = temp_dir_id else {
        return Ok((0, 0));
    };
    if dir_id <= 0 {
        return Ok((0, 0));
    }
    let items = pan123_list_user_dir(rt, &auth, dir_id).await?;
    let to_delete: Vec<Value> = items
        .into_iter()
        .filter(|it| {
            let name = it.get("FileName").and_then(|v| v.as_str()).unwrap_or("");
            let fid = it
                .get("FileId")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .unwrap_or_default();
            !fid.is_empty() && name != SYNC_DIR_GUARD && !keep.contains(&fid)
        })
        .collect();
    Ok(pan123_trash_and_delete(rt, &auth, &to_delete).await)
}

async fn delete_pan123_tracked(
    rt: &NetdiskRuntime,
    items: &[TrackedTempFile],
) -> AuvResult<(usize, usize)> {
    let Some(auth) = pan123_auth_header(&rt.credentials().pan123_token) else {
        return Ok((0, 0));
    };
    let temp_lock = rt.temp_op_lock(CloudProvider::Pan123);
    let _guard = temp_lock.lock().await;
    let entries: Vec<Value> = items
        .iter()
        .filter_map(|it| {
            if it.file_name == SYNC_DIR_GUARD
                || rt.is_item_actively_tracked(CloudProvider::Pan123, &it.item_id)
            {
                return None;
            }
            let fid = it.item_id.parse::<i64>().ok()?;
            if fid <= 0 {
                return None;
            }
            Some(json!({ "FileId": fid, "FileName": it.file_name }))
        })
        .collect();
    Ok(pan123_trash_and_delete(rt, &auth, &entries).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::MemorySecretStore;
    use crate::http::{HttpResponse, HttpTransport};
    use crate::model::CloudCredentials;
    use crate::netdisk::{
        detect_provider_from_line_or_url, detect_provider_from_share_url, pan123,
        probe_share_detail,
    };
    use async_trait::async_trait;
    use std::sync::{
        atomic::{AtomicU16, AtomicUsize, Ordering},
        Arc, Mutex,
    };
    use std::time::Duration;

    #[derive(Clone)]
    struct RecordedReq {
        url: String,
        body: String,
    }

    struct ScriptedTransport {
        reqs: Mutex<Vec<RecordedReq>>,
        handler: Box<dyn Fn(&HttpRequest, usize) -> HttpResponse + Send + Sync>,
    }

    impl ScriptedTransport {
        fn new(f: impl Fn(&HttpRequest, usize) -> HttpResponse + Send + Sync + 'static) -> Self {
            Self {
                reqs: Mutex::new(Vec::new()),
                handler: Box::new(f),
            }
        }

        fn recorded(&self) -> Vec<RecordedReq> {
            self.reqs.lock().unwrap().clone()
        }
    }

    #[async_trait]
    impl HttpTransport for ScriptedTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            let idx = {
                let mut g = self.reqs.lock().unwrap();
                let i = g.len();
                g.push(RecordedReq {
                    url: req.url.clone(),
                    body: req
                        .body
                        .as_ref()
                        .map(|b| String::from_utf8_lossy(b).into_owned())
                        .unwrap_or_default(),
                });
                i
            };
            Ok((self.handler)(&req, idx))
        }
    }

    fn json_resp(status: u16, v: Value) -> HttpResponse {
        HttpResponse {
            status,
            final_url: String::new(),
            headers: Default::default(),
            set_cookies: String::new(),
            body: v.to_string().into_bytes(),
        }
    }

    fn make_runtime(transport: Arc<ScriptedTransport>, creds: CloudCredentials) -> NetdiskRuntime {
        let store = Arc::new(MemorySecretStore::default());
        crate::host::save_credentials(store.as_ref(), &creds);
        NetdiskRuntime::new(transport, store, Arc::new(AtomicU16::new(41234)))
    }

    #[tokio::test]
    async fn test_cleanup_all_five_drives_purges_tvbox_cache_and_recycle_bin_never_touches_sync_dir() {
        let transport = Arc::new(ScriptedTransport::new(|req, _| {
            let u = req.url.as_str();
            // Quark
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/sort") && u.contains("pdir_fid=0") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [
                                {"fid": "q_sync", "file_name": "地道影视同步", "dir": true},
                                {"fid": "q_temp", "file_name": "TVBox缓存", "dir": true},
                                {"fid": "q_user", "file_name": "我的电影", "dir": true}
                            ]
                        }
                    }),
                );
            }
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/sort")
                && u.contains("pdir_fid=q_temp")
            {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [
                                {"fid": "q_old_1", "file_name": "ep1.mkv", "dir": false},
                                {"fid": "q_keep", "file_name": "ep2.mkv", "dir": false}
                            ]
                        }
                    }),
                );
            }
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/recycle/list") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [
                                {"record_id": "rec_temp_1", "fid": "q_old_1", "pdir_fid": "q_temp", "file_name": "ep1.mkv"},
                                {"record_id": "rec_user_unrelated", "fid": "q_other", "pdir_fid": "q_user", "file_name": "family.mp4"}
                            ]
                        }
                    }),
                );
            }
            // UC
            if u.contains("pc-api.uc.cn/1/clouddrive/file/sort") && u.contains("pdir_fid=0") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [
                                {"fid": "u_sync", "file_name": "地道影视同步", "dir": true},
                                {"fid": "u_temp", "file_name": "TVBox缓存", "dir": true}
                            ]
                        }
                    }),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/sort") && u.contains("pdir_fid=u_temp") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [{"fid": "u_old_1", "file_name": "uc_ep1.mp4", "dir": false}]
                        }
                    }),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/recycle/list") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [{"record_id": "urec_1", "fid": "u_old_1", "pdir_fid": "u_temp", "file_name": "uc_ep1.mp4"}]
                        }
                    }),
                );
            }
            // Baidu
            if u.contains("pan.baidu.com/api/list") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "list": [
                            {"fs_id": 1001, "path": "/TVBox缓存/bd_ep1.mkv", "server_filename": "bd_ep1.mkv", "isdir": 0},
                            {"fs_id": 1002, "path": "/地道影视同步/auv_sync_state.json", "server_filename": "auv_sync_state.json", "isdir": 0}
                        ]
                    }),
                );
            }
            if u.contains("pan.baidu.com/api/gettemplatevariable") {
                return json_resp(200, json!({"errno": 0, "result": {"bdstoken": "tok_bd"}}));
            }
            if u.contains("pan.baidu.com/api/recycle/list") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "list": [
                            {"fs_id": 1001, "path": "/TVBox缓存/bd_ep1.mkv", "server_filename": "bd_ep1.mkv"},
                            {"fs_id": 9999, "path": "/我的照片/keep.jpg", "server_filename": "keep.jpg"}
                        ]
                    }),
                );
            }
            // Ali
            if u.contains("auth.aliyundrive.com/v2/account/token") {
                return json_resp(
                    200,
                    json!({
                        "access_token": "ali_at",
                        "default_drive_id": "drv_def",
                        "resource_drive_id": "drv_res"
                    }),
                );
            }
            if u.contains("/adrive/v3/file/list") {
                let body = String::from_utf8_lossy(req.body.as_deref().unwrap_or(&[]));
                if body.contains("\"parent_file_id\":\"root\"") && body.contains("drv_res") {
                    return json_resp(
                        200,
                        json!({
                            "items": [
                                {"file_id": "a_sync", "name": "地道影视同步", "type": "folder"},
                                {"file_id": "a_temp", "name": "TVBox缓存", "type": "folder"}
                            ]
                        }),
                    );
                }
                if body.contains("\"parent_file_id\":\"a_temp\"") {
                    return json_resp(
                        200,
                        json!({
                            "items": [
                                {"file_id": "a_old_1", "name": "ali_ep1.mp4", "type": "file"}
                            ]
                        }),
                    );
                }
                return json_resp(200, json!({"items": []}));
            }
            // Pan123
            if u.contains("123pan.com/b/api/file/list/new") && u.contains("parentFileId=0") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "InfoList": [
                                {"FileId": 500, "FileName": "地道影视同步", "Type": 1, "Trashed": 0},
                                {"FileId": 600, "FileName": "TVBox缓存", "Type": 1, "Trashed": 0}
                            ]
                        }
                    }),
                );
            }
            if u.contains("123pan.com/b/api/file/list/new") && u.contains("parentFileId=600") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "InfoList": [
                                {"FileId": 601, "FileName": "p123_ep1.mp4", "Type": 0, "Trashed": 0}
                            ]
                        }
                    }),
                );
            }
            json_resp(200, json!({"code": 0, "errno": 0}))
        }));

        let creds = CloudCredentials {
            quark_cookie: "__pus=1; __puus=1".into(),
            uc_cookie: "__pus=1; __puus=1".into(),
            baidu_cookie: "BDUSS=bd1; STOKEN=st1".into(),
            ali_refresh_token: "ali_rt".into(),
            pan123_token: "p123_tok".into(),
            ..Default::default()
        };
        let rt = make_runtime(transport.clone(), creds);
        // Mark q_keep as actively playing so keep_active preserves it!
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Quark,
            item_id: "q_keep".into(),
            file_name: "ep2.mkv".into(),
            extra_drive_id: None,
            episode_url: "nd:quark:raw:p1:s1:f2:t2:0:ep2.mkv".into(),
        });

        let summary = purge_all_temp(&rt, true).await;
        assert_eq!(summary.len(), 5);
        for item in &summary {
            assert!(!item.skipped, "Expected provider {} not skipped", item.provider);
            assert!(item.error.is_none(), "Unexpected error for {}: {:?}", item.provider, item.error);
            assert_eq!(item.deleted_count, 1, "Expected 1 deleted for {}", item.provider);
            assert_eq!(item.recycle_purged_count, 1, "Expected 1 recycle purged for {}", item.provider);
        }

        let reqs = transport.recorded();
        // Verify Quark deleted ONLY q_old_1 (NOT q_keep, NOT q_sync) and purged ONLY rec_temp_1 (NOT rec_user_unrelated)
        let q_del = reqs
            .iter()
            .find(|r| r.url.contains("drive-pc.quark.cn/1/clouddrive/file/delete"))
            .expect("quark delete call");
        assert!(q_del.body.contains("q_old_1"));
        assert!(!q_del.body.contains("q_keep"));
        assert!(!q_del.body.contains("q_sync"));

        let q_rec = reqs
            .iter()
            .find(|r| r.url.contains("drive-pc.quark.cn/1/clouddrive/file/recycle/remove"))
            .expect("quark recycle remove");
        assert!(q_rec.body.contains("rec_temp_1"));
        assert!(!q_rec.body.contains("rec_user_unrelated"));

        // Verify Baidu deleted ONLY /TVBox缓存/bd_ep1.mkv (NOT /地道影视同步) and purged ONLY 1001 (NOT 9999)
        let bd_del = reqs
            .iter()
            .find(|r| r.url.contains("pan.baidu.com/api/filemanager"))
            .expect("baidu filemanager delete");
        let bd_del_decoded = crate::netdisk::url_dec(&bd_del.body);
        assert!(bd_del_decoded.contains("bd_ep1.mkv"), "got: {}", bd_del_decoded);
        assert!(!bd_del_decoded.contains("auv_sync_state.json"));
        let bd_rec = reqs
            .iter()
            .find(|r| r.url.contains("pan.baidu.com/api/recycle/delete"))
            .expect("baidu recycle delete");
        let bd_rec_decoded = crate::netdisk::url_dec(&bd_rec.body);
        assert!(bd_rec_decoded.contains("1001"), "got: {}", bd_rec_decoded);
        assert!(!bd_rec_decoded.contains("9999"));

        // Verify Ali used permanent v3 delete on a_old_1 only
        let ali_del = reqs
            .iter()
            .find(|r| r.url.contains("/adrive/v3/file/delete"))
            .expect("ali v3 delete");
        assert!(ali_del.body.contains("a_old_1"));
        assert!(!ali_del.body.contains("a_sync"));

        // Verify Pan123 trashed + permanently deleted 601 only
        let p123_del = reqs
            .iter()
            .find(|r| r.url.contains("123pan.com/b/api/file/delete"))
            .expect("pan123 permanent delete");
        assert!(p123_del.body.contains("601"));
        assert!(!p123_del.body.contains("500"));
    }

    #[tokio::test]
    async fn test_release_temp_for_episode_deletes_tracked_file_on_player_exit() {
        let transport = Arc::new(ScriptedTransport::new(|req, _| {
            let u = req.url.as_str();
            if u.contains("file/recycle/list") {
                return json_resp(
                    200,
                    json!({
                        "code": 0,
                        "data": {
                            "list": [{"record_id": "rec_ep9", "fid": "q_saved_9", "file_name": "ep9.mkv"}]
                        }
                    }),
                );
            }
            json_resp(200, json!({"code": 0}))
        }));
        let creds = CloudCredentials {
            quark_cookie: "__pus=1; __puus=1".into(),
            ..Default::default()
        };
        let rt = make_runtime(transport.clone(), creds);

        // Non-netdisk URL must be a zero-HTTP no-op
        let noop = release_temp_for_episode(&rt, "https://cdn.example.com/movie.m3u8")
            .await
            .unwrap();
        assert!(noop.is_empty());
        assert!(transport.recorded().is_empty());

        // Track episode saved to TVBox缓存, then release on player exit
        let ep_url = "nd:quark:raw:pwd1:stk1:fid9:ftk9:0:ep9.mkv";
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Quark,
            item_id: "q_saved_9".into(),
            file_name: "ep9.mkv".into(),
            extra_drive_id: None,
            episode_url: ep_url.into(),
        });

        let released = release_temp_for_episode(&rt, ep_url).await.unwrap();
        assert_eq!(released.len(), 1);
        assert_eq!(released[0].deleted_count, 1);
        assert_eq!(released[0].recycle_purged_count, 1);
        assert!(rt.active_tracked_ids_for_provider(CloudProvider::Quark).is_empty());
    }

    #[tokio::test]
    async fn test_baidu_recursive_subfolders_wxlist_auth_surfacing_dlink_and_adtoken_hls() {
        // 1) Unlogged-in Baidu share whose listing returns empty (not dead) must still return
        //    lines with `requires_auth: true`, and playing MUST return `AuthRequired(Baidu)`.
        let empty_transport = Arc::new(ScriptedTransport::new(|req, _| {
            if req.url.contains("pan.baidu.com/s/") {
                return HttpResponse {
                    status: 200,
                    body: b"<html><body>normal baidu shell</body></html>".to_vec(),
                    ..Default::default()
                };
            }
            json_resp(200, json!({"errno": -6, "list": []}))
        }));
        let unauthed_rt = make_runtime(empty_transport, CloudCredentials::default());
        let det = probe_share_detail(
            &unauthed_rt,
            CloudProvider::Baidu,
            "https://pan.baidu.com/s/1abcDEF?pwd=1234",
            "庆余年",
            "wogg",
            "玩偶哥哥",
        )
        .await
        .unwrap();
        assert_eq!(det.play_lines.len(), 2, "Expected 嘟嘟原画 + 嘟嘟普画 lines");
        assert!(det.play_lines[0].episodes[0].requires_auth);
        assert!(det.play_lines[0].episodes[0].url.starts_with("nd:baidu:share:"));

        let err = baidu::resolve_play_playback(&unauthed_rt, &det.play_lines[0].episodes[0].url, true)
            .await
            .unwrap_err();
        assert!(
            matches!(err, AuvError::AuthRequired { provider: CloudProvider::Baidu, .. }),
            "Expected AuthRequired(Baidu), got {:?}",
            err
        );

        // 2) Logged-in Baidu share with nested folder + dlink UA/no-share-referer + /api/streaming adToken
        let bd_transport = Arc::new(ScriptedTransport::new(|req, _| {
            let u = req.url.as_str();
            if u.contains("pan.baidu.com/s/1abcDEF") {
                return HttpResponse {
                    status: 200,
                    body: b"<html>ok</html>".to_vec(),
                    set_cookies: "BAIDUID=b1".into(),
                    ..Default::default()
                };
            }
            if u.contains("/share/verify") {
                return json_resp(200, json!({"errno": 0, "randsk": "rk123"}));
            }
            if u.contains("/api/shorturlinfo") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "shareid": "8888",
                        "uk": "9999",
                        "file_list": [
                            {"fs_id": 10, "server_filename": "4K正片", "isdir": 1, "path": "/4K正片"},
                            {"fs_id": 11, "server_filename": "花絮", "isdir": 1, "path": "/花絮"}
                        ]
                    }),
                );
            }
            if u.contains("/share/list") && u.contains("dir=%2F4K") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "list": [
                            {"fs_id": 201, "server_filename": "S01E01.4K.mkv", "isdir": 0, "size": 3000000000u64, "path": "/4K正片/S01E01.4K.mkv"}
                        ]
                    }),
                );
            }
            if u.contains("/api/gettemplatevariable") {
                return json_resp(200, json!({"errno": 0, "result": {"bdstoken": "bdtok"}}));
            }
            if u.contains("/api/create") {
                return json_resp(200, json!({"errno": 0}));
            }
            if u.contains("/api/list") {
                return json_resp(200, json!({"errno": 0, "list": []}));
            }
            if u.contains("/share/transfer") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "extra": {"list": [{"to": "/TVBox缓存/S01E01.4K.mkv"}]}
                    }),
                );
            }
            if u.contains("/api/filemetas") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "info": [{"dlink": "https://d.pcs.baidu.com/file/mock_dlink"}]
                    }),
                );
            }
            if u.contains("d.pcs.baidu.com/file/mock_dlink") {
                // Reject if wrong share referer is sent or wrong UA
                let bad_ref = req
                    .referer
                    .as_deref()
                    .map(|r| r.contains("/s/"))
                    .unwrap_or(false);
                if bad_ref || req.ua.as_deref() != Some("pan.baidu.com") {
                    return HttpResponse {
                        status: 403,
                        body: b"forbidden".to_vec(),
                        ..Default::default()
                    };
                }
                return HttpResponse {
                    status: 206,
                    body: vec![0x1A, 0x45, 0xDF, 0xA3, 0, 0, 0, 0],
                    ..Default::default()
                };
            }
            if u.contains("/api/streaming") {
                if u.contains("adToken=ad_step2") {
                    return HttpResponse {
                        status: 200,
                        final_url: req.url.clone(),
                        body: b"#EXTM3U\n#EXTINF:10.0,\nhttps://cdn.baidupcs.com/a.ts\n#EXT-X-ENDLIST\n".to_vec(),
                        ..Default::default()
                    };
                }
                return json_resp(400, json!({"errno": 133, "adToken": "ad_step2"}));
            }
            json_resp(200, json!({"errno": 0, "list": []}))
        }));

        let authed_rt = make_runtime(
            bd_transport.clone(),
            CloudCredentials {
                baidu_cookie: "BDUSS=my_bduss; STOKEN=my_stoken".into(),
                ..Default::default()
            },
        );

        let det2 = probe_share_detail(
            &authed_rt,
            CloudProvider::Baidu,
            "https://pan.baidu.com/s/1abcDEF?pwd=1234",
            "庆余年",
            "wogg",
            "玩偶哥哥",
        )
        .await
        .unwrap();
        assert_eq!(det2.play_lines.len(), 2);
        let raw_ep = &det2.play_lines[0].episodes[0];
        let hls_ep = &det2.play_lines[1].episodes[0];
        assert!(raw_ep.url.starts_with("nd:baidu:raw:"));
        assert!(hls_ep.url.starts_with("nd:baidu:hls:"));

        // Raw dlink resolution must succeed with UA pan.baidu.com & BDUSS & no /s/ referer
        let raw_stream = baidu::resolve_play_playback(&authed_rt, &raw_ep.url, true)
            .await
            .unwrap();
        assert_eq!(raw_stream.raw_url, "https://d.pcs.baidu.com/file/mock_dlink");
        assert_eq!(
            raw_stream.headers.get("User-Agent").map(|s| s.as_str()),
            Some("pan.baidu.com")
        );
        assert!(raw_stream
            .headers
            .get("Cookie")
            .map(|c| c.contains("BDUSS=my_bduss"))
            .unwrap_or(false));
        assert!(
            !authed_rt
                .active_tracked_ids_for_provider(CloudProvider::Baidu)
                .is_empty(),
            "Transferred Baidu file must be tracked for player-exit cleanup"
        );

        // HLS resolution must perform 2-step adToken handshake and return verified M3U8 URL
        let hls_stream = baidu::resolve_play_playback(&authed_rt, &hls_ep.url, false)
            .await
            .unwrap();
        assert_eq!(hls_stream.format, "hls");
        assert!(hls_stream.raw_url.contains("adToken=ad_step2"));
    }

    #[tokio::test]
    async fn test_all_five_netdisks_unlogged_in_surface_auth_required_and_non_empty_detail() {
        // Verify URL + line-name provider detection across all 5 drives & variants
        assert_eq!(
            detect_provider_from_share_url("push://https://yun.baidu.com/s/1xyz?pwd=abcd"),
            Some(CloudProvider::Baidu)
        );
        assert_eq!(
            detect_provider_from_share_url("https://pan.baidu.com/share/init?surl=abc123&pwd=1234"),
            Some(CloudProvider::Baidu)
        );
        assert_eq!(
            detect_provider_from_share_url("https://fast.uc.cn/s/uc12345"),
            Some(CloudProvider::Uc)
        );
        assert_eq!(
            detect_provider_from_share_url("https://www.123684.cn/s/k1-k2"),
            Some(CloudProvider::Pan123)
        );
        assert_eq!(
            detect_provider_from_line_or_url("玩偶哥哥 · 嘟嘟原画", "spider_id_123"),
            Some(CloudProvider::Baidu)
        );
        assert_eq!(
            detect_provider_from_line_or_url("夸父4K", "spider_id_456"),
            Some(CloudProvider::Quark)
        );
        assert_eq!(
            detect_provider_from_line_or_url("优汐原画", "spider_id_789"),
            Some(CloudProvider::Uc)
        );
        assert_eq!(
            detect_provider_from_line_or_url("阿狸原画", "spider_id_012"),
            Some(CloudProvider::Ali)
        );
        assert_eq!(
            detect_provider_from_line_or_url("123盘", "spider_id_345"),
            Some(CloudProvider::Pan123)
        );

        let transport = Arc::new(ScriptedTransport::new(|_, _| {
            json_resp(401, json!({"code": 401, "errno": -6, "message": "not login"}))
        }));
        let rt = make_runtime(transport, CloudCredentials::default());

        let cases = [
            (CloudProvider::Quark, "https://pan.quark.cn/s/abc12345"),
            (CloudProvider::Uc, "https://drive.uc.cn/s/uc12345"),
            (CloudProvider::Baidu, "https://pan.baidu.com/s/1bd12345?pwd=1234"),
            (CloudProvider::Ali, "https://www.alipan.com/s/ali12345"),
            (CloudProvider::Pan123, "https://www.123pan.com/s/k1-k2"),
        ];

        for (provider, share_url) in cases {
            let det = probe_share_detail(&rt, provider, share_url, "测试影片", "wogg", "玩偶哥哥")
                .await
                .unwrap();
            assert!(
                !det.play_lines.is_empty(),
                "Expected auth-gated play line for {:?}, got empty detail",
                provider
            );
            let ep = &det.play_lines[0].episodes[0];
            assert!(ep.requires_auth, "Expected requires_auth=true for {:?}", provider);
            let play_res = match provider {
                CloudProvider::Quark => quark::resolve_play_playback(&rt, &ep.url, true).await,
                CloudProvider::Uc => uc::resolve_play_playback(&rt, &ep.url, true).await,
                CloudProvider::Baidu => baidu::resolve_play_playback(&rt, &ep.url, true).await,
                CloudProvider::Ali => ali::resolve_play_playback(&rt, &ep.url, true).await,
                CloudProvider::Pan123 => pan123::resolve_play_playback(&rt, &ep.url).await,
                CloudProvider::Bili => unreachable!(),
            };
            assert!(
                matches!(play_res, Err(AuvError::AuthRequired { provider: p, .. }) if p == provider),
                "Expected AuthRequired({:?}) when unlogged in, got {:?}",
                provider,
                play_res
            );
        }
    }

    #[tokio::test]
    async fn test_quark_quota_full_auto_purges_temp_and_recycle_bin_then_retries_save() {
        let save_calls = Arc::new(AtomicUsize::new(0));
        let sc = save_calls.clone();
        let transport = Arc::new(ScriptedTransport::new(move |req, _| {
            let u = req.url.as_str();
            if u.contains("auth/pc/flush") || u.contains("config?pr=ucpro") {
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=fresh_puus".into(),
                    body: b"{}".to_vec(),
                    ..Default::default()
                };
            }
            if u.contains("file/sort") && u.contains("pdir_fid=0") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "q_temp_dir", "file_name": "TVBox缓存", "dir": true}]}}),
                );
            }
            if u.contains("file/sort") && u.contains("pdir_fid=q_temp_dir") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "q_stale_1", "file_name": "old.mkv", "dir": false}]}}),
                );
            }
            if u.contains("file/recycle/list") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"record_id": "rec_stale_1", "fid": "q_stale_1", "pdir_fid": "q_temp_dir", "file_name": "old.mkv"}]}}),
                );
            }
            if u.contains("share/sharepage/save") {
                let n = sc.fetch_add(1, Ordering::SeqCst);
                if n == 0 {
                    return json_resp(200, json!({"code": 32003, "message": "夸克网盘空间不足"}));
                }
                return json_resp(200, json!({"code": 0, "data": {"task_id": "t_ok"}}));
            }
            if u.contains("/task?") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"status": 2, "save_as": {"save_as_top_fids": ["q_new_fid"]}}}),
                );
            }
            if u.contains("file/download") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": [{"download_url": "https://dl-pc.quark.cn/new.mkv"}]}),
                );
            }
            if u.contains("dl-pc.quark.cn/new.mkv") {
                return HttpResponse {
                    status: 206,
                    body: vec![0x1A, 0x45, 0xDF, 0xA3],
                    ..Default::default()
                };
            }
            json_resp(200, json!({"code": 0}))
        }));

        let rt = make_runtime(
            transport.clone(),
            CloudCredentials {
                quark_cookie: "__pus=m1; __puus=p1".into(),
                ..Default::default()
            },
        );
        let res = quark::resolve_play_playback(
            &rt,
            "nd:quark:raw:pwd1:stk1:f1:ftk1:0:new.mkv",
            true,
        )
        .await
        .expect("should recover from quota full after temp + recycle purge");
        assert_eq!(res.raw_url, "https://dl-pc.quark.cn/new.mkv");
        assert_eq!(save_calls.load(Ordering::SeqCst), 2);
        let reqs = transport.recorded();
        assert!(reqs.iter().any(|r| r.url.contains("file/delete")));
        assert!(reqs.iter().any(|r| r.url.contains("file/recycle/remove")));
        assert_eq!(
            rt.active_tracked_ids_for_provider(CloudProvider::Quark),
            vec!["q_new_fid".to_string()]
        );
    }

    #[tokio::test]
    async fn test_release_temp_works_for_share_url_raw_share_and_spider_episode_exit() {
        let transport = Arc::new(ScriptedTransport::new(|req, _| {
            let u = req.url.as_str();
            if u.contains("pan.baidu.com/s/1shExit") {
                return HttpResponse {
                    status: 200,
                    body: b"<html>ok</html>".to_vec(),
                    ..Default::default()
                };
            }
            if u.contains("/api/shorturlinfo") {
                return json_resp(
                    200,
                    json!({
                        "errno": 0,
                        "shareid": "777",
                        "uk": "888",
                        "file_list": [
                            {"fs_id": 42, "server_filename": "EP01.mkv", "isdir": 0, "size": 1000, "path": "/EP01.mkv"}
                        ]
                    }),
                );
            }
            if u.contains("/api/gettemplatevariable") {
                return json_resp(200, json!({"errno": 0, "result": {"bdstoken": "bt1"}}));
            }
            if u.contains("/api/create") {
                return json_resp(200, json!({"errno": 0}));
            }
            if u.contains("/api/list") {
                return json_resp(200, json!({"errno": 0, "list": []}));
            }
            if u.contains("/share/transfer") {
                return json_resp(
                    200,
                    json!({"errno": 0, "extra": {"list": [{"to": "/TVBox缓存/EP01.mkv"}]}}),
                );
            }
            if u.contains("/api/filemetas") {
                return json_resp(
                    200,
                    json!({"errno": 0, "info": [{"dlink": "https://d.pcs.baidu.com/file/ep01"}]}),
                );
            }
            if u.contains("d.pcs.baidu.com/file/ep01") {
                return HttpResponse {
                    status: 206,
                    body: vec![0x1A, 0x45, 0xDF, 0xA3],
                    ..Default::default()
                };
            }
            if u.contains("/api/recycle/list") {
                return json_resp(
                    200,
                    json!({"errno": 0, "list": [{"fs_id": 42, "path": "/TVBox缓存/EP01.mkv", "server_filename": "EP01.mkv"}]}),
                );
            }
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/recycle/list") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"record_id": "rec_sp1", "fid": "q_sp1", "file_name": "sp.mkv"}]}}),
                );
            }
            json_resp(200, json!({"code": 0, "errno": 0}))
        }));

        let rt = make_runtime(
            transport.clone(),
            CloudCredentials {
                quark_cookie: "__pus=1; __puus=1".into(),
                baidu_cookie: "BDUSS=b_exit".into(),
                ..Default::default()
            },
        );

        // 1) Resolve `nd:baidu:share:...` (recursively resolves `nd:baidu:file:...`), then exit
        //    passing the outer `nd:baidu:share:...` URL — must delete `/TVBox缓存/EP01.mkv`!
        let outer_share_proto = format!(
            "nd:baidu:share:{}",
            crate::netdisk::url_enc("https://pan.baidu.com/s/1shExit")
        );
        let _ = baidu::resolve_play_playback(&rt, &outer_share_proto, true)
            .await
            .expect("resolve outer nd:baidu:share");
        let rel1 = release_temp_for_episode(&rt, &outer_share_proto)
            .await
            .unwrap();
        assert_eq!(rel1.len(), 1);
        assert_eq!(rel1[0].provider, "baidu");
        assert_eq!(rel1[0].deleted_count, 1);
        assert_eq!(rel1[0].recycle_purged_count, 1);
        assert!(rt.active_tracked_ids_for_provider(CloudProvider::Baidu).is_empty());

        // 2) Exit passing raw share URL (`https://pan.quark.cn/s/...`) when Quark file is tracked
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Quark,
            item_id: "q_sp1".into(),
            file_name: "sp.mkv".into(),
            extra_drive_id: None,
            episode_url: "nd:quark:file:pwd1:stk1:f1:tk1:0:sp.mkv".into(),
        });
        let rel2 = release_temp_for_episode(&rt, "https://pan.quark.cn/s/pwd1")
            .await
            .unwrap();
        assert_eq!(rel2.len(), 1);
        assert_eq!(rel2[0].provider, "quark");
        assert_eq!(rel2[0].deleted_count, 1);
        assert_eq!(rel2[0].recycle_purged_count, 1);

        // 3) Exit passing opaque DEX spider episode URL (e.g. 玩偶哥哥) when Quark file is tracked
        rt.track_temp_file(TrackedTempFile {
            provider: CloudProvider::Quark,
            item_id: "q_sp1".into(),
            file_name: "sp.mkv".into(),
            extra_drive_id: None,
            episode_url: "nd:quark:file:pwd1:stk1:f1:tk1:0:sp.mkv".into(),
        });
        let rel3 = release_temp_for_episode(&rt, "wogg_spider_ep_id_01")
            .await
            .unwrap();
        assert_eq!(rel3.len(), 1);
        assert_eq!(rel3[0].deleted_count, 1);

        // 4) Subsequent exit on normal non-netdisk URL when tracker is empty makes ZERO HTTP calls
        let req_count_before = transport.recorded().len();
        let rel4 = release_temp_for_episode(&rt, "https://cdn.example.com/normal.m3u8")
            .await
            .unwrap();
        assert!(rel4.is_empty());
        assert_eq!(transport.recorded().len(), req_count_before);
    }

    #[tokio::test]
    async fn test_quark_rapid_exit_reenter_recovers_from_ghost_fid_file_not_found() {
        // Reproduces the exact user-reported bug on rapid exit + re-enter:
        // 1) Playback #1 transfers episode into TVBox缓存 as `d1642f6dff254454a94cea21db0c1d01`.
        // 2) User exits -> `release_temp_for_episode` triggers async Quark `file/delete` (returns task_id).
        // 3) User immediately re-enters: even if Quark's `file/sort` STILL returns ghost fid
        //    `d1642f6dff254454a94cea21db0c1d01` OR another externally deleted ghost fid `ghost_ext_fid`
        //    whose `file/download` fails with `file not found [...]`, `resolve_play_playback` MUST
        //    skip recently-deleted fids AND automatically fall back to fresh `share/sharepage/save`!
        let save_count = Arc::new(AtomicUsize::new(0));
        let delete_task_polled = Arc::new(AtomicUsize::new(0));
        let sc = save_count.clone();
        let dtp = delete_task_polled.clone();

        let transport = Arc::new(ScriptedTransport::new(move |req, _| {
            let u = req.url.as_str();
            let body = String::from_utf8_lossy(req.body.as_deref().unwrap_or(&[]));
            if u.contains("auth/pc/flush") || u.contains("config?pr=ucpro") {
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=fresh_puus".into(),
                    body: b"{}".to_vec(),
                    ..Default::default()
                };
            }
            if u.contains("file/sort") && u.contains("pdir_fid=0") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "q_temp_dir", "file_name": "TVBox缓存", "dir": true}]}}),
                );
            }
            if u.contains("file/sort") && u.contains("pdir_fid=q_temp_dir") {
                let n = sc.load(Ordering::SeqCst);
                if n == 0 {
                    // Case A: external ghost fid (not in recently_deleted yet) whose download returns `file not found`
                    return json_resp(
                        200,
                        json!({"code": 0, "data": {"list": [{"fid": "d1642f6dff254454a94cea21db0c1d00", "file_name": "ep01_4k_hdr.mkv", "dir": false}]}}),
                    );
                }
                // Case B: after exit delete of `d1642f6dff254454a94cea21db0c1d01`, upstream file/sort STILL returns it briefly
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "d1642f6dff254454a94cea21db0c1d01", "file_name": "ep01_4k_hdr.mkv", "dir": false}]}}),
                );
            }
            if u.contains("file/delete") {
                return json_resp(200, json!({"code": 0, "data": {"task_id": "del_task_1"}}));
            }
            if u.contains("/task?") && u.contains("task_id=del_task_1") {
                dtp.fetch_add(1, Ordering::SeqCst);
                return json_resp(200, json!({"code": 0, "data": {"status": 2}}));
            }
            if u.contains("share/sharepage/save") {
                let n = sc.fetch_add(1, Ordering::SeqCst) + 1;
                return json_resp(200, json!({"code": 0, "data": {"task_id": format!("save_task_{}", n)}}));
            }
            if u.contains("/task?") && u.contains("task_id=save_task_") {
                let saved = if u.contains("save_task_1") {
                    "d1642f6dff254454a94cea21db0c1d01"
                } else {
                    "d1642f6dff254454a94cea21db0c1d02"
                };
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"status": 2, "save_as": {"save_as_top_fids": [saved]}}}),
                );
            }
            if u.contains("file/download") {
                if body.contains("d1642f6dff254454a94cea21db0c1d00")
                    || body.contains("d1642f6dff254454a94cea21db0c1d01") && sc.load(Ordering::SeqCst) >= 2
                {
                    return json_resp(
                        200,
                        json!({"code": 404, "message": "file not found [d1642f6dff254454a94cea21db0c1d00]"}),
                    );
                }
                let url = if body.contains("d1642f6dff254454a94cea21db0c1d02") {
                    "https://dl-pc.quark.cn/ep01_fresh_2.mkv"
                } else {
                    "https://dl-pc.quark.cn/ep01_fresh_1.mkv"
                };
                return json_resp(200, json!({"code": 0, "data": [{"download_url": url}]}));
            }
            if u.contains("dl-pc.quark.cn/") {
                return HttpResponse {
                    status: 206,
                    body: vec![0x1A, 0x45, 0xDF, 0xA3],
                    ..Default::default()
                };
            }
            if u.contains("file/recycle/list") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"record_id": "rec_d1", "fid": "d1642f6dff254454a94cea21db0c1d01", "file_name": "ep01_4k_hdr.mkv"}]}}),
                );
            }
            json_resp(200, json!({"code": 0}))
        }));

        let rt = make_runtime(
            transport.clone(),
            CloudCredentials {
                quark_cookie: "__pus=m1; __puus=p1".into(),
                ..Default::default()
            },
        );
        let ep_url = "nd:quark:raw:pwd1:stk1:src_f1:ftk1:0:ep01_4k_hdr.mkv";

        // Playback #1: ghost fid `...00` returns `file not found` -> must recover by saving fresh `...01`!
        let s1 = quark::resolve_play_playback(&rt, ep_url, true)
            .await
            .expect("should recover from stale cached fid file-not-found via fresh save");
        assert_eq!(s1.raw_url, "https://dl-pc.quark.cn/ep01_fresh_1.mkv");
        assert_eq!(save_count.load(Ordering::SeqCst), 1);
        assert_eq!(
            rt.active_tracked_ids_for_provider(CloudProvider::Quark),
            vec!["d1642f6dff254454a94cea21db0c1d01".to_string()]
        );

        // Rapid exit + concurrent immediate re-enter (race simulation!)
        let (rel_res, s2_res) = tokio::join!(
            release_temp_for_episode(&rt, ep_url),
            async {
                tokio::time::sleep(Duration::from_millis(10)).await;
                quark::resolve_play_playback(&rt, ep_url, true).await
            }
        );
        let rel = rel_res.expect("exit cleanup succeeds");
        assert_eq!(rel.len(), 1);
        assert_eq!(rel[0].deleted_count, 1);
        assert!(
            delete_task_polled.load(Ordering::SeqCst) >= 1,
            "Quark file/delete must poll async task_id"
        );
        let s2 = s2_res.expect("rapid re-enter must skip ghost fid and cleanly save fresh fid");
        assert_eq!(s2.raw_url, "https://dl-pc.quark.cn/ep01_fresh_2.mkv");
        assert_eq!(save_count.load(Ordering::SeqCst), 2);
        assert_eq!(
            rt.active_tracked_ids_for_provider(CloudProvider::Quark),
            vec!["d1642f6dff254454a94cea21db0c1d02".to_string()]
        );
    }

    #[tokio::test]
    async fn test_uc_and_baidu_rapid_exit_reenter_recovers_from_deleted_cached_temp() {
        let uc_saves = Arc::new(AtomicUsize::new(0));
        let bd_transfers = Arc::new(AtomicUsize::new(0));
        let ucs = uc_saves.clone();
        let bdt = bd_transfers.clone();

        let transport = Arc::new(ScriptedTransport::new(move |req, _| {
            let u = req.url.as_str();
            let body = String::from_utf8_lossy(req.body.as_deref().unwrap_or(&[]));
            // UC mocks
            if u.contains("pc-api.uc.cn/1/clouddrive/auth/pc/flush") {
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=uc_fresh".into(),
                    body: b"{}".to_vec(),
                    ..Default::default()
                };
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/sort") && u.contains("pdir_fid=0") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "uc_temp", "file_name": "TVBox缓存", "dir": true}]}}),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/sort") && u.contains("pdir_fid=uc_temp") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"list": [{"fid": "uc_ghost_fid", "file_name": "movie.mkv", "dir": false}]}}),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/share/sharepage/save") {
                ucs.fetch_add(1, Ordering::SeqCst);
                return json_resp(200, json!({"code": 0, "data": {"task_id": "uc_save_ok"}}));
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/task") {
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"status": 2, "save_as": {"save_as_top_fids": ["uc_fresh_fid"]}}}),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/download") {
                if body.contains("uc_ghost_fid") {
                    return json_resp(200, json!({"code": 404, "message": "file not found [uc_ghost_fid]"}));
                }
                if body.contains("uc_fresh_fid") {
                    return json_resp(
                        200,
                        json!({"code": 0, "data": [{"download_url": "https://dl.uc.cn/uc_fresh.mkv"}]}),
                    );
                }
                return json_resp(200, json!({"code": 404, "message": "file not found"}));
            }

            // Baidu mocks
            if u.contains("pan.baidu.com/s/1bdGhost") {
                return HttpResponse { status: 200, body: b"<html>ok</html>".to_vec(), ..Default::default() };
            }
            if u.contains("/api/shorturlinfo") {
                return json_resp(200, json!({"errno": 0, "shareid": "111", "uk": "222"}));
            }
            if u.contains("/api/gettemplatevariable") {
                return json_resp(200, json!({"errno": 0, "result": {"bdstoken": "bd_tok"}}));
            }
            if u.contains("/api/create") {
                return json_resp(200, json!({"errno": 0}));
            }
            if u.contains("/api/list") {
                return json_resp(
                    200,
                    json!({"errno": 0, "list": [{"fs_id": 12, "server_filename": "bd_movie.mkv", "path": "/TVBox缓存/bd_movie.mkv", "isdir": 0}]}),
                );
            }
            if u.contains("/api/filemetas") {
                if bdt.load(Ordering::SeqCst) == 0 {
                    // Cached entry vanished right before filemetas
                    return json_resp(200, json!({"errno": -9, "info": []}));
                }
                return json_resp(
                    200,
                    json!({"errno": 0, "info": [{"dlink": "https://d.pcs.baidu.com/file/bd_fresh"}]}),
                );
            }
            if u.contains("/api/streaming") {
                return json_resp(404, json!({"errno": -9}));
            }
            if u.contains("/share/transfer") {
                bdt.fetch_add(1, Ordering::SeqCst);
                return json_resp(
                    200,
                    json!({"errno": 0, "extra": {"list": [{"to": "/TVBox缓存/bd_movie.mkv"}]}}),
                );
            }
            if u.contains("d.pcs.baidu.com/file/bd_fresh") {
                return HttpResponse { status: 206, body: vec![0x1A, 0x45, 0xDF, 0xA3], ..Default::default() };
            }
            if u.contains("d.pcs.baidu.com/rest/2.0/pcs/file") {
                return HttpResponse { status: 404, body: b"not found".to_vec(), ..Default::default() };
            }
            json_resp(200, json!({"code": 0, "errno": 0}))
        }));

        let rt = make_runtime(
            transport,
            CloudCredentials {
                uc_cookie: "__pus=u1; __puus=u2".into(),
                baidu_cookie: "BDUSS=b1; STOKEN=s1".into(),
                ..Default::default()
            },
        );

        let uc_stream = uc::resolve_play_playback(&rt, "nd:uc:raw:pwd1:stk1:f1:tk1:0:movie.mkv", true)
            .await
            .expect("UC should recover from ghost fid via fresh save");
        assert_eq!(uc_stream.raw_url, "https://dl.uc.cn/uc_fresh.mkv");
        assert_eq!(uc_saves.load(Ordering::SeqCst), 1);

        let bd_ep = format!(
            "nd:baidu:raw:{}:555:{}",
            crate::netdisk::url_enc("https://pan.baidu.com/s/1bdGhost"),
            crate::netdisk::url_enc("bd_movie.mkv")
        );
        let bd_stream = baidu::resolve_play_playback(&rt, &bd_ep, true)
            .await
            .expect("Baidu should recover from deleted cached path via fresh transfer");
        assert_eq!(bd_stream.raw_url, "https://d.pcs.baidu.com/file/bd_fresh");
        assert_eq!(bd_transfers.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn test_quark_speedup_acquire_dl_token_cached_and_refreshed_on_expiry() {
        let token_calls = Arc::new(AtomicUsize::new(0));
        let cdn_probe_calls = Arc::new(AtomicUsize::new(0));
        let reject_tok1 = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let tc = token_calls.clone();
        let cpc = cdn_probe_calls.clone();
        let rt1 = reject_tok1.clone();

        let transport = Arc::new(ScriptedTransport::new(move |req, _| {
            let u = req.url.as_str();
            let body = String::from_utf8_lossy(req.body.as_deref().unwrap_or(&[]));
            if u.contains("auth/pc/flush") || u.contains("config?pr=ucpro") {
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=fresh_puus".into(),
                    body: b"{}".to_vec(),
                    ..Default::default()
                };
            }
            if u.contains("drive-social-api.quark.cn/1/clouddrive/chat/conv/file/acquire_dl_token") {
                let n = tc.fetch_add(1, Ordering::SeqCst) + 1;
                return HttpResponse {
                    status: 200,
                    set_cookies: format!("__puus=social_puus_{}", n),
                    body: json!({
                        "code": 0,
                        "data": {
                            "token": format!("speedup_tok_{}", n),
                            "expired_timestamp": 4_102_444_800u64,
                        }
                    })
                    .to_string()
                    .into_bytes(),
                    ..Default::default()
                };
            }
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/download")
                && u.contains("ve=6.9.7.761")
            {
                assert!(
                    req.ua
                        .as_deref()
                        .unwrap_or("")
                        .contains("QuarkPC/6.9.7.761"),
                    "speedup download must send QuarkPC/6.9.7.761 UA"
                );
                assert!(
                    body.contains(r#""speedup_session":"""#),
                    "speedup download body must include speedup_session: {}",
                    body
                );
                if rt1.load(Ordering::SeqCst) && body.contains("speedup_tok_1") {
                    return json_resp(
                        403,
                        json!({"code": 40300, "message": "token expired"}),
                    );
                }
                let node = if body.contains("speedup_tok_2") {
                    "https://dl-c-zb-u.quark.cn/file_refreshed.mkv"
                } else {
                    "https://dl-c-zb-u.quark.cn/file_fast.mkv"
                };
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=dl_puus_rotated".into(),
                    body: json!({"code": 0, "data": [{"download_url": node}]})
                        .to_string()
                        .into_bytes(),
                    ..Default::default()
                };
            }
            if u.contains("dl-c-zb-u.quark.cn/") {
                cpc.fetch_add(1, Ordering::SeqCst);
                return HttpResponse {
                    status: 206,
                    body: vec![0x1A, 0x45, 0xDF, 0xA3],
                    ..Default::default()
                };
            }
            json_resp(200, json!({"code": 0}))
        }));

        let rt = make_runtime(
            transport,
            CloudCredentials {
                quark_cookie: "__pus=m_speed; __puus=p_init".into(),
                ..Default::default()
            },
        );

        // 1) First call acquires speedup token & resolves `dl-c-*` URL WITHOUT wasting a pre-probe
        let s1 = quark::resolve_owned_file_playback(&rt, "fid_1", "movie.mkv", true)
            .await
            .expect("speedup playback #1");
        assert_eq!(s1.raw_url, "https://dl-c-zb-u.quark.cn/file_fast.mkv");
        assert!(s1
            .headers
            .get("User-Agent")
            .unwrap()
            .contains("QuarkPC/6.9.7.761"));
        assert!(s1
            .headers
            .get("Cookie")
            .unwrap()
            .contains("__puus=dl_puus_rotated"));
        assert_eq!(token_calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            cdn_probe_calls.load(Ordering::SeqCst),
            0,
            "must NOT burn an extra bytes=0-1023 pre-probe on dl-c-* speedup URL"
        );

        // 2) Second call reuses cached grant (0 extra acquire_dl_token calls even after __puus rotated!)
        let s2 = quark::resolve_owned_file_playback(&rt, "fid_2", "movie2.mkv", true)
            .await
            .expect("speedup playback #2 (cached token)");
        assert_eq!(s2.raw_url, "https://dl-c-zb-u.quark.cn/file_fast.mkv");
        assert_eq!(token_calls.load(Ordering::SeqCst), 1);

        // 3) When cached token expires upstream -> automatically clears, acquires tok_2, and succeeds!
        reject_tok1.store(true, Ordering::SeqCst);
        let s3 = quark::resolve_owned_file_playback(&rt, "fid_3", "movie3.mkv", true)
            .await
            .expect("speedup playback #3 after token refresh");
        assert_eq!(s3.raw_url, "https://dl-c-zb-u.quark.cn/file_refreshed.mkv");
        assert_eq!(token_calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn test_quark_speedup_batch_send_fallback_and_uc_cloud_ua() {
        let batch_send_hits = Arc::new(AtomicUsize::new(0));
        let uc_cloud_ua_hits = Arc::new(AtomicUsize::new(0));
        let bsh = batch_send_hits.clone();
        let ucu = uc_cloud_ua_hits.clone();

        let transport = Arc::new(ScriptedTransport::new(move |req, _| {
            let u = req.url.as_str();
            let body = String::from_utf8_lossy(req.body.as_deref().unwrap_or(&[]));
            if u.contains("auth/pc/flush") || u.contains("config?pr=ucpro") {
                return HttpResponse {
                    status: 200,
                    set_cookies: "__puus=fresh_puus".into(),
                    body: b"{}".to_vec(),
                    ..Default::default()
                };
            }
            // Stage 1 direct acquire_dl_token fails -> triggers Stage 2 batch_send + acquire_dl_token
            if u.contains("chat/conv/msg/batch_send") {
                bsh.fetch_add(1, Ordering::SeqCst);
                return json_resp(
                    200,
                    json!({"code": 0, "data": {"msg_list": [{"store_msg_id": "99887766"}]}}),
                );
            }
            if u.contains("chat/conv/file/acquire_dl_token") {
                if body.contains("99887766") {
                    return json_resp(
                        200,
                        json!({"code": 0, "data": {"token": "batch_tok_1", "expired_timestamp": 4_102_444_800u64}}),
                    );
                }
                return json_resp(200, json!({"code": 40001, "message": "need msg"}));
            }
            if u.contains("drive-pc.quark.cn/1/clouddrive/file/download")
                && body.contains("batch_tok_1")
            {
                return json_resp(
                    200,
                    json!({"code": 0, "data": [{"download_url": "https://dl-c-hz.quark.cn/batch_fast.mp4"}]}),
                );
            }
            if u.contains("pc-api.uc.cn/1/clouddrive/file/download")
                && u.contains("sys=win32&ve=1.6.1")
            {
                if req.ua.as_deref().unwrap_or("").contains("uc-cloud-drive/1.6.1")
                    && req.ua.as_deref().unwrap_or("").contains("Channel/ucpan_other_ch")
                {
                    ucu.fetch_add(1, Ordering::SeqCst);
                    return json_resp(
                        200,
                        json!({"code": 0, "data": [{"download_url": "https://dl-uc-fast.uc.cn/owned.mkv"}]}),
                    );
                }
            }
            json_resp(200, json!({"code": 0}))
        }));

        let rt = make_runtime(
            transport,
            CloudCredentials {
                quark_cookie: "__pus=q_b1; __puus=q_p1".into(),
                uc_cookie: "__pus=u_b1; __puus=u_p1".into(),
                ..Default::default()
            },
        );

        let q = quark::resolve_owned_file_playback(&rt, "fid_b", "ep.mp4", true)
            .await
            .expect("Quark Stage 2 batch_send fallback succeeds");
        assert_eq!(q.raw_url, "https://dl-c-hz.quark.cn/batch_fast.mp4");
        assert_eq!(batch_send_hits.load(Ordering::SeqCst), 1);

        let u = uc::resolve_play_playback(&rt, "nd:uc:direct:uc_fid_1:owned.mkv", true)
            .await
            .expect("UC owned file uses UC_CLOUD_UA");
        assert_eq!(u.raw_url, "https://dl-uc-fast.uc.cn/owned.mkv");
        assert!(u
            .headers
            .get("User-Agent")
            .unwrap()
            .contains("uc-cloud-drive/1.6.1"));
        assert_eq!(uc_cloud_ua_hits.load(Ordering::SeqCst), 1);
    }
}
