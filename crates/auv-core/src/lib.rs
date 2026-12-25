pub mod cloud_auth;
pub mod config_loader;
pub mod douban;
pub mod engine;
pub mod error;
pub mod host;
pub mod http;
pub mod live;
pub mod maccms;
pub mod model;
pub mod netdisk;
pub mod search;

pub use auv_proxy::{LanPushPayload, ProxyProfile, ProxyStats};
pub use engine::AuvEngine;
pub use error::{AuvError, AuvResult};
pub use host::{MemorySecretStore, NoopSpiderHost, SecretStore, SpiderHost};
pub use model::*;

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
}
