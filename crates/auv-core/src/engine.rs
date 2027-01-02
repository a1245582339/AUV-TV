use crate::ai_search::{
    ai_smart_search_with_options, has_local_ai_provider_config, AiSmartSearchResult,
};
use crate::ai_vault::{AiProviderConfig, AiVaultStatusSummary};
use crate::cloud_auth;
use crate::config_loader::load_subscription_from_url;
use crate::douban::{build_douban_meta_placeholder_detail, douban_category, douban_home};
use crate::error::{AuvError, AuvResult};
use crate::follow::{
    count_real_episodes_from_lines, normalize_media_title, FollowSeriesRecord, FollowUpdateResult,
};
use crate::health::{
    load_health_ledger, now_unix_ms, save_health_ledger, SiteHealthLedger, SiteProbeOutcome,
    SiteWithHealth,
};
use crate::host::{load_credentials, save_credentials, SecretStore, SpiderHost};
use crate::http::{HttpRequest, HttpTransport, ReqwestTransport, StrictAiTransport};
use crate::live::{load_live_source_groups, order_live_sources_for_default, resolve_custom_live_url};
use crate::maccms::{
    decode_spider_flag_url, detect_netdisk_provider_from_text, extract_stream_hostname,
    is_direct_playable_stream_url, maccms_category, maccms_detail, maccms_home, maccms_search,
    parse_spider_play_matrix, strip_html_tags, AUV_PLAY_FLAG_HEADER,
};
use crate::model::{
    AggregatePanDriveGroup, CategoryPayload, CloudCredentials, CloudFileItem, CloudProvider,
    CloudQrPollResult, CloudQrSession, CustomLiveResolveResult, ExternalSubtitle, HomePayload,
    LiveGroup, LoadedConfigResult, ResolvedStream, SiteCapability, TvBoxLiveSource, TvBoxSite,
    TvBoxSubscription, VodCategory, VodDetail, VodItem,
};
use crate::netdisk::{
    self, aggregate_pan_drives, detect_provider_from_share_url, is_aggregate_pan_site,
    probe_share_detail, url_dec, url_enc, NetdiskRuntime,
};
use crate::probe::{
    probe_single_site, probe_stream_url_raw, PlayCandidateInput, StreamProbeResult,
    DEFAULT_SITE_PROBE_CONCURRENCY, DEFAULT_STREAM_PROBE_CONCURRENCY,
};
use crate::search::filter_and_rank_vod_items;
use crate::sync::{
    claim_device_pairing_code, clear_and_sync_ai_provider_config, create_device_pairing_code,
    get_ai_vault_status, poll_device_pairing_status, remove_netdisk_device,
    save_and_sync_ai_provider_config, sync_ai_vault_now, sync_netdisk_now,
    test_ai_provider_connection, AiConnectionTestResult, NetdiskPairingClaimResult,
    NetdiskPairingCreateResult, NetdiskPairingPollResult, NetdiskRemoveDeviceResult,
    NetdiskSyncResult, SyncStateV2, SyncedDeviceInfo,
};
use auv_proxy::{
    build_proxied_url_with_extra, spawn_lan_ai_search_push, spawn_lan_config_push,
    spawn_local_proxy_with_profile, LanAiSearchCallback, LanAiSearchHandle, LanAiSearchStatus,
    LanConfigPushHandle, LanPushCallback, ProxyHandle, ProxyProfile, ProxyStats, ProxyUrlOptions,
};
use futures_util::future::join_all;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tokio::sync::Semaphore;

pub struct AuvEngine {
    pub transport: Arc<dyn HttpTransport>,
    pub ai_transport: Arc<dyn HttpTransport>,
    pub spider_host: Arc<dyn SpiderHost>,
    pub store: Arc<dyn SecretStore>,
    pub netdisk: NetdiskRuntime,
    pub proxy_port: Arc<AtomicU16>,
    proxy_handle: Mutex<Option<ProxyHandle>>,
    lan_push_handle: Mutex<Option<LanConfigPushHandle>>,
    lan_ai_search_handle: Mutex<Option<LanAiSearchHandle>>,
    subscription: Mutex<Option<TvBoxSubscription>>,
    health_ledger: Mutex<SiteHealthLedger>,
    spider_episode_flags: Mutex<HashMap<(String, String), String>>,
}

impl AuvEngine {
    pub fn new(
        spider_host: Arc<dyn SpiderHost>,
        store: Arc<dyn SecretStore>,
    ) -> AuvResult<Arc<Self>> {
        let transport: Arc<dyn HttpTransport> = Arc::new(ReqwestTransport::new()?);
        let ai_transport: Arc<dyn HttpTransport> = Arc::new(StrictAiTransport::new()?);
        Ok(Self::with_transports(
            transport,
            ai_transport,
            spider_host,
            store,
        ))
    }

    pub fn with_transport(
        transport: Arc<dyn HttpTransport>,
        spider_host: Arc<dyn SpiderHost>,
        store: Arc<dyn SecretStore>,
    ) -> Arc<Self> {
        let ai_transport = transport.clone();
        Self::with_transports(transport, ai_transport, spider_host, store)
    }

