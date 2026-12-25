use crate::cloud_auth;
use crate::config_loader::load_subscription_from_url;
use crate::douban::{build_douban_meta_placeholder_detail, douban_category, douban_home};
use crate::error::{AuvError, AuvResult};
use crate::host::{load_credentials, save_credentials, SecretStore, SpiderHost};
use crate::http::{HttpTransport, ReqwestTransport};
use crate::live::{load_live_source_groups, order_live_sources_for_default, resolve_custom_live_url};
use crate::maccms::{
    extract_stream_hostname, maccms_category, maccms_detail, maccms_home, maccms_search,
    parse_vod_play_matrix, strip_html_tags,
};
use crate::model::{
    AggregatePanDriveGroup, CategoryPayload, CloudCredentials, CloudFileItem, CloudProvider,
    CloudQrPollResult, CloudQrSession, CustomLiveResolveResult, HomePayload, LiveGroup,
    LoadedConfigResult, ResolvedStream, SiteCapability, TvBoxLiveSource, TvBoxSite,
    TvBoxSubscription, VodCategory, VodDetail, VodItem,
};
use crate::netdisk::{
    self, aggregate_pan_drives, detect_provider_from_share_url, is_aggregate_pan_site,
    probe_share_detail, url_dec, url_enc, NetdiskRuntime,
};
use crate::search::filter_and_rank_vod_items;
use auv_proxy::{
    build_proxied_url, spawn_lan_config_push, spawn_local_proxy_with_profile, LanConfigPushHandle,
    LanPushCallback, ProxyHandle, ProxyProfile, ProxyStats, ProxyUrlOptions,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc, Mutex,
};

pub struct AuvEngine {
    pub transport: Arc<dyn HttpTransport>,
    pub spider_host: Arc<dyn SpiderHost>,
    pub store: Arc<dyn SecretStore>,
    pub netdisk: NetdiskRuntime,
    pub proxy_port: Arc<AtomicU16>,
    proxy_handle: Mutex<Option<ProxyHandle>>,
    lan_push_handle: Mutex<Option<LanConfigPushHandle>>,
    subscription: Mutex<Option<TvBoxSubscription>>,
}

impl AuvEngine {
    pub fn new(
        spider_host: Arc<dyn SpiderHost>,
        store: Arc<dyn SecretStore>,
    ) -> AuvResult<Arc<Self>> {
        let transport: Arc<dyn HttpTransport> = Arc::new(ReqwestTransport::new()?);
        Ok(Self::with_transport(transport, spider_host, store))
    }

    pub fn with_transport(
        transport: Arc<dyn HttpTransport>,
        spider_host: Arc<dyn SpiderHost>,
        store: Arc<dyn SecretStore>,
    ) -> Arc<Self> {
        let proxy_port = Arc::new(AtomicU16::new(0));
        let netdisk = NetdiskRuntime::new(transport.clone(), store.clone(), proxy_port.clone());
        Arc::new(Self {
            transport,
            spider_host,
            store,
            netdisk,
            proxy_port,
            proxy_handle: Mutex::new(None),
            lan_push_handle: Mutex::new(None),
            subscription: Mutex::new(None),
        })
    }

    pub async fn start_local_proxy(&self, profile: ProxyProfile) -> AuvResult<u16> {
        let existing = self.proxy_port.load(Ordering::Relaxed);
        if existing > 0 {
            return Ok(existing);
        }
        let handle = spawn_local_proxy_with_profile(profile)
            .await
            .map_err(AuvError::Other)?;
        let port = handle.port;
        self.proxy_port.store(port, Ordering::Relaxed);
        if let Ok(mut g) = self.proxy_handle.lock() {
            *g = Some(handle);
        }
        Ok(port)
    }

