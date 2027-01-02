pub mod ai_search;
pub mod ai_vault;
pub mod cloud_auth;
pub mod config_loader;
pub mod douban;
pub mod engine;
pub mod error;
pub mod follow;
pub mod health;
pub mod host;
pub mod http;
pub mod live;
pub mod maccms;
pub mod model;
pub mod netdisk;
pub mod probe;
pub mod search;
pub mod sync;

pub use ai_search::{
    ai_smart_search, ai_smart_search_with_options, has_local_ai_provider_config,
    load_local_ai_provider_config, parse_ai_smart_search_output,
    parse_ai_smart_search_output_with_exclusions, AiSmartSearchCandidate, AiSmartSearchResult,
    MAX_AI_DISCOVER_BATCH_SIZE,
};
pub use ai_vault::{
    AiKeyVaultV1, AiProviderConfig, AiVaultStatusSummary, DeviceTrustDelegation,
    DeviceTrustRevocation, EncryptedAiKeyEnvelope, LocalDeviceCryptoIdentity, SignedAiClearNotice,
    TrustedPeerNode, VaultDevicePublicEntry, SYNC_AI_VAULT_FILE_NAME,
};
pub use auv_proxy::{
    LanAiSearchCandidateView, LanAiSearchEvent, LanAiSearchStatus, LanPushPayload, ProxyProfile,
    ProxyStats,
};
pub use engine::AuvEngine;
pub use error::{AuvError, AuvResult};
pub use follow::{
    count_real_episodes, count_real_episodes_from_lines, is_non_feature_episode_name,
    normalize_media_title, FollowSeriesRecord, FollowUpdateResult,
};
pub use health::{
    SiteHealthLedger, SiteHealthRecord, SiteProbeOutcome, SiteWithHealth,
    CIRCUIT_BREAKER_COOLDOWN_MS,
};
pub use host::{MemorySecretStore, NoopSpiderHost, SecretStore, SpiderHost};
pub use model::*;
pub use netdisk::sync_storage::{
    delete_all_sync_data, delete_sync_file, is_supported_sync_provider, read_sync_file,
    write_sync_file, SYNC_DIR_NAME, SYNC_NETDISK_TIMEOUT_MS, SYNC_PAIR_FILE_NAME,
    SYNC_STATE_FILE_NAME,
};
pub use probe::{format_speed_label, PlayCandidateInput, StreamProbeResult};
pub use sync::{
    claim_device_pairing_code, claim_netdisk_pairing_code, classify_pairing_source_conflict,
    clear_and_sync_ai_provider_config, create_device_pairing_code, create_netdisk_pairing_code,
    generate_group_id, generate_pairing_code, get_ai_vault_status, is_acceptable_pairing_code,
    is_pairing_record_expired, merge_sync_states, normalize_sync_source_url,
    poll_device_pairing_status, poll_netdisk_pairing_status, remove_netdisk_device,
    resolve_pairing_expires_at_ms, sanitize_pairing_code, save_and_sync_ai_provider_config,
    sync_ai_key_vault_internal, sync_ai_vault_now, sync_netdisk_now,
    test_ai_provider_connection, upsert_device, AiConnectionTestResult,
    NetdiskPairingClaimResult, NetdiskPairingCreateResult, NetdiskPairingPollResult,
    NetdiskRemoveDeviceResult, NetdiskSyncResult, PairBootstrapBundleV1, PairingCodeRecord,
    PairingSourceResolution, SiteHealthEntry, SyncStateV1, SyncStateV2, SyncedDeviceInfo,
    SyncedFollowItem, SyncedHistoryItem, SyncedSiteHealth, SyncedSubscriptions,
    PAIR_CLOCK_SKEW_TOLERANCE_MS, PAIR_TTL_SEC,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::{HttpRequest, HttpResponse, HttpTransport};
    use async_trait::async_trait;
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    struct MockTransport {
        handler: Box<dyn Fn(&HttpRequest) -> HttpResponse + Send + Sync>,
    }

    #[async_trait]
    impl HttpTransport for MockTransport {
        async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
            Ok((self.handler)(&req))
        }
    }

    fn json_resp(status: u16, val: Value) -> HttpResponse {
        HttpResponse {
            status,
            final_url: String::new(),
            headers: HashMap::new(),
            set_cookies: String::new(),
            body: val.to_string().into_bytes(),
        }
    }

    #[tokio::test]
    async fn test_quark_stoken_and_fid_token_auto_refresh_in_rust_core() {
        let seen_saves = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let seen_saves_c = seen_saves.clone();
        let transport = Arc::new(MockTransport {
            handler: Box::new(move |req| {
                let body_val: Value = req
                    .body
                    .as_deref()
                    .and_then(|b| serde_json::from_slice(b).ok())
                    .unwrap_or(Value::Null);
                if req.url.contains("auth/pc/flush") {
                    let mut r = json_resp(200, json!({ "code": 0 }));
                    r.set_cookies = "__puus=fresh_puus".to_string();
                    return r;
                }
                if req.url.contains("file/sort") {
                    let is_temp = req.url.contains("pdir_fid=temp_1");
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "list": if is_temp { json!([]) } else { json!([{ "fid": "temp_1", "file_name": "TVBox缓存", "dir": true }]) }
                            }
                        }),
                    );
                }
                if req.url.contains("share/sharepage/token") {
                    return json_resp(200, json!({ "code": 0, "data": { "stoken": "fresh_st_2" } }));
                }
                if req.url.contains("share/sharepage/detail") {
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": {
                                "is_owner": 0,
                                "list": [{
                                    "fid": "ep1_fid",
                                    "file_name": "Loki.S02E01.mkv",
                                    "file": true,
                                    "dir": false,
                                    "share_fid_token": "fresh_fid_tok_2",
                                    "pdir_fid": "0"
                                }]
                            }
                        }),
                    );
                }
                if req.url.contains("share/sharepage/save") {
                    let st = body_val.get("stoken").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let ft = body_val
                        .pointer("/fid_token_list/0")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    seen_saves_c.lock().unwrap().push((st.clone(), ft.clone()));
                    if st == "old_stoken" {
                        return json_resp(400, json!({ "code": 41008, "message": "分享的stoken过期" }));
                    }
                    if ft != "fresh_fid_tok_2" {
                        return json_resp(400, json!({ "code": 41017, "message": "share_fid_token invalid" }));
                    }
                    return json_resp(200, json!({ "code": 0, "data": { "task_id": "t_ok" } }));
                }
                if req.url.contains("/task") {
                    return json_resp(
                        200,
                        json!({
                            "code": 0,
                            "data": { "status": 2, "save_as": { "save_as_top_fids": ["saved_fid_1"] } }
                        }),
                    );
                }
                if req.url.contains("file/download") {
                    return json_resp(
                        200,
                        json!({ "code": 0, "data": [{ "download_url": "https://dl.quark.cn/loki.mkv" }] }),
                    );
                }
                json_resp(200, json!({}))
            }),
        });

        let store = Arc::new(MemorySecretStore::new());
        let engine = AuvEngine::with_transport(transport, Arc::new(NoopSpiderHost), store);
        engine.set_credentials(CloudCredentials {
            quark_cookie: "__pus=ok; __puus=ok".to_string(),
            ..Default::default()
        });

        let resolved = engine
            .resolve_playable_stream(
                "nd:quark:raw:pwdLoki:old_stoken:ep1_fid:old_fid_tok:0:Loki.S02E01.mkv",
                "wogg",
                true,
            )
            .await
            .unwrap();
        assert_eq!(resolved.raw_url, "https://dl.quark.cn/loki.mkv");
        assert_eq!(resolved.format, "mkv");
        assert_eq!(
            *seen_saves.lock().unwrap(),
            vec![
                ("old_stoken".to_string(), "old_fid_tok".to_string()),
                ("fresh_st_2".to_string(), "old_fid_tok".to_string()),
                ("fresh_st_2".to_string(), "fresh_fid_tok_2".to_string()),
            ]
        );
    }

    #[test]
    fn test_humanize_cloud_transfer_error_replaces_stoken_jargon() {
        let err = netdisk::humanize_cloud_transfer_error(
            CloudProvider::Quark,
            Some(41008),
            Some("分享的stoken过期"),
        );
        let msg = err.to_string();
        assert!(!msg.to_ascii_lowercase().contains("stoken"), "raw stoken leaked: {}", msg);
        assert!(msg.contains("分享链接已过期"), "unexpected message: {}", msg);

        let fid_err = netdisk::humanize_cloud_transfer_error(
            CloudProvider::Quark,
            Some(41017),
            Some("share_fid_token invalid"),
        );
        let fid_msg = fid_err.to_string();
        assert!(!fid_msg.to_ascii_lowercase().contains("token"), "raw token leaked: {}", fid_msg);
        assert!(fid_msg.contains("分享链接已过期"), "unexpected message: {}", fid_msg);

        // Quark 41011 ("分享地址已失效") is a dead share, NOT an expired stoken
        assert!(netdisk::is_cloud_share_dead(Some(41011), None, Some("分享地址已失效")));
        assert!(!netdisk::is_cloud_share_token_expired(Some(41011), None, Some("分享地址已失效")));
    }

    #[tokio::test]
    async fn test_spider_host_callback_and_maccms_matrix() {
        struct FakeSpiderHost;
        impl SpiderHost for FakeSpiderHost {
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
                _args_json: String,
            ) -> Result<String, String> {
                match action.as_str() {
                    "home" => Ok(json!({
                        "class": [{ "type_id": "1", "type_name": "电影" }],
                        "list": [{ "vod_id": "v1", "vod_name": "流浪地球2", "vod_pic": "https://img/1.jpg" }]
                    })
                    .to_string()),
                    "detail" => Ok(json!({
                        "list": [{
                            "vod_id": "v1",
                            "vod_name": "流浪地球2",
                            "vod_play_from": "高清线路",
                            "vod_play_url": "正片$https://cdn.example.com/movie.m3u8"
                        }]
                    })
                    .to_string()),
                    _ => Ok("{}".to_string()),
                }
            }
        }

        let transport = Arc::new(MockTransport {
            handler: Box::new(|_| json_resp(200, json!({}))),
        });
        let engine = AuvEngine::with_transport(
            transport,
            Arc::new(FakeSpiderHost),
            Arc::new(MemorySecretStore::new()),
        );
        engine.set_active_subscription(TvBoxSubscription {
            spider: Some("https://example.com/spider.jar".to_string()),
            sites: vec![TvBoxSite {
                key: "csp_demo".to_string(),
                name: "演示源".to_string(),
                site_type: 3,
                api: "csp_Demo".to_string(),
                searchable: true,
                capability: Some(SiteCapability::Bridge),
                ..Default::default()
            }],
            ..Default::default()
        });

        let home = engine.vod_home("csp_demo").await.unwrap();
        assert_eq!(home.categories.len(), 1);
        assert_eq!(home.recommend[0].vod_name, "流浪地球2");

        let detail = engine.vod_detail("csp_demo", "v1").await.unwrap();
        assert_eq!(detail.play_lines.len(), 1);
        assert_eq!(
            detail.play_lines[0].episodes[0].url,
            "https://cdn.example.com/movie.m3u8"
        );
    }

    #[tokio::test]
    async fn test_engine_health_patrol_circuit_breaker_and_anti_fake_follow_updates() {
        let hit_counts = Arc::new(Mutex::new(HashMap::<String, u32>::new()));
        let hit_counts_c = hit_counts.clone();

        let transport = Arc::new(MockTransport {
            handler: Box::new(move |req| {
                let host = req.url.clone();
                if host.contains("dead-baidu.tv") {
                    *hit_counts_c
                        .lock()
                        .unwrap()
                        .entry("dead".into())
                        .or_insert(0) += 1;
                    // Simulated DNS/HTTP hijack redirecting to Baidu
                    return HttpResponse {
                        status: 200,
                        final_url: "https://www.baidu.com/".to_string(),
                        headers: HashMap::new(),
                        set_cookies: String::new(),
                        body: b"<html>baidu</html>".to_vec(),
                    };
                }
                if host.contains("fake-trailer.tv") {
                    // Site B only has 12 real episodes + fake ep 13/14 trailers!
                    if host.contains("ac=list") && !host.contains("wd=") {
                        return json_resp(
                            200,
                            json!({
                                "class": [{"type_id": 1, "type_name": "国产剧"}],
                                "list": [{"vod_id": "b100", "vod_name": "庆余年第二季"}]
                            }),
                        );
                    }
                    if host.contains("wd=") {
                        return json_resp(
                            200,
                            json!({
                                "list": [{"vod_id": "b100", "vod_name": "[4K] 庆余年 第二季 (2024)"}]
                            }),
                        );
                    }
                    if host.contains("ids=b100") {
                        let mut eps: Vec<String> = (1..=12)
                            .map(|i| format!("第{:02}集$https://cdn-b.tv/{}.m3u8", i, i))
                            .collect();
                        eps.push("第13集预告$https://cdn-b.tv/13_prev.m3u8".into());
                        eps.push("第14集花絮$https://cdn-b.tv/14_bts.m3u8".into());
                        eps.push("角色PV$https://cdn-b.tv/pv.m3u8".into());
                        return json_resp(
                            200,
                            json!({
                                "list": [{
                                    "vod_id": "b100",
                                    "vod_name": "[4K] 庆余年 第二季 (2024)",
                                    "vod_play_from": "极速m3u8",
                                    "vod_play_url": eps.join("#")
                                }]
                            }),
                        );
                    }
                }
                if host.contains("fast-real.tv") {
                    // Site A has genuinely updated to 15 real episodes!
                    if host.contains("ac=list") && !host.contains("wd=") {
                        return json_resp(
                            200,
                            json!({
                                "class": [{"type_id": 1, "type_name": "国产剧"}],
                                "list": [{"vod_id": "a200", "vod_name": "庆余年 第二季"}]
                            }),
                        );
                    }
                    if host.contains("wd=") {
                        return json_resp(
                            200,
                            json!({
                                "list": [
                                    {"vod_id": "a100", "vod_name": "庆余年 第一季"},
                                    {"vod_id": "a200", "vod_name": "慶餘年 第二季 HD国语中字"}
                                ]
                            }),
                        );
                    }
                    if host.contains("ids=a100") {
                        let eps: Vec<String> = (1..=46)
                            .map(|i| format!("第{}集$https://cdn-a.tv/s1_{}.m3u8", i, i))
                            .collect();
                        return json_resp(
                            200,
                            json!({
                                "list": [{
                                    "vod_id": "a100",
                                    "vod_name": "庆余年 第一季",
                                    "vod_play_from": "蓝光",
                                    "vod_play_url": eps.join("#")
                                }]
                            }),
                        );
                    }
                    if host.contains("ids=a200") {
                        let mut eps: Vec<String> = (1..=15)
                            .map(|i| format!("第{}集$https://cdn-a.tv/s2_{}.m3u8", i, i))
                            .collect();
                        eps.push("第16集预告$https://cdn-a.tv/s2_16p.m3u8".into());
                        return json_resp(
                            200,
                            json!({
                                "list": [{
                                    "vod_id": "a200",
                                    "vod_name": "慶餘年 第二季 HD国语中字",
                                    "vod_play_from": "蓝光",
                                    "vod_play_url": eps.join("#")
                                }]
                            }),
                        );
                    }
                }
                json_resp(404, json!({}))
            }),
        });

        let engine = AuvEngine::with_transport(
            transport,
            Arc::new(NoopSpiderHost),
            Arc::new(MemorySecretStore::new()),
        );
        engine.set_active_subscription(TvBoxSubscription {
            sites: vec![
                TvBoxSite {
                    key: "dead_baidu".into(),
                    name: "劫持死站".into(),
                    site_type: 1,
                    api: "https://dead-baidu.tv/api.php/provide/vod/".into(),
                    searchable: true,
                    ..Default::default()
                },
                TvBoxSite {
                    key: "fake_trailer".into(),
                    name: "假更预告站".into(),
                    site_type: 1,
                    api: "https://fake-trailer.tv/api.php/provide/vod/".into(),
                    searchable: true,
                    ..Default::default()
                },
                TvBoxSite {
                    key: "fast_real".into(),
                    name: "真更极速站".into(),
                    site_type: 1,
                    api: "https://fast-real.tv/api.php/provide/vod/".into(),
                    searchable: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        });

        // Two patrol passes trigger 24-hour circuit breaker on `dead_baidu`
        let _ = engine.probe_sites_health(false, 4).await.unwrap();
        let outcomes = engine.probe_sites_health(false, 4).await.unwrap();
        let dead_out = outcomes
            .iter()
            .find(|o| o.site_key == "dead_baidu")
            .unwrap();
        assert!(!dead_out.alive);
        assert_eq!(dead_out.consecutive_failures, 2);
        assert!(dead_out.cooldown_until_ms > 0);
        assert_eq!(*hit_counts.lock().unwrap().get("dead").unwrap(), 2);

        // 3rd patrol (force_refresh=false) and vod_search MUST skip `dead_baidu` (hit count stays 2!)
        let _ = engine.probe_sites_health(false, 4).await.unwrap();
        let search_hits = engine.vod_search("庆余年", vec![]).await.unwrap();
        assert!(!search_hits.is_empty());
        assert_eq!(*hit_counts.lock().unwrap().get("dead").unwrap(), 2);

        let healthy_keys: Vec<String> = engine
            .get_healthy_sites(false)
            .into_iter()
            .map(|s| s.key)
            .collect();
        assert!(!healthy_keys.contains(&"dead_baidu".to_string()));

        // Check followed series when user is at ep 12:
        // - If we ONLY check `fake_trailer` (12 real eps + 3 trailers), `has_update` MUST be false!
        engine.set_active_subscription(TvBoxSubscription {
            sites: vec![TvBoxSite {
                key: "fake_trailer".into(),
                name: "假更预告站".into(),
                site_type: 1,
                api: "https://fake-trailer.tv/api.php/provide/vod/".into(),
                searchable: true,
                ..Default::default()
            }],
            ..Default::default()
        });
        let no_fake_upd = engine
            .check_followed_updates(
                vec![FollowSeriesRecord {
                    norm_key: String::new(),
                    title: "庆余年 第二季".into(),
                    poster: String::new(),
                    known_max_episode: 12,
                    preferred_site_keys: vec!["fake_trailer".into()],
                }],
                4,
            )
            .await
            .unwrap();
        assert_eq!(no_fake_upd.len(), 1);
        assert!(!no_fake_upd[0].has_update);
        assert_eq!(no_fake_upd[0].latest_episode_count, 12);

        // - Now with `fast_real` included (which also has Season 1 46 eps that must NOT confuse Season 2!),
        //   it accurately finds Season 2 updated to 15 real episodes (ignoring ep 16 trailer)!
        engine.set_active_subscription(TvBoxSubscription {
            sites: vec![
                TvBoxSite {
                    key: "fake_trailer".into(),
                    name: "假更预告站".into(),
                    site_type: 1,
                    api: "https://fake-trailer.tv/api.php/provide/vod/".into(),
                    searchable: true,
                    ..Default::default()
                },
                TvBoxSite {
                    key: "fast_real".into(),
                    name: "真更极速站".into(),
                    site_type: 1,
                    api: "https://fast-real.tv/api.php/provide/vod/".into(),
                    searchable: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        });
        let real_upd = engine
            .check_followed_updates(
                vec![FollowSeriesRecord {
                    norm_key: "庆余年第二季".into(),
                    title: "庆余年 第二季".into(),
                    poster: String::new(),
                    known_max_episode: 12,
                    preferred_site_keys: vec!["fake_trailer".into()],
                }],
                5,
            )
            .await
            .unwrap();
        assert!(real_upd[0].has_update);
        assert_eq!(real_upd[0].latest_episode_count, 15);
        assert_eq!(real_upd[0].latest_episode_name, "第15集");
        assert_eq!(real_upd[0].best_site_key.as_deref(), Some("fast_real"));
        assert_eq!(real_upd[0].best_vod_id.as_deref(), Some("a200"));
    }

    #[tokio::test]
    async fn test_vod_search_strict_empty_shell_and_unlocked_multi_site_coverage() {
        let requests = Arc::new(Mutex::new(Vec::<String>::new()));

        struct RecordingTransport {
            requests: Arc<Mutex<Vec<String>>>,
        }

        #[async_trait]
        impl HttpTransport for RecordingTransport {
            async fn send(&self, req: HttpRequest) -> AuvResult<HttpResponse> {
                self.requests.lock().unwrap().push(req.url.clone());
                let idx = req
                    .url
                    .split("site")
                    .nth(1)
                    .and_then(|s| s.split('.').next())
                    .unwrap_or("0");
                let body = format!(
                    r#"{{"list":[{{"vod_id":"v_{idx}","vod_name":"庆余年","vod_pic":"https://img.test/{idx}.jpg","vod_remarks":"46集全"}}]}}"#
                );
                Ok(HttpResponse {
                    status: 200,
                    final_url: req.url,
                    body: body.into_bytes(),
                    ..Default::default()
                })
            }
        }

        let engine = AuvEngine::with_transport(
            Arc::new(RecordingTransport {
                requests: requests.clone(),
            }),
            Arc::new(NoopSpiderHost),
            Arc::new(MemorySecretStore::new()),
        );

        // 1. Unconfigured app MUST return 0 hits and make 0 HTTP calls (no hardcoded fallback upstreams)
        let empty_hits = engine.vod_search("庆余年", vec![]).await.unwrap();
        assert!(empty_hits.is_empty());
        assert!(requests.lock().unwrap().is_empty());

        // 2. Configured subscription with 18 sites MUST search all 18 (not capped at 12)
        let sites: Vec<TvBoxSite> = (1..=18)
            .map(|i| TvBoxSite {
                key: format!("site_{i}"),
                name: format!("站点{i}"),
                site_type: 1,
                api: format!("https://site{i}.example.test/api.php/provide/vod/"),
                searchable: true,
                ..Default::default()
            })
            .collect();
        engine.set_active_subscription(TvBoxSubscription {
            sites,
            ..Default::default()
        });

        let hits = engine.vod_search("庆余年", vec![]).await.unwrap();
        assert_eq!(hits.len(), 18);
        assert_eq!(requests.lock().unwrap().len(), 18);
    }
}