    pub fn with_transports(
        transport: Arc<dyn HttpTransport>,
        ai_transport: Arc<dyn HttpTransport>,
        spider_host: Arc<dyn SpiderHost>,
        store: Arc<dyn SecretStore>,
    ) -> Arc<Self> {
        let proxy_port = Arc::new(AtomicU16::new(0));
        let netdisk = NetdiskRuntime::new(transport.clone(), store.clone(), proxy_port.clone());
        let initial_ledger = load_health_ledger(store.as_ref());
        Arc::new(Self {
            transport,
            ai_transport,
            spider_host,
            store,
            netdisk,
            proxy_port,
            proxy_handle: Mutex::new(None),
            lan_push_handle: Mutex::new(None),
            lan_ai_search_handle: Mutex::new(None),
            subscription: Mutex::new(None),
            health_ledger: Mutex::new(initial_ledger),
            spider_episode_flags: Mutex::new(HashMap::new()),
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
        self.build_media_proxy_url_full(raw_url, ua, referer, None, cookie, None, None, is_live)
    }

    fn build_media_proxy_url_full(
        &self,
        raw_url: &str,
        ua: Option<String>,
        referer: Option<String>,
        origin: Option<String>,
        cookie: Option<String>,
        hosts: Option<String>,
        extra_headers: Option<&BTreeMap<String, String>>,
        is_live: bool,
    ) -> String {
        if is_loopback_http_url(raw_url) {
            return raw_url.to_string();
        }
        let port = self.proxy_port.load(Ordering::Relaxed);
        if port == 0 {
            return raw_url.to_string();
        }
        build_proxied_url_with_extra(
            port,
            raw_url,
            &ProxyUrlOptions {
                ua,
                referer,
                origin,
                cookie,
                hosts,
                is_media_stream: !is_live,
                is_live_stream: is_live,
                is_cloud_netdisk: false,
                strip_ts: false,
            },
            extra_headers,
        )
    }

    fn record_spider_episode_flag(&self, site_key: &str, ep_url: &str, flag: &str) {
        let f = flag.trim();
        let u = ep_url.trim();
        if f.is_empty() || u.is_empty() {
            return;
        }
        if let Ok(mut map) = self.spider_episode_flags.lock() {
            if map.len() >= 4096 {
                map.clear();
            }
            map.insert((site_key.to_string(), u.to_string()), f.to_string());
        }
    }

    fn lookup_spider_episode_flag(&self, site_key: &str, ep_url: &str) -> Option<String> {
        let u = ep_url.trim();
        self.spider_episode_flags
            .lock()
            .ok()
            .and_then(|map| map.get(&(site_key.to_string(), u.to_string())).cloned())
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

    pub async fn start_lan_ai_search_push(
        &self,
        device_name: String,
        callback: LanAiSearchCallback,
    ) -> AuvResult<(String, String, u16)> {
        self.stop_lan_ai_search_push();
        let handle = spawn_lan_ai_search_push(device_name, callback)
            .await
            .map_err(AuvError::Other)?;
        let out = (handle.url.clone(), handle.ip.clone(), handle.port);
        if let Ok(mut g) = self.lan_ai_search_handle.lock() {
            *g = Some(handle);
        }
        Ok(out)
    }

    pub fn update_lan_ai_search_status(&self, status: LanAiSearchStatus) {
        if let Ok(g) = self.lan_ai_search_handle.lock() {
            if let Some(ref h) = *g {
                h.update_status(status);
            }
        }
    }

    pub fn stop_lan_ai_search_push(&self) {
        if let Ok(mut g) = self.lan_ai_search_handle.lock() {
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

    async fn try_invoke_native_spider_async(
        &self,
        site: &TvBoxSite,
        action: &str,
        args_json: Value,
    ) -> Option<Value> {
        if !self.spider_host.is_available() || !site.api.starts_with("csp_") {
            return None;
        }
        let jar = self.resolve_spider_jar(site)?;
        let host = self.spider_host.clone();
        let api = site.api.clone();
        let key = site.key.clone();
        let ext = site.ext.clone().unwrap_or_default();
        let act = action.to_string();
        let args = args_json.to_string();
        let raw = tokio::task::spawn_blocking(move || {
            host.invoke_spider(jar, api, key, ext, act, args).ok()
        })
        .await
        .ok()
        .flatten()?;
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
        if let Some(val) = self
            .try_invoke_native_spider_async(&site, "home", json!({}))
            .await
        {
            let categories: Vec<VodCategory> = val
                .get("class")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|c| {
                            Some(VodCategory {
                                type_id: json_val_to_string(c.get("type_id")?)?,
                                type_name: json_val_to_string(c.get("type_name")?)?.trim().to_string(),
                            })
                        })
                        .filter(|c| !c.type_id.is_empty() && !c.type_name.is_empty())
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
        if let Some(val) = self
            .try_invoke_native_spider_async(
                &site,
                "category",
                json!({ "tid": type_id, "pg": page.to_string(), "filter": false, "extend": {} }),
            )
            .await
        {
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
        // Strict empty-shell rule: never fabricate or search any hardcoded upstreams when no subscription is configured.
        let active_sub = match self.active_subscription() {
            Some(sub) if !sub.sites.is_empty() => sub,
            _ => return Ok(Vec::new()),
        };

        let is_noise_site = |site: &TvBoxSite| -> bool {
            let label = format!("{} {} {}", site.key, site.name, site.api);
            site.api.contains("DouDou")
                || [
                    "虎牙", "斗鱼", "直播", "MV", "演唱会", "听书", "相声", "小品", "戏曲",
                    "少儿", "儿童", "小学", "初中", "高中", "课堂", "兔小贝", "贝乐虎", "蜻蜓",
                    "DJ", "急救", "看球", "回放", "音乐", "易听", "有声", "小说", "教学",
                ]
                .iter()
                .any(|p| label.contains(p))
        };
        let is_flagship_drama = |site: &TvBoxSite| -> bool {
            let label = format!("{} {} {}", site.key, site.name, site.api).to_lowercase();
            [
                "厂长", "czsapp", "newcz", "立播", "libvio", "瓜子", "appgz", "光影", "文采",
                "jpys", "糯米", "nmys", "花生", "huashu", "比特", "bttwoo", "奶酪", "热播",
                "apptt", "橘猫", "jumi", "荐片", "风云", "皮蛋", "低端", "苹果", "南瓜",
            ]
            .iter()
            .any(|p| label.contains(p))
        };

        let target_sites: Vec<TvBoxSite> = if site_keys.is_empty() {
            let mut picked: Vec<TvBoxSite> = self
                .get_healthy_sites(false)
                .into_iter()
                .filter(|site| site.searchable && !is_noise_site(site))
                .collect();
            if picked.is_empty() {
                for site in self.get_healthy_sites(true) {
                    if site.searchable && !is_noise_site(&site) {
                        picked.push(site);
                    }
                }
            }
            // Interleave direct MacCMS, flagship drama CSP sites, remaining drama sites, and netdisk sites up to 26
            let mut direct_cms = Vec::new();
            let mut flagship_csp = Vec::new();
            let mut other_csp = Vec::new();
            let mut netdisk_sites = Vec::new();
            for s in picked {
                if matches!(s.site_type, 0 | 1 | 4) && s.api.starts_with("http") {
                    direct_cms.push(s);
                } else if matches!(s.capability, Some(SiteCapability::Netdisk)) || is_aggregate_pan_site(&s) {
                    netdisk_sites.push(s);
                } else if is_flagship_drama(&s) {
                    flagship_csp.push(s);
                } else {
                    other_csp.push(s);
                }
            }
            let mut drama_csp = flagship_csp;
            drama_csp.extend(other_csp);

            let mut ordered = Vec::new();
            ordered.extend(direct_cms);
            let max_len = drama_csp.len().max(netdisk_sites.len());
            for i in 0..max_len {
                if i < drama_csp.len() {
                    ordered.push(drama_csp[i].clone());
                }
                if i < netdisk_sites.len() && i < 8 {
                    ordered.push(netdisk_sites[i].clone());
                }
            }
            ordered.into_iter().take(26).collect()
        } else {
            site_keys
                .iter()
                .filter_map(|k| active_sub.sites.iter().find(|s| s.key == *k).cloned())
                .collect()
        };

        if target_sites.is_empty() {
            return Ok(Vec::new());
        }

        let sem = Arc::new(Semaphore::new(12));
        let futs = target_sites.into_iter().map(|site| {
            let sem_c = sem.clone();
            async move {
                let _permit = sem_c.acquire().await.ok();
                let timeout_ms = if matches!(site.capability, Some(SiteCapability::Netdisk)) || is_aggregate_pan_site(&site) {
                    8_000
                } else {
                    6_500
                };
                tokio::time::timeout(
                    Duration::from_millis(timeout_ms),
                    self.search_single_site(&site, kw),
                )
                .await
                .unwrap_or_default()
            }
        });

        let grouped = join_all(futs).await;
        let mut seen_hits = std::collections::HashSet::new();
        let mut all_hits = Vec::new();
        for hits in grouped {
            for hit in hits {
                let dedup_key = format!("{}::{}", hit.site_key, hit.vod_id);
                if seen_hits.insert(dedup_key) {
                    all_hits.push(hit);
                }
            }
        }

        // Enrich any hit missing a cover poster (e.g. PanSou netdisk entries) from sibling VOD hits with the same title
        let mut cover_by_title: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        for hit in &all_hits {
            if !hit.vod_pic.trim().is_empty() {
                let norm = crate::search::normalize_for_search_match(&hit.vod_name, true);
                if !norm.is_empty() {
                    cover_by_title
                        .entry(norm)
                        .or_insert_with(|| hit.vod_pic.clone());
                }
            }
        }
        if !cover_by_title.is_empty() {
            for hit in &mut all_hits {
                if hit.vod_pic.trim().is_empty() {
                    let norm = crate::search::normalize_for_search_match(&hit.vod_name, true);
                    if let Some(pic) = cover_by_title.get(&norm) {
                        hit.vod_pic = pic.clone();
                    }
                }
            }
        }

        all_hits.sort_by(|a, b| {
            let sa = crate::search::score_vod_relevance(
                &crate::search::SearchMeta {
                    vod_name: &a.vod_name,
                    vod_remarks: a.vod_remarks.as_deref(),
                    ..Default::default()
                },
                kw,
            );
            let sb = crate::search::score_vod_relevance(
                &crate::search::SearchMeta {
                    vod_name: &b.vod_name,
                    vod_remarks: b.vod_remarks.as_deref(),
                    ..Default::default()
                },
                kw,
            );
            sb.cmp(&sa)
                .then_with(|| (!b.vod_pic.trim().is_empty()).cmp(&(!a.vod_pic.trim().is_empty())))
        });
        Ok(all_hits)
    }

    async fn search_single_site(&self, site: &TvBoxSite, kw: &str) -> Vec<VodItem> {
        if is_aggregate_pan_site(site) {
            if let Ok(groups) = aggregate_pan_drives(&self.netdisk, kw).await {
                if !groups.is_empty() {
                    let summary = groups
                        .iter()
                        .map(|g| format!("{}({})", g.alias, g.items.len()))
                        .collect::<Vec<_>>()
                        .join(" / ");
                    return vec![VodItem {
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
                    }];
                }
            }
            return Vec::new();
        }
        if matches!(site.site_type, 0 | 1 | 4) && site.api.starts_with("http") {
            return maccms_search(self.transport.as_ref(), site, kw)
                .await
                .unwrap_or_default();
        }
        // Always try real native DEX / JVM spider first for ALL configured `csp_*` sites (both drama AND netdisk sites like 玩偶哥哥/聚剧/抠抠/优汐)
        if let Some(val) = self
            .try_invoke_native_spider_async(site, "search", json!({ "key": kw, "quick": false }))
            .await
        {
            let items = parse_spider_vod_items(&val, site);
            let ranked = filter_and_rank_vod_items(
                items.into_iter().map(|i| (i, None, None, None)).collect(),
                kw,
            );
            if !ranked.is_empty() {
                return ranked;
            }
        }
        // For configured netdisk sites whose spider returned empty/unavailable, fall back to provider-scoped PanSou lookup
        if matches!(site.capability, Some(SiteCapability::Netdisk)) {
            let label = format!("{} {} {}", site.key, site.name, site.api).to_lowercase();
            let scoped_provider = if label.contains("uc") || label.contains("uuss") || label.contains("优汐") {
                Some(CloudProvider::Uc)
            } else if label.contains("ypanso") || label.contains("夸父") || label.contains("夸克") || label.contains("kkss") {
                Some(CloudProvider::Quark)
            } else if label.contains("bpanso") || label.contains("嘟嘟") || label.contains("百度") {
                Some(CloudProvider::Baidu)
            } else if label.contains("ali") || label.contains("阿狸") {
                Some(CloudProvider::Ali)
            } else if label.contains("123") {
                Some(CloudProvider::Pan123)
            } else {
                None
            };
            let mut hits = Vec::new();
            if let Ok(groups) = aggregate_pan_drives(&self.netdisk, kw).await {
                for g in groups {
                    if let Some(expected) = scoped_provider {
                        if g.provider != Some(expected) {
                            continue;
                        }
                    }
                    for res_item in g.items.into_iter().take(4) {
                        if let Some(p) = res_item.provider {
                            hits.push(VodItem {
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
            return hits;
        }
        Vec::new()
    }

    pub async fn vod_detail(&self, site_key: &str, vod_id: &str) -> AuvResult<VodDetail> {
        let site = self.find_site(site_key);
        if vod_id.starts_with("msearch::") {
            return Ok(build_douban_meta_placeholder_detail(&site, vod_id));
        }
        if let Some(rest) = vod_id.strip_prefix("maccms_fb::") {
            if let Some((api_url, raw_id)) = rest.split_once("@@") {
                let fb_site = TvBoxSite {
                    key: site.key.clone(),
                    name: site.name.clone(),
                    site_type: 1,
                    api: api_url.to_string(),
                    searchable: true,
                    ..Default::default()
                };
                if let Some(det) = maccms_detail(self.transport.as_ref(), &fb_site, raw_id).await? {
                    return Ok(det);
                }
            }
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
                if site.site_type == 4 {
                    for line in &det.play_lines {
                        for ep in &line.episodes {
                            if let Some(flag) = ep.headers.get(AUV_PLAY_FLAG_HEADER) {
                                self.record_spider_episode_flag(&site.key, &ep.url, flag);
                            }
                        }
                    }
                }
                return Ok(det);
            }
        }
        if let Some(val) = self
            .try_invoke_native_spider_async(&site, "detail", json!({ "ids": [vod_id] }))
            .await
        {
            if let Some(item) = val
                .get("list")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
            {
                let play_from = item
                    .get("vod_play_from")
                    .and_then(json_val_to_string)
                    .unwrap_or_default();
                let play_url = item
                    .get("vod_play_url")
                    .and_then(json_val_to_string)
                    .unwrap_or_default();
                let mut lines =
                    parse_spider_play_matrix(&play_from, &play_url, &site.key, &site.name);
                let creds = self.get_credentials();
                let title_str = item
                    .get("vod_name")
                    .and_then(json_val_to_string)
                    .unwrap_or_default();

                // Expand raw cloud share URLs into playable netdisk episodes, while surfacing
                // `requires_auth = true` on any unexpanded netdisk line whose drive isn't logged in.
                let mut expanded_lines = Vec::new();
                for mut line in lines.drain(..) {
                    for ep in &line.episodes {
                        if let Some(flag) = ep.headers.get(AUV_PLAY_FLAG_HEADER) {
                            self.record_spider_episode_flag(&site.key, &ep.url, flag);
                        }
                    }
                    if let Some(first_ep) = line.episodes.first() {
                        let raw_first = unwrap_push_and_flag(&first_ep.url);
                        if let Some(provider) = detect_provider_from_share_url(&raw_first) {
                            match probe_share_detail(
                                &self.netdisk,
                                provider,
                                &raw_first,
                                &title_str,
                                &site.key,
                                &site.name,
                            )
                            .await
                            {
                                Ok(det) if !det.play_lines.is_empty() => {
                                    expanded_lines.extend(det.play_lines);
                                    continue;
                                }
                                Err(AuvError::AuthRequired { provider: p, .. }) => {
                                    line.cloud_provider = Some(p);
                                    line.share_url = Some(raw_first);
                                    for ep in &mut line.episodes {
                                        ep.netdisk_type = Some(p);
                                        ep.requires_auth = true;
                                    }
                                    expanded_lines.push(line);
                                    continue;
                                }
                                _ => {
                                    if !is_provider_logged_in(&creds, provider) {
                                        line.cloud_provider = Some(provider);
                                        line.share_url = Some(raw_first);
                                        for ep in &mut line.episodes {
                                            ep.netdisk_type = Some(provider);
                                            ep.requires_auth = true;
                                        }
                                    }
                                    expanded_lines.push(line);
                                    continue;
                                }
                            }
                        }
                    }
                    if let Some(provider) = line.cloud_provider {
                        if !is_provider_logged_in(&creds, provider) {
                            for ep in &mut line.episodes {
                                ep.netdisk_type = Some(provider);
                                ep.requires_auth = true;
                            }
                        }
                    }
                    expanded_lines.push(line);
                }

                return Ok(VodDetail {
                    vod_id: vod_id.to_string(),
                    vod_name: title_str,
                    vod_pic: item
                        .get("vod_pic")
                        .and_then(json_val_to_string)
                        .unwrap_or_default(),
                    type_name: item.get("type_name").and_then(json_val_to_string),
                    vod_year: item.get("vod_year").and_then(json_val_to_string),
                    vod_area: item.get("vod_area").and_then(json_val_to_string),
                    vod_remarks: item.get("vod_remarks").and_then(json_val_to_string),
                    vod_score: item.get("vod_score").and_then(json_val_to_string),
                    vod_actor: item
                        .get("vod_actor")
                        .and_then(json_val_to_string)
                        .map(|s| strip_html_tags(&s)),
                    vod_director: item
                        .get("vod_director")
                        .and_then(json_val_to_string)
                        .map(|s| strip_html_tags(&s)),
                    vod_content: item
                        .get("vod_content")
                        .and_then(json_val_to_string)
                        .map(|s| strip_html_tags(&s)),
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
        self.resolve_playable_stream_internal(episode_url, site_key, prefer_raw, None, true)
            .await
    }

    pub async fn resolve_playable_stream_with_flag(
        &self,
        episode_url: &str,
        site_key: &str,
        flag: &str,
        prefer_raw: bool,
    ) -> AuvResult<ResolvedStream> {
        let flag_opt = (!flag.trim().is_empty()).then_some(flag.trim());
        self.resolve_playable_stream_internal(episode_url, site_key, prefer_raw, flag_opt, true)
            .await
    }

    async fn resolve_netdisk_scheme(
        &self,
        raw: &str,
        prefer_raw: bool,
    ) -> Option<AuvResult<ResolvedStream>> {
        if raw.starts_with("nd:quark:")
            || raw.starts_with("quark:")
            || raw.starts_with("quark-direct:")
            || raw.starts_with("quark-share:")
        {
            return Some(netdisk::quark::resolve_play_playback(&self.netdisk, raw, prefer_raw).await);
        }
        if raw.starts_with("nd:uc:") {
            return Some(netdisk::uc::resolve_play_playback(&self.netdisk, raw, prefer_raw).await);
        }
        if raw.starts_with("nd:baidu:") {
            return Some(netdisk::baidu::resolve_play_playback(&self.netdisk, raw, prefer_raw).await);
        }
        if raw.starts_with("nd:ali:") {
            return Some(netdisk::ali::resolve_play_playback(&self.netdisk, raw, prefer_raw).await);
        }
        if raw.starts_with("nd:pan123:") {
            return Some(netdisk::pan123::resolve_play_playback(&self.netdisk, raw).await);
        }
        None
    }

    async fn resolve_share_url_to_stream(
        &self,
        provider: CloudProvider,
        share_url: &str,
        site: &TvBoxSite,
        prefer_raw: bool,
    ) -> AuvResult<ResolvedStream> {
        let creds = self.get_credentials();
        if !is_provider_logged_in(&creds, provider) {
            return Err(AuvError::AuthRequired {
                provider,
                message: format!(
                    "播放{}线路需要先登录{}账号",
                    provider.alias_name(),
                    provider.display_name()
                ),
            });
        }
        let det = probe_share_detail(
            &self.netdisk,
            provider,
            share_url,
            &site.name,
            &site.key,
            &site.name,
        )
        .await?;
        let first_ep_url = det
            .play_lines
            .iter()
            .flat_map(|l| l.episodes.iter())
            .map(|e| e.url.trim())
            .find(|u| !u.is_empty())
            .ok_or_else(|| AuvError::ShareDead("该网盘分享暂无可播放视频文件".into()))?;
        if let Some(res) = self.resolve_netdisk_scheme(first_ep_url, prefer_raw).await {
            return res;
        }
        Err(AuvError::Other("网盘分享未能解析出有效视频流".into()))
    }

    async fn resolve_playable_stream_internal(
        &self,
        episode_url: &str,
        site_key: &str,
        prefer_raw: bool,
        explicit_flag: Option<&str>,
        allow_sniff: bool,
    ) -> AuvResult<ResolvedStream> {
        let raw_trimmed = episode_url.trim();
        let (decoded_flag, raw_id) = match decode_spider_flag_url(raw_trimmed) {
            Some((f, inner)) => (Some(f), inner),
            None => (None, raw_trimmed.to_string()),
        };
        let resolved_flag = explicit_flag
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or(decoded_flag.filter(|s| !s.is_empty()))
            .or_else(|| self.lookup_spider_episode_flag(site_key, raw_trimmed))
            .or_else(|| self.lookup_spider_episode_flag(site_key, &raw_id))
            .unwrap_or_default();

        if let Some(res) = self.resolve_netdisk_scheme(&raw_id, prefer_raw).await {
            return res;
        }

        let site = self.find_site(site_key);

        if let Some(rest) = raw_id.strip_prefix("ndshare::") {
            if let Some((prov_str, enc_url)) = rest.split_once(':') {
                if let Some(provider) = CloudProvider::from_key(prov_str) {
                    let share_url = url_dec(enc_url);
                    return self
                        .resolve_share_url_to_stream(provider, &share_url, &site, prefer_raw)
                        .await;
                }
            }
        }

        let stripped_push = raw_id
            .strip_prefix("push://")
            .or_else(|| raw_id.strip_prefix("push:"))
            .unwrap_or(&raw_id);
        if let Some(provider) = detect_provider_from_share_url(stripped_push) {
            return self
                .resolve_share_url_to_stream(provider, stripped_push, &site, prefer_raw)
                .await;
        }

        // If an unexpanded spider netdisk line (夸父/优汐/嘟嘟/阿狸/123盘) is played before login,
        // immediately surface AuthRequired(provider) so the UI shows the proper login sheet.
        if site.api.starts_with("csp_") && !is_direct_playable_stream_url(&raw_id) {
            if let Some(provider) = detect_netdisk_provider_from_text(&raw_id, &resolved_flag) {
                let creds = self.get_credentials();
                if !is_provider_logged_in(&creds, provider) {
                    return Err(AuvError::AuthRequired {
                        provider,
                        message: format!(
                            "播放{}线路需要先登录{}账号",
                            provider.alias_name(),
                            provider.display_name()
                        ),
                    });
                }
            }
        }

        let active_sub = self.active_subscription();
        let vip_flags: Vec<String> = active_sub
            .as_ref()
            .map(|s| s.flags.clone())
            .unwrap_or_default();
        let hosts_header: Option<String> = active_sub
            .as_ref()
            .filter(|s| !s.hosts.is_empty())
            .map(|s| s.hosts.join("\n"));

        let mut target_url = raw_id.clone();
        let mut custom_headers: HashMap<String, String> = HashMap::new();
        let mut resolution_label: Option<String> = None;
        let mut explicit_format: Option<String> = None;
        let mut parse_flag = false;
        let mut jx_flag = false;
        let mut spider_play_url: Option<String> = None;
        let mut click_js: Option<String> = None;
        let mut spider_is_video_format = false;
        let mut spider_returned_url = false;
        let mut raw_spider_subs: Vec<ParsedSpiderSubtitle> = Vec::new();

        // Per TVBox / FongMi protocol, both `csp_*` DEX spiders AND `type=4` T4 remote HTTP
        // spiders receive `(flag, id)` so they can sign URLs, attach anti-hotlink headers, or
        // resolve opaque episode IDs.
        let should_call_spider_player = site.api.starts_with("csp_")
            || (!target_url.starts_with("http://") && !target_url.starts_with("https://"));
        let mut spider_player_val: Option<Value> = None;
        if should_call_spider_player && site.api.starts_with("csp_") {
            spider_player_val = self
                .try_invoke_native_spider_async(
                    &site,
                    "player",
                    json!({
                        "flag": resolved_flag,
                        "id": raw_id,
                        "vipFlags": vip_flags,
                    }),
                )
                .await;
        } else if site.site_type == 4 && site.api.starts_with("http") {
            spider_player_val = self
                .try_invoke_t4_player_async(&site, &resolved_flag, &raw_id)
                .await;
        }
        if let Some(val) = spider_player_val {
            let (extracted_url, extracted_label) = extract_spider_play_url(&val);
            if let Some(u) = extracted_url {
                target_url = u;
                spider_returned_url = true;
            }
            if extracted_label.is_some() {
                resolution_label = extracted_label;
            }
            for (k, v) in parse_spider_headers(&val) {
                custom_headers.insert(k, v);
            }
            raw_spider_subs = parse_spider_subtitles(&val);
            parse_flag = parse_tvbox_bool_flag(val.get("parse"));
            jx_flag = parse_tvbox_bool_flag(val.get("jx"));
            spider_play_url = val
                .get("playUrl")
                .and_then(json_val_to_string)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            click_js = val
                .get("click")
                .and_then(json_val_to_string)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            explicit_format = val
                .get("format")
                .and_then(json_val_to_string)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            spider_is_video_format = val
                .get("_auvIsVideoFormat")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
        }

        // Split TVBox inline `url|User-Agent=...&Referer=...` headers if present
        let (clean_url, inline_hdrs) = split_inline_url_headers(&target_url);
        target_url = clean_url;
        for (k, v) in inline_hdrs {
            custom_headers.entry(k).or_insert(v);
        }

        let proxied_spider_subs = self.build_proxied_external_subtitles(
            &raw_spider_subs,
            &custom_headers,
            hosts_header.as_deref(),
        );

        // Handle post-playerContent netdisk schemes or share URLs
        if let Some(res) = self.resolve_netdisk_scheme(&target_url, prefer_raw).await {
            return res.map(|mut s| {
                if !proxied_spider_subs.is_empty() {
                    s.subtitles.extend(proxied_spider_subs);
                    s.subtitles = netdisk::dedupe_external_subtitles(s.subtitles);
                }
                s
            });
        }
        let post_push = target_url
            .strip_prefix("push://")
            .or_else(|| target_url.strip_prefix("push:"))
            .unwrap_or(&target_url);
        if let Some(provider) = detect_provider_from_share_url(post_push) {
            return self
                .resolve_share_url_to_stream(provider, post_push, &site, prefer_raw)
                .await
                .map(|mut s| {
                    if !proxied_spider_subs.is_empty() {
                        s.subtitles.extend(proxied_spider_subs);
                        s.subtitles = netdisk::dedupe_external_subtitles(s.subtitles);
                    }
                    s
                });
        }

        // Apply spider-level or site-level `playUrl` prefix when spider asks for parse/jx or returned a relative/non-direct target
        let effective_play_url = spider_play_url.or_else(|| {
            site.play_url
                .clone()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });
        let mut applied_play_url = false;
        if let Some(ref prefix) = effective_play_url {
            if (prefix.starts_with("http://") || prefix.starts_with("https://"))
                && !target_url.is_empty()
                && !target_url.starts_with(prefix)
                && (parse_flag || jx_flag || !is_direct_playable_stream_url(&target_url))
            {
                let combined = format!("{}{}", prefix, target_url);
                applied_play_url = true;
                // Check if `playUrl` is a JSON API parser returning `{"url": "..."}`
                if let Some((api_url, api_hdrs)) =
                    self.try_resolve_json_play_url(&combined, &custom_headers).await
                {
                    target_url = api_url;
                    for (k, v) in api_hdrs {
                        custom_headers.entry(k).or_insert(v);
                    }
                    parse_flag = false;
                    jx_flag = false;
                } else {
                    target_url = combined;
                }
            }
        }

        let target_is_http =
            target_url.starts_with("http://") || target_url.starts_with("https://");
        if !target_is_http {
            if !spider_returned_url {
                return Err(AuvError::Other(
                    "该线路未返回有效播放地址，请切换其他线路".into(),
                ));
            }
            return Err(AuvError::Other(
                "该线路返回了不支持的播放协议，请切换其他线路".into(),
            ));
        }

        let is_already_playable = spider_is_video_format
            || is_loopback_http_url(&target_url)
            || is_direct_playable_stream_url(&target_url);

        if (parse_flag || jx_flag) && !is_already_playable {
            if parse_flag || applied_play_url {
                if !allow_sniff {
                    return Err(AuvError::Other("该线路需进入播放页网页解析".into()));
                }
                if let Some(sniff_val) = self
                    .try_invoke_native_spider_async(
                        &site,
                        "sniff",
                        json!({
                            "url": target_url,
                            "headers": custom_headers,
                            "click": click_js.unwrap_or_default(),
                            "timeoutMs": 12000,
                        }),
                    )
                    .await
                {
                    let sniffed_url = sniff_val
                        .get("url")
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim())
                        .unwrap_or("");
                    if sniffed_url.starts_with("http://") || sniffed_url.starts_with("https://") {
                        target_url = sniffed_url.to_string();
                        for (k, v) in parse_spider_headers(&sniff_val) {
                            if !has_header_ci(&custom_headers, &k) {
                                custom_headers.insert(k, v);
                            }
                        }
                    } else {
                        return Err(AuvError::Other(
                            "该线路需要网页解析，未能嗅探到可播视频流，请切换其他线路".into(),
                        ));
                    }
                } else {
                    return Err(AuvError::Other(
                        "该线路需要网页解析，当前环境未能嗅探到可播视频流，请切换其他线路".into(),
                    ));
                }
            } else {
                return Err(AuvError::Other(
                    "该线路为官源解析地址，当前订阅未配置可用解析接口，请切换其他线路".into(),
                ));
            }
        }

        // Remove internal metadata headers before forwarding upstream
        custom_headers.retain(|k, _| !k.eq_ignore_ascii_case(AUV_PLAY_FLAG_HEADER));

        let format = infer_stream_format(&target_url, explicit_format.as_deref());
        let ua = get_header_ci(&custom_headers, "user-agent");
        let referer = get_header_ci(&custom_headers, "referer");
        let origin = get_header_ci(&custom_headers, "origin");
        let cookie = get_header_ci(&custom_headers, "cookie");
        let extra_passthrough = extract_extra_proxy_headers(&custom_headers);

        let proxied = self.build_media_proxy_url_full(
            &target_url,
            ua,
            referer,
            origin,
            cookie,
            hosts_header,
            if extra_passthrough.is_empty() {
                None
            } else {
                Some(&extra_passthrough)
            },
            false,
        );
        Ok(ResolvedStream {
            stream_url: proxied,
            raw_url: target_url.clone(),
            upstream_host: extract_stream_hostname(&target_url)
                .unwrap_or_else(|| site.name.clone()),
            format,
            resolution_label,
            headers: custom_headers,
            subtitles: proxied_spider_subs,
        })
    }

    async fn try_invoke_t4_player_async(
        &self,
        site: &TvBoxSite,
        flag: &str,
        raw_id: &str,
    ) -> Option<Value> {
        let mut parsed = url::Url::parse(site.api.trim()).ok()?;
        {
            let mut q = parsed.query_pairs_mut();
            q.append_pair("play", raw_id);
            if !flag.trim().is_empty() {
                q.append_pair("flag", flag.trim());
            }
            if let Some(ref ext) = site.ext {
                let ext_trim = ext.trim();
                if !ext_trim.is_empty() {
                    q.append_pair("extend", ext_trim);
                }
            }
        }
        let mut req = HttpRequest::get(parsed.to_string());
        req.timeout_ms = Some(8_000);
        let res = self.transport.send(req).await.ok()?;
        if res.status < 200 || res.status >= 400 {
            return None;
        }
        let text = res.text();
        let trimmed = text.trim();
        if !trimmed.starts_with('{') {
            return None;
        }
        serde_json::from_str::<Value>(trimmed).ok()
    }

    fn build_proxied_external_subtitles(
        &self,
        subs: &[ParsedSpiderSubtitle],
        stream_headers: &HashMap<String, String>,
        hosts_header: Option<&str>,
    ) -> Vec<ExternalSubtitle> {
        let mut out = Vec::new();
        for sub in subs {
            let mut merged = stream_headers.clone();
            for (k, v) in &sub.headers {
                merged.insert(k.clone(), v.clone());
            }
            let ua = get_header_ci(&merged, "user-agent");
            let referer = get_header_ci(&merged, "referer");
            let origin = get_header_ci(&merged, "origin");
            let cookie = get_header_ci(&merged, "cookie");
            let extra_passthrough = extract_extra_proxy_headers(&merged);
            let url = if is_loopback_http_url(&sub.url) {
                sub.url.clone()
            } else {
                self.build_media_proxy_url_full(
                    &sub.url,
                    ua,
                    referer,
                    origin,
                    cookie,
                    hosts_header.map(|s| s.to_string()),
                    if extra_passthrough.is_empty() {
                        None
                    } else {
                        Some(&extra_passthrough)
                    },
                    false,
                )
            };
            out.push(ExternalSubtitle {
                url,
                name: sub.name.clone(),
                lang: sub.lang.clone(),
                format: sub.format.clone(),
            });
        }
        netdisk::dedupe_external_subtitles(out)
    }

    async fn try_resolve_json_play_url(
        &self,
        play_url: &str,
        headers: &HashMap<String, String>,
    ) -> Option<(String, HashMap<String, String>)> {
        let mut req = HttpRequest::get(play_url);
        req.timeout_ms = Some(6_000);
        if let Some(ua) = get_header_ci(headers, "user-agent") {
            req.ua = Some(ua);
        }
        if let Some(rf) = get_header_ci(headers, "referer") {
            req.referer = Some(rf);
        }
        if let Some(ck) = get_header_ci(headers, "cookie") {
            req.cookie = Some(ck);
        }
        let res = self.transport.send(req).await.ok()?;
        if res.status < 200 || res.status >= 400 {
            return None;
        }
        let text = res.text();
        let trimmed = text.trim();
        if !trimmed.starts_with('{') {
            return None;
        }
        let val: Value = serde_json::from_str(trimmed).ok()?;
        let (url_opt, _) = extract_spider_play_url(&val);
        let url = url_opt?;
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return None;
        }
        let hdrs = parse_spider_headers(&val);
        Some((url, hdrs))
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

    // =========================================================================
    // 1. Site Health Ledger, Stage-1 Site Patrol & Stage-2 256KB Stream Probing
    // =========================================================================

    pub fn get_site_health_ledger(&self) -> SiteHealthLedger {
        self.health_ledger
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn import_site_health_ledger(&self, mut ledger: SiteHealthLedger) {
        for (k, v) in ledger.records.iter_mut() {
            if v.site_key.is_empty() {
                v.site_key = k.clone();
            }
        }
        save_health_ledger(self.store.as_ref(), &ledger);
        if let Ok(mut g) = self.health_ledger.lock() {
            *g = ledger;
        }
    }

    pub fn reset_site_health(&self, site_key: Option<&str>) {
        let now = now_unix_ms();
        if let Ok(mut g) = self.health_ledger.lock() {
            g.reset(site_key, now);
            save_health_ledger(self.store.as_ref(), &g);
        }
    }

    pub fn get_sites_with_health(&self, include_dead: bool) -> Vec<SiteWithHealth> {
        let Some(sub) = self.active_subscription() else {
            return Vec::new();
        };
        let now = now_unix_ms();
        if let Ok(g) = self.health_ledger.lock() {
            g.rank_sites(&sub.sites, include_dead, now)
        } else {
            SiteHealthLedger::default().rank_sites(&sub.sites, include_dead, now)
        }
    }

    pub fn get_healthy_sites(&self, include_dead: bool) -> Vec<TvBoxSite> {
        self.get_sites_with_health(include_dead)
            .into_iter()
            .map(|s| s.site)
            .collect()
    }

    /// Stage-1 lightweight site health patrol (default concurrency 6, timeout 3500ms per site).
    /// Consecutive failures >= 2 trigger a 24-hour circuit breaker (`cooldown_until_ms = now + 86_400_000`).
    pub async fn probe_sites_health(
        &self,
        force_refresh: bool,
        concurrency: u32,
    ) -> AuvResult<Vec<SiteProbeOutcome>> {
        let Some(sub) = self.active_subscription() else {
            return Ok(Vec::new());
        };
        let fallback_jar = sub.spider.clone();
        let hosts = sub.hosts.clone();
        let eligible_sites: Vec<TvBoxSite> = sub
            .sites
            .into_iter()
            .filter(|s| {
                !matches!(
                    s.capability,
                    Some(SiteCapability::Config) | Some(SiteCapability::Notice)
                ) && !s.api.to_ascii_lowercase().contains("bili")
            })
            .collect();

        if eligible_sites.is_empty() {
            return Ok(Vec::new());
        }

        let conc = if concurrency == 0 {
            DEFAULT_SITE_PROBE_CONCURRENCY
        } else {
            concurrency.clamp(1, 12) as usize
        };
        let sem = Arc::new(Semaphore::new(conc));
        let now_snapshot = now_unix_ms();
        let existing_snapshot = self.get_site_health_ledger();

        let tasks = eligible_sites.into_iter().map(|site| {
            let sem_c = sem.clone();
            let transport_c = self.transport.clone();
            let spider_c = self.spider_host.clone();
            let jar_c = fallback_jar.clone();
            let hosts_c = hosts.clone();
            let cached_rec = existing_snapshot.get(&site.key).cloned();

            async move {
                if !force_refresh {
                    if let Some(rec) = cached_rec {
                        if rec.is_in_cooldown(now_snapshot) {
                            return (site, None, Some(rec));
                        }
                    }
                }
                let _permit = sem_c.acquire().await.ok();
                let probe_res =
                    probe_single_site(transport_c, spider_c, &site, jar_c, hosts_c).await;
                (site, Some(probe_res), None)
            }
        });

        let raw_results = join_all(tasks).await;
        let finish_now = now_unix_ms();
        let mut outcomes = Vec::with_capacity(raw_results.len());

        if let Ok(mut ledger) = self.health_ledger.lock() {
            for (site, probe_opt, cached_cooldown) in raw_results {
                if let Some(rec) = cached_cooldown {
                    outcomes.push(SiteProbeOutcome {
                        site_key: site.key,
                        site_name: site.name,
                        alive: false,
                        latency_ms: rec.avg_latency_ms,
                        score: rec.score,
                        consecutive_failures: rec.consecutive_failures,
                        cooldown_until_ms: rec.cooldown_until_ms,
                        error: rec
                            .last_error
                            .or_else(|| Some("处于 24 小时死源熔断冷却期".to_string())),
                    });
                    continue;
                }

                match probe_opt {
                    Some(Ok(latency_ms)) => {
                        let rec = ledger.record_site_success(&site.key, latency_ms, finish_now);
                        outcomes.push(SiteProbeOutcome {
                            site_key: site.key,
                            site_name: site.name,
                            alive: true,
                            latency_ms,
                            score: rec.score,
                            consecutive_failures: 0,
                            cooldown_until_ms: 0,
                            error: None,
                        });
                    }
                    Some(Err(err_msg)) => {
                        let rec =
                            ledger.record_site_failure(&site.key, err_msg.clone(), finish_now);
                        outcomes.push(SiteProbeOutcome {
                            site_key: site.key,
                            site_name: site.name,
                            alive: false,
                            latency_ms: 0,
                            score: rec.score,
                            consecutive_failures: rec.consecutive_failures,
                            cooldown_until_ms: rec.cooldown_until_ms,
                            error: Some(err_msg),
                        });
                    }
                    None => {}
                }
            }
            save_health_ledger(self.store.as_ref(), &ledger);
        }

        outcomes.sort_by(|a, b| {
            b.alive
                .cmp(&a.alive)
                .then_with(|| b.score.cmp(&a.score))
                .then_with(|| a.latency_ms.cmp(&b.latency_ms))
        });
        Ok(outcomes)
    }

    async fn probe_single_candidate_internal(
        &self,
        candidate_id: &str,
        site_key: &str,
        episode_url: &str,
        extra_headers: &HashMap<String, String>,
        hosts: &[String],
    ) -> StreamProbeResult {
        let raw = episode_url.trim();
        if raw.is_empty() || raw.starts_with("magnet:") || raw.ends_with(".torrent") {
            return StreamProbeResult::unavailable(
                candidate_id,
                site_key,
                raw,
                "非 HTTP 直连流或磁力链接",
            );
        }

        let site = self.find_site(site_key);
        let mut target_url = raw.to_string();
        let mut merged_headers = extra_headers.clone();
        let explicit_flag = get_header_ci(&merged_headers, AUV_PLAY_FLAG_HEADER);
        merged_headers.retain(|k, _| !k.eq_ignore_ascii_case(AUV_PLAY_FLAG_HEADER));
        if let Some(ref f) = explicit_flag {
            self.record_spider_episode_flag(site_key, raw, f);
        }

        // Never probe cloud netdisk lines in the background: probing would trigger `TVBox缓存`
        // temp-file transfers (racing real playback & cleanup) and measure unaccelerated
        // single-socket speed instead of our 256x local proxy throughput.
        let is_netdisk_cand = crate::netdisk::cleanup::looks_like_netdisk_episode_url(raw)
            || crate::netdisk::detect_provider_from_share_url(raw).is_some()
            || crate::netdisk::detect_provider_from_line_or_url(
                explicit_flag.as_deref().unwrap_or(""),
                raw,
            )
            .is_some();
        if is_netdisk_cand {
            return StreamProbeResult::unavailable(
                candidate_id,
                site_key,
                raw,
                "网盘线路按需直连加速",
            );
        }

        let needs_resolve = raw.starts_with(crate::maccms::SPIDER_FLAG_PREFIX)
            || (!target_url.starts_with("http://") && !target_url.starts_with("https://"))
            || site.api.starts_with("csp_");

        if needs_resolve {
            match tokio::time::timeout(
                Duration::from_millis(4_500),
                self.resolve_playable_stream_internal(
                    raw,
                    site_key,
                    true,
                    explicit_flag.as_deref(),
                    false,
                ),
            )
            .await
            {
                Ok(Ok(resolved)) => {
                    target_url = resolved.raw_url;
                    for (k, v) in resolved.headers {
                        if !has_header_ci(&merged_headers, &k) {
                            merged_headers.insert(k, v);
                        }
                    }
                }
                Ok(Err(e)) => {
                    return StreamProbeResult::unavailable(
                        candidate_id,
                        site_key,
                        raw,
                        e.to_string(),
                    );
                }
                Err(_) => {
                    return StreamProbeResult::unavailable(
                        candidate_id,
                        site_key,
                        raw,
                        "解析播放地址超时",
                    );
                }
            }
        }

        probe_stream_url_raw(
            self.transport.as_ref(),
            candidate_id,
            site_key,
            &target_url,
            &merged_headers,
            hosts,
        )
        .await
    }

    /// Stage-2 single stream 256KB micro speed probe (2500ms limit), writing back site health score.
    pub async fn probe_stream_url(
        &self,
        raw_url: &str,
        site_key: &str,
        headers: Option<HashMap<String, String>>,
    ) -> AuvResult<StreamProbeResult> {
        let hosts = self
            .active_subscription()
            .map(|s| s.hosts)
            .unwrap_or_default();
        let hdrs = headers.unwrap_or_default();
        let result = self
            .probe_single_candidate_internal("", site_key, raw_url, &hdrs, &hosts)
            .await;

        if !site_key.trim().is_empty() {
            let now = now_unix_ms();
            if let Ok(mut ledger) = self.health_ledger.lock() {
                ledger.record_stream_probe(
                    site_key,
                    result.alive,
                    result.ttfb_ms,
                    result.speed_kbps,
                    now,
                );
                save_health_ledger(self.store.as_ref(), &ledger);
            }
        }
        Ok(result)
    }

    /// Stage-2 concurrent play candidate probing (256KB first HLS segment / direct stream),
    /// returning candidates ordered with fastest live stream first.
    pub async fn probe_play_candidates(
        &self,
        candidates: Vec<PlayCandidateInput>,
        concurrency: u32,
    ) -> AuvResult<Vec<StreamProbeResult>> {
        if candidates.is_empty() {
            return Ok(Vec::new());
        }
        let hosts = self
            .active_subscription()
            .map(|s| s.hosts)
            .unwrap_or_default();
        let conc = if concurrency == 0 {
            DEFAULT_STREAM_PROBE_CONCURRENCY
        } else {
            concurrency.clamp(1, 8) as usize
        };
        let sem = Arc::new(Semaphore::new(conc));

        let tasks = candidates.into_iter().enumerate().map(|(idx, cand)| {
            let sem_c = sem.clone();
            let hosts_c = hosts.clone();
            async move {
                let _permit = sem_c.acquire().await.ok();
                let res = self
                    .probe_single_candidate_internal(
                        &cand.candidate_id,
                        &cand.site_key,
                        &cand.episode_url,
                        &cand.headers,
                        &hosts_c,
                    )
                    .await;
                (idx, res)
            }
        });

        let mut indexed_results = join_all(tasks).await;
        let now = now_unix_ms();
        if let Ok(mut ledger) = self.health_ledger.lock() {
            for (_, res) in &indexed_results {
                if !res.site_key.trim().is_empty() {
                    ledger.record_stream_probe(
                        &res.site_key,
                        res.alive,
                        res.ttfb_ms,
                        res.speed_kbps,
                        now,
                    );
                }
            }
            save_health_ledger(self.store.as_ref(), &ledger);
        }

        indexed_results.sort_by(|(idx_a, a), (idx_b, b)| {
            b.alive
                .cmp(&a.alive)
                .then_with(|| b.speed_kbps.cmp(&a.speed_kbps))
                .then_with(|| {
                    let ta = if a.ttfb_ms == 0 { u32::MAX } else { a.ttfb_ms };
                    let tb = if b.ttfb_ms == 0 { u32::MAX } else { b.ttfb_ms };
                    ta.cmp(&tb)
                })
                .then_with(|| idx_a.cmp(idx_b))
        });

        Ok(indexed_results.into_iter().map(|(_, r)| r).collect())
    }

    // =========================================================================
    // 2. Cross-Site Series Follow & Anti-Fake-Trailer Real Episode Checker
    // =========================================================================

    pub async fn check_followed_updates(
        &self,
        follows: Vec<FollowSeriesRecord>,
        max_sites_per_item: u32,
    ) -> AuvResult<Vec<FollowUpdateResult>> {
        if follows.is_empty() {
            return Ok(Vec::new());
        }
        let max_sites = if max_sites_per_item == 0 {
            5
        } else {
            max_sites_per_item.clamp(1, 8) as usize
        };

        let ranked_healthy = self.get_sites_with_health(false);
        let ledger_snapshot = self.get_site_health_ledger();
        let now = now_unix_ms();

        let item_sem = Arc::new(Semaphore::new(4));
        let tasks = follows.into_iter().map(|record| {
            let item_sem_c = item_sem.clone();
            let ranked_c = ranked_healthy.clone();
            let ledger_c = ledger_snapshot.clone();

            async move {
                let _permit = item_sem_c.acquire().await.ok();
                let norm_target = if record.norm_key.trim().is_empty() {
                    normalize_media_title(&record.title)
                } else {
                    let n = normalize_media_title(&record.norm_key);
                    if n.is_empty() {
                        normalize_media_title(&record.title)
                    } else {
                        n
                    }
                };

                if norm_target.is_empty() || record.title.trim().is_empty() {
                    return FollowUpdateResult {
                        norm_key: norm_target,
                        title: record.title,
                        known_max_episode: record.known_max_episode,
                        latest_episode_count: record.known_max_episode,
                        latest_episode_name: String::new(),
                        has_update: false,
                        best_site_key: None,
                        best_site_name: None,
                        best_vod_id: None,
                        checked_sites: 0,
                        checked_at_ms: now,
                    };
                }

                // 1) Preferred sites first (skipping 24h circuit-broken dead sites), then highest-scored healthy VOD sites
                let mut candidate_sites: Vec<(TvBoxSite, u8)> = Vec::new();
                let mut seen_keys = HashSet::new();

                for pref_key in &record.preferred_site_keys {
                    let pk = pref_key.trim();
                    if pk.is_empty() || ledger_c.is_in_cooldown(pk, now) {
                        continue;
                    }
                    if let Some(found) = ranked_c.iter().find(|s| s.site.key == pk) {
                        if seen_keys.insert(found.site.key.clone()) {
                            candidate_sites.push((found.site.clone(), found.score));
                        }
                    } else {
                        let s = self.find_site(pk);
                        if !s.api.is_empty() && seen_keys.insert(s.key.clone()) {
                            candidate_sites.push((s, 60));
                        }
                    }
                    if candidate_sites.len() >= max_sites {
                        break;
                    }
                }

                // Prefer direct episodic VOD sites over folder-only aggregate pan sites
                for pass in 0..2 {
                    if candidate_sites.len() >= max_sites {
                        break;
                    }
                    for sw in &ranked_c {
                        if candidate_sites.len() >= max_sites {
                            break;
                        }
                        if !sw.site.searchable || sw.site.key == "__douban__" {
                            continue;
                        }
                        let is_pan = is_aggregate_pan_site(&sw.site)
                            || matches!(sw.site.capability, Some(SiteCapability::Netdisk));
                        if (pass == 0 && is_pan) || (pass == 1 && !is_pan) {
                            continue;
                        }
                        if seen_keys.insert(sw.site.key.clone()) {
                            candidate_sites.push((sw.site.clone(), sw.score));
                        }
                    }
                }

                let checked_sites = candidate_sites.len() as u32;
                let site_futs =
                    candidate_sites
                        .into_iter()
                        .enumerate()
                        .map(|(order_idx, (site, score))| {
                            let title_q = record.title.clone();
                            let target_k = norm_target.clone();
                            async move {
                                let hits = tokio::time::timeout(
                                    Duration::from_millis(5_000),
                                    self.search_single_site(&site, &title_q),
                                )
                                .await
                                .unwrap_or_default();

                                let matching_hits: Vec<VodItem> = hits
                                    .into_iter()
                                    .filter(|h| normalize_media_title(&h.vod_name) == target_k)
                                    .take(2)
                                    .collect();

                                let mut site_best: Option<(u32, String, String)> = None;
                                for hit in matching_hits {
                                    if let Ok(Ok(detail)) = tokio::time::timeout(
                                        Duration::from_millis(5_000),
                                        self.vod_detail(&site.key, &hit.vod_id),
                                    )
                                    .await
                                    {
                                        if normalize_media_title(&detail.vod_name) != target_k
                                            && !detail.vod_name.trim().is_empty()
                                        {
                                            continue;
                                        }
                                        let (real_cnt, latest_ep_name) =
                                            count_real_episodes_from_lines(&detail.play_lines);
                                        if real_cnt > 0
                                            && site_best
                                                .as_ref()
                                                .map(|b| real_cnt > b.0)
                                                .unwrap_or(true)
                                        {
                                            site_best =
                                                Some((real_cnt, latest_ep_name, detail.vod_id));
                                        }
                                    }
                                }

                                site_best.map(|(cnt, ep_name, vod_id)| {
                                    (cnt, ep_name, site.key, site.name, vod_id, score, order_idx)
                                })
                            }
                        });

                let site_outcomes: Vec<_> = join_all(site_futs)
                    .await
                    .into_iter()
                    .flatten()
                    .collect();

                let winner = site_outcomes.into_iter().max_by(|a, b| {
                    a.0.cmp(&b.0)
                        .then_with(|| a.5.cmp(&b.5))
                        .then_with(|| b.6.cmp(&a.6))
                });

                match winner {
                    Some((
                        best_count,
                        best_ep_name,
                        best_site_key,
                        best_site_name,
                        best_vod_id,
                        _,
                        _,
                    )) => {
                        let has_update = best_count > record.known_max_episode;
                        FollowUpdateResult {
                            norm_key: norm_target,
                            title: record.title,
                            known_max_episode: record.known_max_episode,
                            latest_episode_count: best_count.max(record.known_max_episode),
                            latest_episode_name: best_ep_name,
                            has_update,
                            best_site_key: Some(best_site_key),
                            best_site_name: Some(best_site_name),
                            best_vod_id: Some(best_vod_id),
                            checked_sites,
                            checked_at_ms: now_unix_ms(),
                        }
                    }
                    None => FollowUpdateResult {
                        norm_key: norm_target,
                        title: record.title,
                        known_max_episode: record.known_max_episode,
                        latest_episode_count: record.known_max_episode,
                        latest_episode_name: String::new(),
                        has_update: false,
                        best_site_key: None,
                        best_site_name: None,
                        best_vod_id: None,
                        checked_sites,
                        checked_at_ms: now_unix_ms(),
                    },
                }
            }
        });

        Ok(join_all(tasks).await)
    }

    // =========================================================================
    // 3. Personal Netdisk Multi-Device Sync Protocol v2 (Zero Third-Party Relay)
    // =========================================================================

    fn enrich_state_with_local_health(&self, state: &SyncStateV2) -> SyncStateV2 {
        let mut enriched = state.clone();
        if enriched.site_health.is_empty() {
            enriched.site_health = self.get_site_health_ledger().to_synced_map();
        }
        enriched
    }

    fn absorb_state_health(&self, state: &SyncStateV2) {
        if !state.site_health.is_empty() {
            let now = now_unix_ms();
            if let Ok(mut ledger) = self.health_ledger.lock() {
                ledger.absorb_synced_map(&state.site_health, now);
                save_health_ledger(self.store.as_ref(), &ledger);
            }
        }
    }

    pub async fn sync_create_netdisk_pairing_code(
        &self,
        provider: Option<CloudProvider>,
        self_device: &SyncedDeviceInfo,
        local_state: &SyncStateV2,
    ) -> AuvResult<NetdiskPairingCreateResult> {
        let enriched = self.enrich_state_with_local_health(local_state);
        let res =
            create_device_pairing_code(&self.netdisk, provider, self_device, &enriched).await?;
        self.absorb_state_health(&res.state);
        Ok(res)
    }

    pub async fn sync_poll_netdisk_pairing_status(
        &self,
        provider: Option<CloudProvider>,
        expected_code: &str,
        group_id: &str,
    ) -> AuvResult<NetdiskPairingPollResult> {
        let res =
            poll_device_pairing_status(&self.netdisk, provider, expected_code, group_id).await?;
        if let Some(ref st) = res.state {
            self.absorb_state_health(st);
        }
        Ok(res)
    }

    pub async fn sync_claim_netdisk_pairing_code(
        &self,
        provider: Option<CloudProvider>,
        raw_code: &str,
        self_device: &SyncedDeviceInfo,
        local_state: &SyncStateV2,
        overwrite_source_conflict: bool,
    ) -> AuvResult<NetdiskPairingClaimResult> {
        let enriched = self.enrich_state_with_local_health(local_state);
        let res = claim_device_pairing_code(
            &self.netdisk,
            provider,
            raw_code,
            self_device,
            &enriched,
            overwrite_source_conflict,
        )
        .await?;
        if let Some(ref merged) = res.merged_state {
            self.absorb_state_health(merged);
        }
        Ok(res)
    }

    pub async fn sync_netdisk_now(
        &self,
        provider: CloudProvider,
        self_device: &SyncedDeviceInfo,
        local_state: &SyncStateV2,
        force_push: bool,
    ) -> AuvResult<NetdiskSyncResult> {
        let enriched = self.enrich_state_with_local_health(local_state);
        let res =
            sync_netdisk_now(&self.netdisk, provider, self_device, &enriched, force_push).await?;
        if !res.removed {
            self.absorb_state_health(&res.merged_state);
        }
        Ok(res)
    }

    pub async fn sync_remove_netdisk_device(
        &self,
        provider: CloudProvider,
        group_id: &str,
        target_device_id: &str,
    ) -> AuvResult<NetdiskRemoveDeviceResult> {
        remove_netdisk_device(&self.netdisk, provider, group_id, target_device_id).await
    }

    // =========================================================================
    // 4. Multi-Device E2EE AI Provider Key Vault & Connectivity Verification
    // =========================================================================

    pub async fn ai_get_vault_status(
        &self,
        self_device: &SyncedDeviceInfo,
        sync_provider: Option<CloudProvider>,
        group_id: &str,
    ) -> AuvResult<AiVaultStatusSummary> {
        get_ai_vault_status(&self.netdisk, self_device, sync_provider, group_id).await
    }

    pub async fn ai_save_provider_config(
        &self,
        config: &AiProviderConfig,
        self_device: &SyncedDeviceInfo,
        sync_provider: Option<CloudProvider>,
        group_id: &str,
    ) -> AuvResult<AiVaultStatusSummary> {
        save_and_sync_ai_provider_config(&self.netdisk, config, self_device, sync_provider, group_id)
            .await
    }

    pub async fn ai_clear_provider_config(
        &self,
        self_device: &SyncedDeviceInfo,
        sync_provider: Option<CloudProvider>,
        group_id: &str,
    ) -> AuvResult<AiVaultStatusSummary> {
        clear_and_sync_ai_provider_config(&self.netdisk, self_device, sync_provider, group_id).await
    }

    pub async fn ai_sync_vault_now(
        &self,
        provider: CloudProvider,
        self_device: &SyncedDeviceInfo,
        group_id: &str,
    ) -> AuvResult<AiVaultStatusSummary> {
        sync_ai_vault_now(&self.netdisk, provider, self_device, group_id).await
    }

    pub async fn ai_test_provider_connection(
        &self,
        config: &AiProviderConfig,
    ) -> AuvResult<AiConnectionTestResult> {
        test_ai_provider_connection(self.ai_transport.as_ref(), config).await
    }

    pub fn ai_has_local_config(&self, self_device: &SyncedDeviceInfo) -> bool {
        has_local_ai_provider_config(self.store.as_ref(), self_device)
    }

    pub async fn ai_smart_search(
        &self,
        self_device: &SyncedDeviceInfo,
        user_prompt: &str,
        exclude_titles: &[String],
    ) -> AuvResult<AiSmartSearchResult> {
        ai_smart_search_with_options(
            self.ai_transport.as_ref(),
            Some(self.transport.as_ref()),
            self.store.as_ref(),
            self_device,
            user_prompt,
            exclude_titles,
        )
        .await
    }
}

fn json_val_to_string(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Null => None,
        other => Some(other.to_string()),
    }
}

fn unwrap_push_and_flag(raw: &str) -> String {
    let inner = decode_spider_flag_url(raw)
        .map(|(_, id)| id)
        .unwrap_or_else(|| raw.trim().to_string());
    inner
        .trim()
        .strip_prefix("push://")
        .or_else(|| inner.trim().strip_prefix("push:"))
        .unwrap_or(inner.trim())
        .to_string()
}

fn is_provider_logged_in(creds: &CloudCredentials, provider: CloudProvider) -> bool {
    match provider {
        CloudProvider::Quark => !creds.quark_cookie.trim().is_empty(),
        CloudProvider::Uc => !creds.uc_cookie.trim().is_empty(),
        CloudProvider::Baidu => !creds.baidu_cookie.trim().is_empty(),
        CloudProvider::Ali => !creds.ali_refresh_token.trim().is_empty(),
        CloudProvider::Pan123 => !creds.pan123_token.trim().is_empty(),
        CloudProvider::Bili => !creds.bili_cookie.trim().is_empty(),
    }
}

fn is_loopback_http_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1:")
        || lower.starts_with("http://127.0.0.1/")
        || lower.starts_with("http://localhost:")
        || lower.starts_with("http://localhost/")
}

fn parse_tvbox_bool_flag(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0) != 0,
        Some(Value::String(s)) => {
            let t = s.trim().to_ascii_lowercase();
            t == "1" || t == "true"
        }
        _ => false,
    }
}

fn looks_like_play_url(s: &str) -> bool {
    let lower = s.trim().to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("rtmp://")
        || lower.starts_with("rtsp://")
        || lower.starts_with("magnet:")
        || lower.starts_with("nd:")
        || lower.starts_with("push://")
        || lower.starts_with("push:")
}

fn extract_spider_play_url(val: &Value) -> (Option<String>, Option<String>) {
    match val.get("url") {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                (None, None)
            } else {
                (Some(trimmed.to_string()), None)
            }
        }
        Some(Value::Array(arr)) => {
            let mut prev_label: Option<String> = None;
            for item in arr {
                let Some(s) = json_val_to_string(item) else {
                    continue;
                };
                let t = s.trim();
                if t.is_empty() {
                    continue;
                }
                if looks_like_play_url(t) {
                    return (Some(t.to_string()), prev_label);
                }
                prev_label = Some(t.to_string());
            }
            (None, None)
        }
        _ => (None, None),
    }
}

fn parse_header_map_value(raw: &Value, out: &mut HashMap<String, String>) {
    match raw {
        Value::Object(map) => {
            for (k, v) in map {
                let key = k.trim();
                if key.is_empty() {
                    continue;
                }
                if let Some(vs) = json_val_to_string(v) {
                    let val_trim = vs.trim();
                    if !val_trim.is_empty() {
                        out.insert(key.to_string(), val_trim.to_string());
                    }
                }
            }
        }
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return;
            }
            if trimmed.starts_with('{') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    parse_header_map_value(&parsed, out);
                    return;
                }
            }
            for segment in trimmed.split(['\n', '\r']).flat_map(|l| l.split("&&")) {
                if let Some((k, v)) = segment.split_once(':') {
                    let key = k.trim();
                    let val = v.trim();
                    if !key.is_empty() && !val.is_empty() {
                        out.insert(key.to_string(), val.to_string());
                    }
                }
            }
        }
        _ => {}
    }
}

fn parse_spider_headers(val: &Value) -> HashMap<String, String> {
    let mut headers = HashMap::new();
    let Some(obj) = val.as_object() else {
        return headers;
    };
    for (k, v) in obj {
        let kl = k.trim().to_ascii_lowercase();
        if kl == "header" || kl == "headers" {
            parse_header_map_value(v, &mut headers);
        }
    }
    for (k, v) in obj {
        let canonical = match k.trim().to_ascii_lowercase().as_str() {
            "ua" | "user-agent" | "useragent" => Some("User-Agent"),
            "referer" | "referrer" => Some("Referer"),
            "origin" => Some("Origin"),
            "cookie" => Some("Cookie"),
            "authorization" => Some("Authorization"),
            _ => None,
        };
        if let Some(canon) = canonical {
            if !has_header_ci(&headers, canon) {
                if let Some(vs) = json_val_to_string(v) {
                    let t = vs.trim();
                    if !t.is_empty() {
                        headers.insert(canon.to_string(), t.to_string());
                    }
                }
            }
        }
    }
    headers
}

fn extract_extra_proxy_headers(headers: &HashMap<String, String>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (k, v) in headers {
        let kt = k.trim();
        let vt = v.trim();
        if kt.is_empty() || vt.is_empty() {
            continue;
        }
        if kt.eq_ignore_ascii_case("user-agent")
            || kt.eq_ignore_ascii_case("referer")
            || kt.eq_ignore_ascii_case("origin")
            || kt.eq_ignore_ascii_case("cookie")
            || kt.eq_ignore_ascii_case("host")
            || kt.eq_ignore_ascii_case("content-length")
            || kt.eq_ignore_ascii_case(AUV_PLAY_FLAG_HEADER)
        {
            continue;
        }
        out.insert(kt.to_string(), vt.to_string());
    }
    out
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedSpiderSubtitle {
    pub url: String,
    pub name: String,
    pub lang: Option<String>,
    pub format: Option<String>,
    pub headers: HashMap<String, String>,
}

pub(crate) fn parse_spider_subtitles(val: &Value) -> Vec<ParsedSpiderSubtitle> {
    let mut out = Vec::new();
    let mut push_entry = |raw_url: &str,
                          raw_name: Option<&str>,
                          raw_lang: Option<&str>,
                          raw_format: Option<&str>,
                          extra_headers: HashMap<String, String>| {
        let (clean_url, inline_hdrs) = split_inline_url_headers(raw_url);
        let u = clean_url.trim();
        if !(u.starts_with("http://") || u.starts_with("https://")) {
            return;
        }
        let mut headers = extra_headers;
        for (k, v) in inline_hdrs {
            headers.entry(k).or_insert(v);
        }
        let format = netdisk::infer_subtitle_format(raw_name.unwrap_or(u), raw_format)
            .or_else(|| netdisk::infer_subtitle_format(u, None));
        let lang = raw_lang
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| netdisk::infer_subtitle_lang(raw_name.unwrap_or(u)));
        let name = netdisk::format_subtitle_display_name(
            raw_name.unwrap_or(""),
            lang.as_deref(),
            format.as_deref(),
        );
        out.push(ParsedSpiderSubtitle {
            url: u.to_string(),
            name,
            lang,
            format,
            headers,
        });
    };

    let parse_subs_array = |arr: &[Value],
                            push_fn: &mut dyn FnMut(
        &str,
        Option<&str>,
        Option<&str>,
        Option<&str>,
        HashMap<String, String>,
    )| {
        for item in arr {
            match item {
                Value::String(s) => {
                    push_fn(s, None, None, None, HashMap::new());
                }
                Value::Object(map) => {
                    let url = map
                        .get("url")
                        .and_then(json_val_to_string)
                        .unwrap_or_default();
                    let name = map
                        .get("name")
                        .or_else(|| map.get("title"))
                        .or_else(|| map.get("label"))
                        .and_then(json_val_to_string);
                    let lang = map
                        .get("lang")
                        .or_else(|| map.get("language"))
                        .and_then(json_val_to_string);
                    let format = map
                        .get("format")
                        .or_else(|| map.get("mime"))
                        .or_else(|| map.get("type"))
                        .and_then(json_val_to_string);
                    let mut hdrs = HashMap::new();
                    if let Some(h) = map.get("header").or_else(|| map.get("headers")) {
                        parse_header_map_value(h, &mut hdrs);
                    }
                    push_fn(
                        &url,
                        name.as_deref(),
                        lang.as_deref(),
                        format.as_deref(),
                        hdrs,
                    );
                }
                _ => {}
            }
        }
    };

    if let Some(subs_val) = val.get("subs") {
        match subs_val {
            Value::Array(arr) => parse_subs_array(arr, &mut push_entry),
            Value::String(raw) => {
                let t = raw.trim();
                if t.starts_with('[') {
                    if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(t) {
                        parse_subs_array(&arr, &mut push_entry);
                    }
                } else if t.starts_with("http://") || t.starts_with("https://") {
                    push_entry(t, None, None, None, HashMap::new());
                }
            }
            _ => {}
        }
    }

    if let Some(subt) = val.get("subt").and_then(json_val_to_string) {
        for part in subt.split('#') {
            let trimmed = part.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((label, url)) = trimmed.split_once('$') {
                push_entry(url, Some(label), None, None, HashMap::new());
            } else {
                push_entry(trimmed, None, None, None, HashMap::new());
            }
        }
    }

    out
}

fn split_inline_url_headers(raw_url: &str) -> (String, HashMap<String, String>) {
    let trimmed = raw_url.trim();
    let mut out = HashMap::new();
    let Some((base, suffix)) = trimmed.split_once('|') else {
        return (trimmed.to_string(), out);
    };
    if !suffix.contains('=') {
        return (trimmed.to_string(), out);
    }
    for (k, v) in url::form_urlencoded::parse(suffix.as_bytes()) {
        let key = k.trim();
        let val = v.trim();
        if !key.is_empty() && !val.is_empty() {
            out.insert(key.to_string(), val.to_string());
        }
    }
    (base.trim().to_string(), out)
}

fn get_header_ci(headers: &HashMap<String, String>, name: &str) -> Option<String> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.clone())
}

fn has_header_ci(headers: &HashMap<String, String>, name: &str) -> bool {
    headers.keys().any(|k| k.eq_ignore_ascii_case(name))
}

fn infer_stream_format(url: &str, explicit_format: Option<&str>) -> String {
    if let Some(fmt) = explicit_format {
        let fl = fmt.to_ascii_lowercase();
        if fl.contains("mpegurl") || fl.contains("m3u8") || fl.contains("hls") {
            return "hls".to_string();
        }
        if fl.contains("mp4") {
            return "mp4".to_string();
        }
        if fl.contains("mkv") || fl.contains("matroska") {
            return "mkv".to_string();
        }
        if fl.contains("flv") {
            return "flv".to_string();
        }
        if fl.contains("dash") || fl.contains("mpd") {
            return "mpd".to_string();
        }
    }
    let lower = url.to_ascii_lowercase();
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    if path.ends_with(".mkv") || lower.contains(".mkv") {
        "mkv"
    } else if path.ends_with(".mp4") || lower.contains(".mp4") {
        "mp4"
    } else if path.ends_with(".flv") || lower.contains(".flv") {
        "flv"
    } else if path.ends_with(".mpd") || lower.contains(".mpd") {
        "mpd"
    } else {
        "hls"
    }
    .to_string()
}

fn parse_spider_vod_items(val: &Value, site: &TvBoxSite) -> Vec<VodItem> {
    val.get("list")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|it| {
                    let vod_id = it.get("vod_id").and_then(json_val_to_string)?;
                    let vod_name = it.get("vod_name").and_then(json_val_to_string)?.trim().to_string();
                    if vod_id.is_empty() || vod_name.is_empty() {
                        return None;
                    }
                    Some(VodItem {
                        vod_id,
                        vod_name,
                        vod_pic: it
                            .get("vod_pic")
                            .and_then(json_val_to_string)
                            .unwrap_or_default(),
                        vod_remarks: it.get("vod_remarks").and_then(json_val_to_string),
                        vod_year: it.get("vod_year").and_then(json_val_to_string),
                        vod_score: it.get("vod_score").and_then(json_val_to_string),
                        vod_tag: it.get("vod_tag").and_then(json_val_to_string),
                        site_key: site.key.clone(),
                        site_name: site.name.clone(),
                        is_meta_search: false,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod vod_spider_playback_tests {
    use super::*;
    use crate::host::{MemorySecretStore, SpiderHost};
    use crate::http::{HttpRequest, HttpResponse, HttpTransport};
    use async_trait::async_trait;

    struct DummyTransport {
        handler: Box<dyn Fn(HttpRequest) -> HttpResponse + Send + Sync>,
    }

    #[async_trait]
    impl HttpTransport for DummyTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            Ok((self.handler)(req))
        }
        async fn send_partial(&self, req: HttpRequest, _max_bytes: usize) -> AuvResult<(HttpResponse, u32)> {
            Ok(((self.handler)(req), 1))
        }
    }

    struct RecordingSpiderHost {
        seen_calls: Arc<Mutex<Vec<(String, Value)>>>,
        responder: Box<dyn Fn(&str, &Value) -> String + Send + Sync>,
    }

    impl SpiderHost for RecordingSpiderHost {
        fn is_available(&self) -> bool {
            true
        }
        fn invoke_spider(
            &self,
            _jar_url: String,
            _api_class: String,
            _site_key: String,
            _ext: String,
            action: String,
            args_json: String,
        ) -> Result<String, String> {
            let parsed = serde_json::from_str::<Value>(&args_json).unwrap_or(Value::Null);
            self.seen_calls.lock().unwrap().push((action.clone(), parsed.clone()));
            Ok((self.responder)(&action, &parsed))
        }
    }

    fn make_engine(
        seen_calls: Arc<Mutex<Vec<(String, Value)>>>,
        responder: impl Fn(&str, &Value) -> String + Send + Sync + 'static,
        transport_handler: impl Fn(HttpRequest) -> HttpResponse + Send + Sync + 'static,
    ) -> Arc<AuvEngine> {
        let spider = Arc::new(RecordingSpiderHost {
            seen_calls,
            responder: Box::new(responder),
        });
        let transport = Arc::new(DummyTransport {
            handler: Box::new(transport_handler),
        });
        let engine = AuvEngine::with_transport(transport, spider, Arc::new(MemorySecretStore::new()));
        engine.proxy_port.store(45678, Ordering::Relaxed);
        engine.set_active_subscription(TvBoxSubscription {
            spider: Some("https://example.com/spider.jar".to_string()),
            flags: vec!["qq".to_string(), "iqiyi".to_string()],
            sites: vec![TvBoxSite {
                key: "demo".to_string(),
                name: "演示站".to_string(),
                site_type: 3,
                api: "csp_DemoGuard".to_string(),
                searchable: true,
                capability: Some(SiteCapability::Bridge),
                ..Default::default()
            }],
            ..Default::default()
        });
        engine
    }

    #[tokio::test]
    async fn passes_flag_vip_flags_and_parses_stringified_headers_and_array_url() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let engine = make_engine(
            seen.clone(),
            |action, args| match action {
                "detail" => json!({
                    "list": [{
                        "vod_id": "v/123",
                        "vod_name": "测试剧",
                        "vod_play_from": "专线A$$$专线B",
                        "vod_play_url": "第1集$ep_id_1$$$第1集$ep_id_1"
                    }]
                })
                .to_string(),
                "player" => {
                    assert_eq!(args.get("flag").and_then(|v| v.as_str()), Some("专线B"));
                    assert_eq!(args.get("id").and_then(|v| v.as_str()), Some("ep_id_1"));
                    json!({
                        "parse": 0,
                        "url": ["1080P", "https://cdn.example.com/stream.m3u8"],
                        "header": "{\"User-Agent\":\"CustomSpiderUA/1.0\",\"Referer\":\"https://site.example/\",\"Origin\":\"https://site.example\",\"Cookie\":\"sid=abc\"}"
                    })
                    .to_string()
                }
                _ => "{}".to_string(),
            },
            |_| HttpResponse {
                status: 200,
                final_url: String::new(),
                headers: HashMap::new(),
                set_cookies: String::new(),
                body: Vec::new(),
            },
        );

        let det = engine.vod_detail("demo", "v/123").await.unwrap();
        assert_eq!(det.play_lines.len(), 2);
        let ep_b = &det.play_lines[1].episodes[0];

        let resolved = engine
            .resolve_playable_stream(&ep_b.url, "demo", true)
            .await
            .unwrap();
        assert_eq!(resolved.raw_url, "https://cdn.example.com/stream.m3u8");
        assert_eq!(resolved.resolution_label.as_deref(), Some("1080P"));
        assert_eq!(resolved.headers.get("User-Agent").map(String::as_str), Some("CustomSpiderUA/1.0"));
        assert_eq!(resolved.headers.get("Referer").map(String::as_str), Some("https://site.example/"));
        assert_eq!(resolved.headers.get("Origin").map(String::as_str), Some("https://site.example"));
        assert_eq!(resolved.headers.get("Cookie").map(String::as_str), Some("sid=abc"));
        assert!(resolved.stream_url.contains("ua=CustomSpiderUA%2F1.0"));
        assert!(resolved.stream_url.contains("origin=https%3A%2F%2Fsite.example"));
        assert!(resolved.stream_url.contains("cookie=sid%3Dabc"));
    }

    #[tokio::test]
    async fn always_invokes_player_for_csp_m3u8_and_bypasses_double_proxy_for_loopback() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let engine = make_engine(
            seen.clone(),
            |action, args| match action {
                "detail" => json!({
                    "list": [{
                        "vod_id": "30786",
                        "vod_name": "庆余年",
                        "vod_play_from": "播放",
                        "vod_play_url": "1$https://vip.ffzy-online.com/index.m3u8"
                    }]
                })
                .to_string(),
                "player" => {
                    assert_eq!(args.get("flag").and_then(|v| v.as_str()), Some("播放"));
                    json!({
                        "parse": 0,
                        "url": "http://127.0.0.1:9978/proxy?do=m3u8&url=https%3A%2F%2Fvip.ffzy-online.com%2Findex.m3u8&seg=1"
                    })
                    .to_string()
                }
                _ => "{}".to_string(),
            },
            |_| HttpResponse {
                status: 200,
                final_url: String::new(),
                headers: HashMap::new(),
                set_cookies: String::new(),
                body: Vec::new(),
            },
        );

        let det = engine.vod_detail("demo", "30786").await.unwrap();
        let ep_url = &det.play_lines[0].episodes[0].url;
        assert_eq!(ep_url, "https://vip.ffzy-online.com/index.m3u8");

        let resolved = engine
            .resolve_playable_stream(ep_url, "demo", true)
            .await
            .unwrap();
        assert_eq!(
            resolved.stream_url,
            "http://127.0.0.1:9978/proxy?do=m3u8&url=https%3A%2F%2Fvip.ffzy-online.com%2Findex.m3u8&seg=1",
            "local 127.0.0.1 spider proxy URL must not be double-proxied through auv-proxy"
        );
    }

    #[tokio::test]
    async fn honors_parse_1_via_sniff_and_reports_honest_errors_on_jx_or_failed_sniff() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let engine = make_engine(
            seen.clone(),
            |action, args| match action {
                "player" => match args.get("id").and_then(|v| v.as_str()) {
                    Some("web_ok") => json!({
                        "parse": 1,
                        "url": "https://player.example.com/watch/1",
                        "header": { "Referer": "https://player.example.com/" }
                    })
                    .to_string(),
                    Some("web_fail") => json!({
                        "parse": 1,
                        "url": "https://player.example.com/empty"
                    })
                    .to_string(),
                    Some("jx_only") => json!({
                        "parse": 0,
                        "jx": 1,
                        "url": "https://v.qq.com/x/cover/abc.html"
                    })
                    .to_string(),
                    _ => "{}".to_string(),
                },
                "sniff" => {
                    let u = args.get("url").and_then(|v| v.as_str()).unwrap_or("");
                    if u.ends_with("/watch/1") {
                        json!({
                            "url": "https://media.example.com/real.mp4",
                            "sniffed": true,
                            "header": { "User-Agent": "SniffedChrome/131" }
                        })
                        .to_string()
                    } else {
                        json!({ "url": "", "sniffed": false }).to_string()
                    }
                }
                _ => "{}".to_string(),
            },
            |_| HttpResponse {
                status: 200,
                final_url: String::new(),
                headers: HashMap::new(),
                set_cookies: String::new(),
                body: Vec::new(),
            },
        );

        let ok_res = engine.resolve_playable_stream("web_ok", "demo", true).await.unwrap();
        assert_eq!(ok_res.raw_url, "https://media.example.com/real.mp4");
        assert_eq!(ok_res.format, "mp4");
        assert_eq!(ok_res.headers.get("Referer").map(String::as_str), Some("https://player.example.com/"));
        assert_eq!(ok_res.headers.get("User-Agent").map(String::as_str), Some("SniffedChrome/131"));

        let err_sniff = engine.resolve_playable_stream("web_fail", "demo", true).await.unwrap_err();
        assert!(err_sniff.to_string().contains("嗅探"));

        let err_jx = engine.resolve_playable_stream("jx_only", "demo", true).await.unwrap_err();
        assert!(err_jx.to_string().contains("解析接口"));
    }

    #[tokio::test]
    async fn unlogged_in_spider_netdisk_lines_surface_auth_required_for_all_five_drives() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let engine = make_engine(
            seen,
            |_action, _args| "{}".to_string(),
            |_| HttpResponse {
                status: 200,
                final_url: String::new(),
                headers: HashMap::new(),
                set_cookies: String::new(),
                body: Vec::new(),
            },
        );

        let cases = [
            ("https://pan.quark.cn/s/111", CloudProvider::Quark),
            ("https://drive.uc.cn/s/222", CloudProvider::Uc),
            ("https://pan.baidu.com/s/333", CloudProvider::Baidu),
            ("https://www.alipan.com/s/444", CloudProvider::Ali),
            ("https://www.123912.com/s/555", CloudProvider::Pan123),
        ];
        for (share_url, expected) in cases {
            let err = engine
                .resolve_playable_stream(share_url, "demo", true)
                .await
                .unwrap_err();
            match err {
                AuvError::AuthRequired { provider, .. } => assert_eq!(provider, expected),
                other => panic!("expected AuthRequired({:?}), got {:?}", expected, other),
            }
        }

        // Unexpanded spider netdisk line carrying flag in spiderflag::
        let opaque_baidu = crate::maccms::encode_spider_flag_url("嘟嘟4K", "opaque_file_id");
        let err = engine
            .resolve_playable_stream(&opaque_baidu, "demo", true)
            .await
            .unwrap_err();
        match err {
            AuvError::AuthRequired { provider, .. } => assert_eq!(provider, CloudProvider::Baidu),
            other => panic!("expected AuthRequired(Baidu), got {:?}", other),
        }
    }

    #[test]
    fn parse_spider_vod_items_unescapes_json_strings_properly() {
        let site = TvBoxSite {
            key: "s1".to_string(),
            name: "站1".to_string(),
            ..Default::default()
        };
        let payload = json!({
            "list": [{
                "vod_id": "https://example.com/v?a=\"1\"&b=2",
                "vod_name": "测试影片",
                "vod_pic": "https://img.example.com/1.jpg"
            }]
        });
        let items = parse_spider_vod_items(&payload, &site);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].vod_id, "https://example.com/v?a=\"1\"&b=2");
    }

    #[test]
    fn parse_spider_subtitles_supports_subs_array_and_subt_with_inline_headers() {
        let payload = json!({
            "subs": [
                {
                    "name": "中英双语",
                    "lang": "zh-Hans",
                    "format": "text/x-ssa",
                    "url": "https://cdn.example.com/sub1.ass|Referer=https://ref.example.com/"
                },
                "https://cdn.example.com/en.vtt"
            ],
            "subt": "繁中$https://cdn.example.com/cht.srt"
        });
        let subs = parse_spider_subtitles(&payload);
        assert_eq!(subs.len(), 3);
        assert_eq!(subs[0].url, "https://cdn.example.com/sub1.ass");
        assert_eq!(subs[0].name, "中英双语");
        assert_eq!(subs[0].format.as_deref(), Some("ssa"));
        assert_eq!(
            subs[0].headers.get("Referer").map(|s| s.as_str()),
            Some("https://ref.example.com/")
        );
        assert_eq!(subs[1].url, "https://cdn.example.com/en.vtt");
        assert_eq!(subs[1].format.as_deref(), Some("vtt"));
        assert_eq!(subs[2].url, "https://cdn.example.com/cht.srt");
        assert_eq!(subs[2].name, "繁中");
        assert_eq!(subs[2].format.as_deref(), Some("srt"));
    }

    #[test]
    fn parse_spider_headers_handles_uppercase_ua_nested_header_and_extra_headers_in_proxy_url() {
        let payload = json!({
            "UA": "okhttp-okgo/jeasonlzy",
            "Header": {
                "Referer": "https://tt.example.com/",
                "Authorization": "Bearer secret-tok",
                "X-Custom-Sign": "sig-42"
            },
            "Origin": "https://tt.example.com"
        });
        let headers = parse_spider_headers(&payload);
        assert_eq!(get_header_ci(&headers, "User-Agent").as_deref(), Some("okhttp-okgo/jeasonlzy"));
        assert_eq!(get_header_ci(&headers, "Referer").as_deref(), Some("https://tt.example.com/"));
        assert_eq!(get_header_ci(&headers, "Origin").as_deref(), Some("https://tt.example.com"));
        let extra = extract_extra_proxy_headers(&headers);
        assert_eq!(extra.get("Authorization").map(String::as_str), Some("Bearer secret-tok"));
        assert_eq!(extra.get("X-Custom-Sign").map(String::as_str), Some("sig-42"));
        assert!(!extra.contains_key("User-Agent"));
        assert!(!extra.contains_key("Referer"));
        assert!(!extra.contains_key("Origin"));

        let proxied = auv_proxy::build_proxied_url_with_extra(
            45678,
            "https://cdn.example.com/play.m3u8",
            &auv_proxy::ProxyUrlOptions {
                ua: get_header_ci(&headers, "User-Agent"),
                referer: get_header_ci(&headers, "Referer"),
                origin: get_header_ci(&headers, "Origin"),
                is_media_stream: true,
                ..Default::default()
            },
            Some(&extra),
        );
        assert!(proxied.contains("ua=okhttp-okgo%2Fjeasonlzy"), "missing UA: {}", proxied);
        assert!(proxied.contains("eh="), "missing encoded extra headers eh=: {}", proxied);
        assert!(proxied.contains("X-Custom-Sign"), "missing X-Custom-Sign in eh: {}", proxied);
    }

    #[tokio::test]
    async fn t4_site_preserves_all_lines_and_resolves_play_endpoint_with_headers() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let t4_site = TvBoxSite {
            key: "jumao_t4".to_string(),
            name: "橘猫｜多线".to_string(),
            site_type: 4,
            api: "https://t4.example.com/vod".to_string(),
            ext: Some("ext_demo".to_string()),
            ..Default::default()
        };
        let http_urls = Arc::new(Mutex::new(Vec::<String>::new()));
        let http_urls_clone = http_urls.clone();
        let engine = make_engine(
            seen,
            |_action, _args| "{}".to_string(),
            move |req| {
                http_urls_clone.lock().unwrap().push(req.url.clone());
                if req.url.contains("ac=detail") {
                    let body = json!({
                        "list": [{
                            "vod_id": "v999",
                            "vod_name": "测试剧",
                            "vod_play_from": "线路A+$$$线路QS+",
                            "vod_play_url": "第1集$opaque_a_1$$$第1集$https://cdn.example.com/qs.m3u8"
                        }]
                    })
                    .to_string();
                    HttpResponse {
                        status: 200,
                        final_url: req.url,
                        headers: HashMap::new(),
                        set_cookies: String::new(),
                        body: body.into_bytes(),
                    }
                } else if req.url.contains("play=opaque_a_1") {
                    let body = json!({
                        "parse": 0,
                        "url": "https://cdn-a.example.com/live/index.m3u8",
                        "UA": "T4Player/2.0",
                        "header": {
                            "Referer": "https://ref-a.example.com/",
                            "X-T4-Auth": "ok123"
                        }
                    })
                    .to_string();
                    HttpResponse {
                        status: 200,
                        final_url: req.url,
                        headers: HashMap::new(),
                        set_cookies: String::new(),
                        body: body.into_bytes(),
                    }
                } else {
                    HttpResponse {
                        status: 404,
                        final_url: req.url,
                        headers: HashMap::new(),
                        set_cookies: String::new(),
                        body: Vec::new(),
                    }
                }
            },
        );
        engine.set_active_subscription(TvBoxSubscription {
            sites: vec![t4_site.clone()],
            ..Default::default()
        });

        let detail = engine.vod_detail("jumao_t4", "v999").await.expect("t4 detail");
        assert_eq!(detail.play_lines.len(), 2, "T4 must keep both 线路A+ and 线路QS+");
        assert_eq!(detail.play_lines[0].name, "橘猫｜多线 · 线路A+");
        assert_eq!(detail.play_lines[1].name, "橘猫｜多线 · 线路QS+");

        let ep_a_url = detail.play_lines[0].episodes[0].url.clone();
        let resolved = engine
            .resolve_playable_stream(&ep_a_url, "jumao_t4", true)
            .await
            .expect("t4 resolve");
        assert_eq!(resolved.raw_url, "https://cdn-a.example.com/live/index.m3u8");
        assert!(
            resolved.stream_url.contains("https%3A%2F%2Fcdn-a.example.com%2Flive%2Findex.m3u8")
                && resolved.stream_url.contains("eh="),
            "expected proxied stream_url with extra headers: {}",
            resolved.stream_url
        );
        assert_eq!(
            resolved.headers.get("User-Agent").map(String::as_str),
            Some("T4Player/2.0")
        );
        assert_eq!(
            resolved.headers.get("X-T4-Auth").map(String::as_str),
            Some("ok123")
        );
        let urls = http_urls.lock().unwrap();
        assert!(
            urls.iter().any(|u| u.contains("play=opaque_a_1") && u.contains("flag=")),
            "Expected T4 ?play=&flag= request, saw: {:?}",
            *urls
        );
    }
}