    pub fn get_proxy_stats(&self) -> ProxyStats {
        self.proxy_handle
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|h| h.stats()))
            .unwrap_or_default()
    }

    pub fn build_media_proxy_url(
        &self,
        raw_url: &str,
        ua: Option<String>,
        referer: Option<String>,
        cookie: Option<String>,
        is_live: bool,
    ) -> String {
        let port = self.proxy_port.load(Ordering::Relaxed);
        if port == 0 {
            return raw_url.to_string();
        }
        build_proxied_url(
            port,
            raw_url,
            &ProxyUrlOptions {
                ua,
                referer,
                origin: None,
                cookie,
                hosts: None,
                is_media_stream: !is_live,
                is_live_stream: is_live,
                strip_ts: false,
            },
        )
    }

    pub async fn start_lan_config_push(
        &self,
        device_name: String,
        callback: LanPushCallback,
    ) -> AuvResult<(String, String, u16)> {
        self.stop_lan_config_push();
        let handle = spawn_lan_config_push(device_name, callback)
            .await
            .map_err(AuvError::Other)?;
        let out = (handle.url.clone(), handle.ip.clone(), handle.port);
        if let Ok(mut g) = self.lan_push_handle.lock() {
            *g = Some(handle);
        }
        Ok(out)
    }

    pub fn stop_lan_config_push(&self) {
        if let Ok(mut g) = self.lan_push_handle.lock() {
            if let Some(mut h) = g.take() {
                h.shutdown();
            }
        }
    }

    pub fn get_credentials(&self) -> CloudCredentials {
        load_credentials(self.store.as_ref())
    }

    pub fn set_credentials(&self, creds: CloudCredentials) {
        save_credentials(self.store.as_ref(), &creds);
    }

    pub fn set_active_subscription(&self, sub: TvBoxSubscription) {
        if let Ok(mut g) = self.subscription.lock() {
            *g = Some(sub);
        }
    }

    pub fn active_subscription(&self) -> Option<TvBoxSubscription> {
        self.subscription.lock().ok().and_then(|g| g.clone())
    }

    pub async fn load_subscription(&self, raw_url: &str) -> AuvResult<LoadedConfigResult> {
        let result = load_subscription_from_url(self.transport.as_ref(), raw_url).await?;
        if let LoadedConfigResult::Single { ref subscription } = result {
            self.set_active_subscription(subscription.clone());
        }
        Ok(result)
    }

    pub async fn resolve_custom_live(&self, raw_url: &str) -> AuvResult<CustomLiveResolveResult> {
        resolve_custom_live_url(self.transport.as_ref(), raw_url).await
    }

    pub async fn load_live_groups(&self, source: &TvBoxLiveSource) -> AuvResult<Vec<LiveGroup>> {
        load_live_source_groups(self.transport.as_ref(), source).await
    }

    pub fn order_live_sources(&self, sources: Vec<TvBoxLiveSource>) -> Vec<TvBoxLiveSource> {
        order_live_sources_for_default(sources)
    }

    fn find_site(&self, site_key: &str) -> TvBoxSite {
        if site_key == "__douban__" || site_key.is_empty() {
            return TvBoxSite {
                key: "__douban__".to_string(),
                name: "豆瓣热播".to_string(),
                site_type: 3,
                api: "csp_DouDou".to_string(),
                searchable: false,
                capability: Some(SiteCapability::Ready),
                ..Default::default()
            };
        }
        if let Some(sub) = self.active_subscription() {
            if let Some(found) = sub.sites.into_iter().find(|s| s.key == site_key) {
                return found;
            }
        }
        TvBoxSite {
            key: site_key.to_string(),
            name: site_key.to_string(),
            site_type: 3,
            api: String::new(),
            searchable: true,
            ..Default::default()
        }
    }

    fn resolve_spider_jar(&self, site: &TvBoxSite) -> Option<String> {
        if let Some(ref j) = site.jar {
            if !j.trim().is_empty() {
                return Some(j.clone());
            }
        }
        self.active_subscription().and_then(|s| s.spider)
    }

    fn try_invoke_native_spider(
        &self,
        site: &TvBoxSite,
        action: &str,
        args_json: Value,
    ) -> Option<Value> {
        if !self.spider_host.is_available() || !site.api.starts_with("csp_") {
            return None;
        }
        let jar = self.resolve_spider_jar(site)?;
        let raw = self
            .spider_host
            .invoke_spider(
                jar,
                site.api.clone(),
                site.key.clone(),
                site.ext.clone().unwrap_or_default(),
                action.to_string(),
                args_json.to_string(),
            )
            .ok()?;
        serde_json::from_str::<Value>(&raw).ok()
    }

    pub async fn vod_home(&self, site_key: &str) -> AuvResult<HomePayload> {
        let site = self.find_site(site_key);
        if site.key == "__douban__" || site.api.contains("DouDou") {
            return douban_home(self.transport.as_ref(), &site).await;
        }
        if matches!(site.site_type, 0 | 1 | 4) && site.api.starts_with("http") {
            return maccms_home(self.transport.as_ref(), &site).await;
        }
        if is_aggregate_pan_site(&site) {
            let db = douban_home(self.transport.as_ref(), &site).await?;
            let recommend = db
                .recommend
                .into_iter()
                .map(|mut item| {
                    item.vod_id = format!("ndagg::{}", url_enc(&item.vod_name));
                    item.vod_tag = Some("folder".to_string());
                    item.vod_remarks = Some(match item.vod_remarks {
                        Some(r) => format!("{} · 多盘", r),
                        None => "多盘聚合".to_string(),
                    });
                    item
                })
                .collect();
            return Ok(HomePayload {
                categories: db.categories,
                recommend,
            });
        }
        if let Some(val) = self.try_invoke_native_spider(&site, "home", json!({})) {
            let categories: Vec<VodCategory> = val
                .get("class")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            Some(VodCategory {
                                type_id: c.get("type_id")?.to_string().trim_matches('"').to_string(),
                                type_name: c.get("type_name")?.as_str()?.trim().to_string(),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            let recommend = parse_spider_vod_items(&val, &site);
            if !categories.is_empty() || !recommend.is_empty() {
                return Ok(HomePayload {
                    categories,
                    recommend,
                });
            }
        }
        douban_home(self.transport.as_ref(), &site).await
    }

    pub async fn vod_category(
        &self,
        site_key: &str,
        type_id: &str,
        page: u32,
    ) -> AuvResult<CategoryPayload> {
        let site = self.find_site(site_key);
        if site.key == "__douban__" || site.api.contains("DouDou") {
            return douban_category(self.transport.as_ref(), &site, type_id, page).await;
        }
        if matches!(site.site_type, 0 | 1 | 4) && site.api.starts_with("http") {
            return maccms_category(self.transport.as_ref(), &site, type_id, page).await;
        }
        if is_aggregate_pan_site(&site) {
            let mut p = douban_category(self.transport.as_ref(), &site, type_id, page).await?;
            for item in &mut p.list {
                item.vod_id = format!("ndagg::{}", url_enc(&item.vod_name));
                item.vod_tag = Some("folder".to_string());
            }
            return Ok(p);
        }
        if let Some(val) = self.try_invoke_native_spider(
            &site,
            "category",
            json!({ "tid": type_id, "pg": page.to_string(), "filter": false, "extend": {} }),
        ) {
            let list = parse_spider_vod_items(&val, &site);
            let page_count = val
                .get("pagecount")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .unwrap_or_else(|| if list.len() >= 12 { page + 1 } else { page });
            if !list.is_empty() {
                return Ok(CategoryPayload {
                    list,
                    page,
                    page_count,
                });
            }
        }
        douban_category(self.transport.as_ref(), &site, type_id, page).await
    }

    pub async fn vod_search(
        &self,
        keyword: &str,
        site_keys: Vec<String>,
    ) -> AuvResult<Vec<VodItem>> {
        let kw = keyword.trim();
        if kw.is_empty() {
            return Ok(Vec::new());
        }
        let target_sites: Vec<TvBoxSite> = if site_keys.is_empty() {
            self.active_subscription()
                .map(|s| {
                    s.sites
                        .into_iter()
                        .filter(|site| {
                            site.searchable
                                && !matches!(
                                    site.capability,
                                    Some(SiteCapability::Config) | Some(SiteCapability::Notice)
                                )
                        })
                        .take(10)
                        .collect()
                })
                .unwrap_or_default()
        } else {
            site_keys.iter().map(|k| self.find_site(k)).collect()
        };

        let mut all_hits = Vec::new();
        for site in target_sites {
            if is_aggregate_pan_site(&site) {
                if let Ok(groups) = aggregate_pan_drives(&self.netdisk, kw).await {
                    if !groups.is_empty() {
                        let summary = groups
                            .iter()
                            .map(|g| format!("{}({})", g.alias, g.items.len()))
                            .collect::<Vec<_>>()
                            .join(" / ");
                        all_hits.push(VodItem {
                            vod_id: format!("ndagg::{}", url_enc(kw)),
                            vod_name: kw.to_string(),
                            vod_pic: String::new(),
                            vod_remarks: Some(summary),
                            vod_year: None,
                            vod_score: None,
                            vod_tag: Some("folder".to_string()),
                            site_key: site.key.clone(),
                            site_name: site.name.clone(),
                            is_meta_search: false,
                        });
                    }
                }
                continue;
            }
            if matches!(site.site_type, 0 | 1 | 4) && site.api.starts_with("http") {
                if let Ok(items) = maccms_search(self.transport.as_ref(), &site, kw).await {
                    all_hits.extend(items);
                }
                continue;
            }
            if matches!(site.capability, Some(SiteCapability::Netdisk)) {
                if let Ok(groups) = aggregate_pan_drives(&self.netdisk, kw).await {
                    for g in groups {
                        for res_item in g.items.into_iter().take(3) {
                            if let Some(p) = res_item.provider {
                                all_hits.push(VodItem {
                                    vod_id: format!(
                                        "ndshare::{}:{}",
                                        p.as_str(),
                                        url_enc(&res_item.url)
                                    ),
                                    vod_name: res_item.title,
                                    vod_pic: res_item.pic.unwrap_or_default(),
                                    vod_remarks: Some(p.alias_name().to_string()),
                                    vod_year: None,
                                    vod_score: None,
                                    vod_tag: None,
                                    site_key: site.key.clone(),
                                    site_name: site.name.clone(),
                                    is_meta_search: false,
                                });
                            }
                        }
                    }
                }
                continue;
            }
            if let Some(val) =
                self.try_invoke_native_spider(&site, "search", json!({ "key": kw, "quick": false }))
            {
                let items = parse_spider_vod_items(&val, &site);
                let ranked = filter_and_rank_vod_items(
                    items.into_iter().map(|i| (i, None, None, None)).collect(),
                    kw,
                );
                all_hits.extend(ranked);
            }
        }
        Ok(all_hits)
    }

    pub async fn vod_detail(&self, site_key: &str, vod_id: &str) -> AuvResult<VodDetail> {
        let site = self.find_site(site_key);
        if vod_id.starts_with("msearch::") {
            return Ok(build_douban_meta_placeholder_detail(&site, vod_id));
        }
        if let Some(rest) = vod_id.strip_prefix("ndshare::") {
            if let Some((prov_str, enc_url)) = rest.split_once(':') {
                if let Some(provider) = CloudProvider::from_key(prov_str) {
                    let share_url = url_dec(enc_url);
                    return probe_share_detail(
                        &self.netdisk,
                        provider,
                        &share_url,
                        &site.name,
                        &site.key,
                        &site.name,
                    )
                    .await;
                }
            }
        }
        if matches!(site.site_type, 0 | 1 | 4) && site.api.starts_with("http") {
            if let Some(det) = maccms_detail(self.transport.as_ref(), &site, vod_id).await? {
                return Ok(det);
            }
        }
        if let Some(val) = self.try_invoke_native_spider(&site, "detail", json!({ "ids": [vod_id] }))
        {
            if let Some(item) = val
                .get("list")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
            {
                let play_from = item
                    .get("vod_play_from")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let play_url = item
                    .get("vod_play_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let mut lines =
                    parse_vod_play_matrix(play_from, play_url, &site.key, &site.name);
                // Expand any raw cloud share URLs returned by JAR spiders into playable netdisk episodes!
                let mut expanded_lines = Vec::new();
                for line in lines.drain(..) {
                    if let Some(first_ep) = line.episodes.first() {
                        if let Some(provider) = detect_provider_from_share_url(&first_ep.url) {
                            if let Ok(det) = probe_share_detail(
                                &self.netdisk,
                                provider,
                                &first_ep.url,
                                item.get("vod_name").and_then(|v| v.as_str()).unwrap_or(""),
                                &site.key,
                                &site.name,
                            )
                            .await
                            {
                                expanded_lines.extend(det.play_lines);
                                continue;
                            }
                        }
                    }
                    expanded_lines.push(line);
                }

                return Ok(VodDetail {
                    vod_id: vod_id.to_string(),
                    vod_name: item
                        .get("vod_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    vod_pic: item
                        .get("vod_pic")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                    type_name: item.get("type_name").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    vod_year: item.get("vod_year").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    vod_area: item.get("vod_area").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    vod_remarks: item
                        .get("vod_remarks")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    vod_score: item
                        .get("vod_score")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    vod_actor: item
                        .get("vod_actor")
                        .and_then(|v| v.as_str())
                        .map(strip_html_tags),
                    vod_director: item
                        .get("vod_director")
                        .and_then(|v| v.as_str())
                        .map(strip_html_tags),
                    vod_content: item
                        .get("vod_content")
                        .and_then(|v| v.as_str())
                        .map(strip_html_tags),
                    site_key: site.key,
                    site_name: site.name,
                    play_lines: expanded_lines,
                });
            }
        }
        Err(AuvError::Other("未获取到该影视的播放详情，请切换其他线路或站点".into()))
    }

    pub async fn aggregate_pan_drives(
        &self,
        keyword: &str,
    ) -> AuvResult<Vec<AggregatePanDriveGroup>> {
        aggregate_pan_drives(&self.netdisk, keyword).await
    }

    pub async fn aggregate_pan_share_detail(
        &self,
        provider: CloudProvider,
        share_url: &str,
        title: &str,
        site_key: &str,
        site_name: &str,
    ) -> AuvResult<VodDetail> {
        probe_share_detail(&self.netdisk, provider, share_url, title, site_key, site_name).await
    }

    pub async fn resolve_playable_stream(
        &self,
        episode_url: &str,
        site_key: &str,
        prefer_raw: bool,
    ) -> AuvResult<ResolvedStream> {
        let raw = episode_url.trim();
        if raw.starts_with("nd:quark:")
            || raw.starts_with("quark:")
            || raw.starts_with("quark-direct:")
            || raw.starts_with("quark-share:")
        {
            return netdisk::quark::resolve_play_playback(&self.netdisk, raw, prefer_raw).await;
        }
        if raw.starts_with("nd:uc:") {
            return netdisk::uc::resolve_play_playback(&self.netdisk, raw, prefer_raw).await;
        }
        if raw.starts_with("nd:baidu:") {
            return netdisk::baidu::resolve_play_playback(&self.netdisk, raw, prefer_raw).await;
        }
        if raw.starts_with("nd:ali:") {
            return netdisk::ali::resolve_play_playback(&self.netdisk, raw, prefer_raw).await;
        }
        if raw.starts_with("nd:pan123:") {
            return netdisk::pan123::resolve_play_playback(&self.netdisk, raw).await;
        }

        // If episode came from a JAR spider and is not yet a direct http media URL, invoke spider `player`
        let site = self.find_site(site_key);
        let mut target_url = raw.to_string();
        let mut custom_headers: HashMap<String, String> = HashMap::new();
        if (!target_url.starts_with("http://") && !target_url.starts_with("https://"))
            || (!target_url.contains(".m3u8")
                && !target_url.contains(".mp4")
                && !target_url.contains(".mkv")
                && site.api.starts_with("csp_"))
        {
            if let Some(val) = self.try_invoke_native_spider(
                &site,
                "player",
                json!({ "flag": "", "id": target_url, "vipFlags": [] }),
            ) {
                if let Some(u) = val.get("url").and_then(|v| v.as_str()) {
                    if !u.trim().is_empty() {
                        target_url = u.trim().to_string();
                    }
                }
                if let Some(hdrs) = val.get("header").and_then(|v| v.as_object()) {
                    for (k, v) in hdrs {
                        if let Some(vs) = v.as_str() {
                            custom_headers.insert(k.clone(), vs.to_string());
                        }
                    }
                }
            }
        }

        let lower = target_url.to_ascii_lowercase();
        let format = if lower.contains(".mkv") {
            "mkv"
        } else if lower.contains(".mp4") {
            "mp4"
        } else if lower.contains(".flv") {
            "flv"
        } else {
            "hls"
        }
        .to_string();

        let ua = custom_headers
            .get("User-Agent")
            .or_else(|| custom_headers.get("user-agent"))
            .cloned();
        let referer = custom_headers
            .get("Referer")
            .or_else(|| custom_headers.get("referer"))
            .cloned();
        let cookie = custom_headers
            .get("Cookie")
            .or_else(|| custom_headers.get("cookie"))
            .cloned();

        let proxied = self.build_media_proxy_url(&target_url, ua, referer, cookie, false);
        Ok(ResolvedStream {
            stream_url: proxied,
            raw_url: target_url.clone(),
            upstream_host: extract_stream_hostname(&target_url)
                .unwrap_or_else(|| site.name.clone()),
            format,
            resolution_label: None,
            headers: custom_headers,
        })
    }

    pub async fn cloud_qr_start(&self, provider: CloudProvider) -> AuvResult<CloudQrSession> {
        cloud_auth::start_qr_session(&self.netdisk, provider).await
    }

    pub async fn cloud_qr_poll(&self, session: &CloudQrSession) -> AuvResult<CloudQrPollResult> {
        cloud_auth::poll_qr_session(&self.netdisk, session).await
    }

    pub async fn cloud_pan123_login(&self, passport: &str, password: &str) -> AuvResult<String> {
        cloud_auth::login_pan123_password(&self.netdisk, passport, password).await
    }

    pub async fn cloud_list_dir(
        &self,
        provider: CloudProvider,
        dir_id: &str,
    ) -> AuvResult<Vec<CloudFileItem>> {
        match provider {
            CloudProvider::Quark => netdisk::quark::list_owned_cloud_dir(&self.netdisk, dir_id).await,
            CloudProvider::Uc => netdisk::uc::list_owned_cloud_dir(&self.netdisk, dir_id).await,
            CloudProvider::Baidu => netdisk::baidu::list_owned_cloud_dir(&self.netdisk, dir_id).await,
            CloudProvider::Ali => netdisk::ali::list_owned_cloud_dir(&self.netdisk, dir_id).await,
            _ => Ok(Vec::new()),
        }
    }
}

fn parse_spider_vod_items(val: &Value, site: &TvBoxSite) -> Vec<VodItem> {
    val.get("list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let vod_id = it
                        .get("vod_id")
                        .map(|v| v.to_string().trim_matches('"').to_string())?;
                    let vod_name = it.get("vod_name")?.as_str()?.trim().to_string();
                    if vod_id.is_empty() || vod_name.is_empty() {
                        return None;
                    }
                    Some(VodItem {
                        vod_id,
                        vod_name,
                        vod_pic: it
                            .get("vod_pic")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .to_string(),
                        vod_remarks: it
                            .get("vod_remarks")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        vod_year: it
                            .get("vod_year")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        vod_score: it
                            .get("vod_score")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        vod_tag: it
                            .get("vod_tag")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        site_key: site.key.clone(),
                        site_name: site.name.clone(),
                        is_meta_search: false,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}
