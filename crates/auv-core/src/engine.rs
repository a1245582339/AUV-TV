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
use crate::http::{HttpTransport, ReqwestTransport};
use crate::live::{load_live_source_groups, order_live_sources_for_default, resolve_custom_live_url};
use crate::maccms::{
    extract_stream_hostname, is_direct_playable_stream_url, maccms_category, maccms_detail,
    maccms_home, maccms_search, parse_vod_play_matrix, strip_html_tags,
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
use crate::probe::{
    probe_single_site, probe_stream_url_raw, PlayCandidateInput, StreamProbeResult,
    DEFAULT_SITE_PROBE_CONCURRENCY, DEFAULT_STREAM_PROBE_CONCURRENCY,
};
use crate::search::filter_and_rank_vod_items;
use crate::sync::{
    claim_netdisk_pairing_code, create_netdisk_pairing_code, poll_netdisk_pairing_status,
    remove_netdisk_device, sync_netdisk_now, NetdiskPairingClaimResult, NetdiskPairingCreateResult,
    NetdiskPairingPollResult, NetdiskRemoveDeviceResult, NetdiskSyncResult, SyncStateV2,
    SyncedDeviceInfo,
};
use auv_proxy::{
    build_proxied_url, spawn_lan_config_push, spawn_local_proxy_with_profile, LanConfigPushHandle,
    LanPushCallback, ProxyHandle, ProxyProfile, ProxyStats, ProxyUrlOptions,
};
use futures_util::future::join_all;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicU16, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tokio::sync::Semaphore;

pub struct AuvEngine {
    pub transport: Arc<dyn HttpTransport>,
    pub spider_host: Arc<dyn SpiderHost>,
    pub store: Arc<dyn SecretStore>,
    pub netdisk: NetdiskRuntime,
    pub proxy_port: Arc<AtomicU16>,
    proxy_handle: Mutex<Option<ProxyHandle>>,
    lan_push_handle: Mutex<Option<LanConfigPushHandle>>,
    subscription: Mutex<Option<TvBoxSubscription>>,
    health_ledger: Mutex<SiteHealthLedger>,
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
        let initial_ledger = load_health_ledger(store.as_ref());
        Arc::new(Self {
            transport,
            spider_host,
            store,
            netdisk,
            proxy_port,
            proxy_handle: Mutex::new(None),
            lan_push_handle: Mutex::new(None),
            subscription: Mutex::new(None),
            health_ledger: Mutex::new(initial_ledger),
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
                is_cloud_netdisk: false,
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

        let needs_resolve = (!target_url.starts_with("http://")
            && !target_url.starts_with("https://"))
            || (!is_direct_playable_stream_url(&target_url) && site.api.starts_with("csp_"));

        if needs_resolve {
            match tokio::time::timeout(
                Duration::from_millis(3_500),
                self.resolve_playable_stream(raw, site_key, true),
            )
            .await
            {
                Ok(Ok(resolved)) => {
                    target_url = resolved.raw_url;
                    for (k, v) in resolved.headers {
                        merged_headers.entry(k).or_insert(v);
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
        provider: CloudProvider,
        self_device: &SyncedDeviceInfo,
        local_state: &SyncStateV2,
    ) -> AuvResult<NetdiskPairingCreateResult> {
        let enriched = self.enrich_state_with_local_health(local_state);
        let res =
            create_netdisk_pairing_code(&self.netdisk, provider, self_device, &enriched).await?;
        self.absorb_state_health(&res.state);
        Ok(res)
    }

    pub async fn sync_poll_netdisk_pairing_status(
        &self,
        provider: CloudProvider,
        expected_code: &str,
        group_id: &str,
    ) -> AuvResult<NetdiskPairingPollResult> {
        let res =
            poll_netdisk_pairing_status(&self.netdisk, provider, expected_code, group_id).await?;
        if let Some(ref st) = res.state {
            self.absorb_state_health(st);
        }
        Ok(res)
    }

    pub async fn sync_claim_netdisk_pairing_code(
        &self,
        provider: CloudProvider,
        raw_code: &str,
        self_device: &SyncedDeviceInfo,
        local_state: &SyncStateV2,
        overwrite_source_conflict: bool,
    ) -> AuvResult<NetdiskPairingClaimResult> {
        let enriched = self.enrich_state_with_local_health(local_state);
        let res = claim_netdisk_pairing_code(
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
