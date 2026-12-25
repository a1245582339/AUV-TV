use crate::error::{AuvError, AuvResult};
use crate::http::{merge_cookies, HttpRequest};
use crate::model::{CloudProvider, CloudQrPollResult, CloudQrPollStatus, CloudQrSession};
use crate::netdisk::{
    url_enc, NetdiskRuntime, BROWSER_HTML_UA, QUARK_CLIENT_UA, QUARK_DRIVE_BASE, QUARK_ORIGIN,
    QUARK_REFERER, UC_DRIVE_ORIGIN, UC_DRIVE_REFERER, UC_PC_API_BASE, UC_PC_UA,
};
use base64::Engine as _;
use regex::Regex;
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

const QUARK_QR_TOKEN_API: &str = "https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin";
const QUARK_QR_POLL_API: &str = "https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken";
const QUARK_QR_CONTENT_BASE: &str = "https://su.quark.cn/4_eMHBJ";
const QUARK_ACCOUNT_INFO_API: &str = "https://pan.quark.cn/account/info";

const UC_OPEN_CAS_BASE: &str = "https://api.open.uc.cn";
const UC_QR_CONFIRM_BASE: &str = "https://su.uc.cn/1_n0ZCv";

const BAIDU_QR_GENERATE_API: &str = "https://passport.baidu.com/v2/api/getqrcode";
const ALI_QR_GENERATE_API: &str = "https://passport.aliyundrive.com/newlogin/qrcode/generate.do";
const PAN123_LOGIN_API: &str = "https://www.123pan.com/b/api/user/sign_in";

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn make_request_id() -> String {
    format!("auv-{:x}", now_ms())
}

fn strip_jsonp(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let (Some(s), Some(e)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if e > s {
            return &trimmed[s..=e];
        }
    }
    trimmed
}

pub async fn start_qr_session(
    rt: &NetdiskRuntime,
    provider: CloudProvider,
) -> AuvResult<CloudQrSession> {
    match provider {
        CloudProvider::Quark => {
            let mut u = Url::parse(QUARK_QR_TOKEN_API).unwrap();
            u.query_pairs_mut()
                .append_pair("pr", "ucpro")
                .append_pair("fr", "pc")
                .append_pair("sys", "win32")
                .append_pair("client_id", "386")
                .append_pair("v", "1.2")
                .append_pair("uc_param_str", "utprfr")
                .append_pair("request_id", &make_request_id());
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(QUARK_CLIENT_UA.to_string());
            req.referer = Some(QUARK_REFERER.to_string());
            let res = rt.transport.send(req).await?;
            let val: Value = res.json().unwrap_or(Value::Null);
            let token = val
                .pointer("/data/members/token")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AuvError::Other("未获取到夸克登录二维码，请重试".into()))?;
            let qr_content = format!(
                "{}?token={}&client_id=386&sch=pckk@other_ch&sve=3.24.0&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0",
                QUARK_QR_CONTENT_BASE, token
            );
            Ok(CloudQrSession {
                provider: Some(CloudProvider::Quark),
                session_id: token.to_string(),
                qr_content,
                qr_image_url: None,
                extra_token: None,
                hint: "请使用夸克 App 扫码登录".to_string(),
            })
        }
        CloudProvider::Uc => {
            let req_id = make_request_id();
            let post_url = format!(
                "{}/cas/ajax/getTokenForQrcodeLogin?__t={}",
                UC_OPEN_CAS_BASE,
                now_ms()
            );
            let mut req = HttpRequest::post_form(
                post_url,
                format!("client_id=381&v=1.2&request_id={}", url_enc(&req_id)),
            );
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.origin = Some("https://broccoli.uc.cn".to_string());
            req.referer = Some(UC_DRIVE_REFERER.to_string());
            let mut token = rt
                .transport
                .send(req)
                .await
                .ok()
                .and_then(|r| r.json::<Value>().ok())
                .and_then(|v| {
                    v.pointer("/data/members/token")
                        .and_then(|t| t.as_str())
                        .map(|s| s.to_string())
                })
                .unwrap_or_default();

            if token.is_empty() {
                let mut u = Url::parse(&format!(
                    "{}/cas/ajax/getTokenForQrcodeLogin",
                    UC_OPEN_CAS_BASE
                ))
                .unwrap();
                u.query_pairs_mut()
                    .append_pair("client_id", "381")
                    .append_pair("v", "1.2")
                    .append_pair("request_id", &req_id);
                let mut gr = HttpRequest::get(u.to_string());
                gr.ua = Some(BROWSER_HTML_UA.to_string());
                gr.referer = Some(UC_DRIVE_REFERER.to_string());
                let res = rt.transport.send(gr).await?;
                let val: Value = res.json().unwrap_or(Value::Null);
                token = val
                    .pointer("/data/members/token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            if token.is_empty() {
                return Err(AuvError::Other("未获取到 UC 网盘登录二维码，请重试".into()));
            }
            let qr_content = format!(
                "{}?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&token={}&client_id=381&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400",
                UC_QR_CONFIRM_BASE,
                url_enc(&token)
            );
            Ok(CloudQrSession {
                provider: Some(CloudProvider::Uc),
                session_id: token,
                qr_content,
                qr_image_url: None,
                extra_token: None,
                hint: "请使用 UC 浏览器扫码确认登录".to_string(),
            })
        }
        CloudProvider::Baidu => {
            let mut u = Url::parse(BAIDU_QR_GENERATE_API).unwrap();
            u.query_pairs_mut()
                .append_pair("lp", "pc")
                .append_pair("qrloginfrom", "pc")
                .append_pair("apiver", "v3")
                .append_pair("tt", &now_ms().to_string())
                .append_pair("tpl", "netdisk");
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.referer = Some("https://pan.baidu.com".to_string());
            let res = rt.transport.send(req).await?;
            let text = res.text();
            let val: Value = serde_json::from_str(strip_jsonp(&text)).unwrap_or(Value::Null);
            let sign = val
                .get("sign")
                .and_then(|v| v.as_str())
                .ok_or_else(|| AuvError::Other("未获取到百度网盘登录二维码，请重试".into()))?;
            let qr_png = format!("https://passport.baidu.com/v2/api/qrcode?sign={}&lp=pc", sign);
            Ok(CloudQrSession {
                provider: Some(CloudProvider::Baidu),
                session_id: sign.to_string(),
                qr_content: qr_png.clone(),
                qr_image_url: Some(qr_png),
                extra_token: None,
                hint: "请使用百度网盘 App 扫码登录".to_string(),
            })
        }
        CloudProvider::Ali => {
            let mut u = Url::parse(ALI_QR_GENERATE_API).unwrap();
            u.query_pairs_mut()
                .append_pair("appName", "aliyun_drive")
                .append_pair("fromSite", "52")
                .append_pair("appEntrance", "web")
                .append_pair("isMobile", "false")
                .append_pair("lang", "zh_CN")
                .append_pair("returnUrl", "")
                .append_pair("bizParams", "");
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            let res = rt.transport.send(req).await?;
            let val: Value = res.json().unwrap_or(Value::Null);
            let data = val
                .pointer("/content/data")
                .ok_or_else(|| AuvError::Other("未获取到阿里云盘登录二维码，请重试".into()))?;
            let code_content = data
                .get("codeContent")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let ck = data.get("ck").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let t = data
                .get("t")
                .map(|v| v.to_string().trim_matches('"').to_string())
                .unwrap_or_default();
            if code_content.is_empty() || ck.is_empty() {
                return Err(AuvError::Other("未获取到阿里云盘登录二维码，请重试".into()));
            }
            Ok(CloudQrSession {
                provider: Some(CloudProvider::Ali),
                session_id: ck,
                qr_content: code_content,
                qr_image_url: None,
                extra_token: Some(t),
                hint: "请使用阿里云盘 App 扫码登录".to_string(),
            })
        }
        _ => Err(AuvError::Other("该网盘请使用账号密码或手动 Token 登录".into())),
    }
}

pub async fn poll_qr_session(
    rt: &NetdiskRuntime,
    session: &CloudQrSession,
) -> AuvResult<CloudQrPollResult> {
    let Some(provider) = session.provider else {
        return Err(AuvError::Parse("Missing cloud provider".into()));
    };

    match provider {
        CloudProvider::Quark => {
            let mut u = Url::parse(QUARK_QR_POLL_API).unwrap();
            u.query_pairs_mut()
                .append_pair("pr", "ucpro")
                .append_pair("fr", "pc")
                .append_pair("sys", "win32")
                .append_pair("client_id", "386")
                .append_pair("v", "1.2")
                .append_pair("uc_param_str", "utprfr")
                .append_pair("token", &session.session_id)
                .append_pair("request_id", &make_request_id());
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(QUARK_CLIENT_UA.to_string());
            req.referer = Some(QUARK_REFERER.to_string());
            let res = rt.transport.send(req).await?;
            let val: Value = res.json().unwrap_or(Value::Null);
            let status = val.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
            if status == 50004001 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Pending,
                    message: "请使用夸克 App 扫码登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 50004003 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Scanned,
                    message: "已扫码，请在手机上点击确认登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 50004002 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Expired,
                    message: "二维码已过期，请刷新重试".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 2000000 {
                if let Some(ticket) = val
                    .pointer("/data/members/service_ticket")
                    .and_then(|v| v.as_str())
                {
                    let mut info_req = HttpRequest::get(format!(
                        "{}?st={}&lw=scan",
                        QUARK_ACCOUNT_INFO_API,
                        url_enc(ticket)
                    ));
                    info_req.ua = Some(QUARK_CLIENT_UA.to_string());
                    info_req.referer = Some(QUARK_REFERER.to_string());
                    info_req.capture_cookies = true;
                    let info_res = rt.transport.send(info_req).await?;
                    let mut ck = info_res.set_cookies.clone();
                    let info_val: Value = info_res.json().unwrap_or(Value::Null);
                    let nick = info_val
                        .pointer("/data/nickname")
                        .or_else(|| info_val.pointer("/data/mobile"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("夸克用户")
                        .to_string();

                    for ep in ["config?pr=ucpro&fr=pc", "auth/pc/flush?pr=ucpro&fr=pc"] {
                        let mut r = HttpRequest::get(format!("{}{}", QUARK_DRIVE_BASE, ep));
                        r.ua = Some(QUARK_CLIENT_UA.to_string());
                        r.origin = Some(QUARK_ORIGIN.to_string());
                        r.referer = Some(QUARK_REFERER.to_string());
                        r.cookie = Some(ck.clone());
                        r.capture_cookies = true;
                        if let Ok(sr) = rt.transport.send(r).await {
                            ck = merge_cookies(&ck, &sr.set_cookies);
                        }
                    }
                    if !ck.contains("__pus=") {
                        return Ok(CloudQrPollResult {
                            status: CloudQrPollStatus::Error,
                            message: "登录凭证获取未完成，请重试".into(),
                            credential: None,
                            nickname: None,
                        });
                    }
                    rt.update_credentials(|c| {
                        c.quark_cookie = ck.clone();
                        c.quark_nickname = Some(nick.clone());
                    });
                    return Ok(CloudQrPollResult {
                        status: CloudQrPollStatus::Confirmed,
                        message: format!("登录成功（{}）", nick),
                        credential: Some(ck),
                        nickname: Some(nick),
                    });
                }
            }
            Ok(CloudQrPollResult {
                status: CloudQrPollStatus::Pending,
                message: "等待扫码中...".into(),
                credential: None,
                nickname: None,
            })
        }
        CloudProvider::Uc => {
            let mut u = Url::parse(&format!(
                "{}/cas/ajax/getServiceTicketByQrcodeToken",
                UC_OPEN_CAS_BASE
            ))
            .unwrap();
            u.query_pairs_mut()
                .append_pair("client_id", "381")
                .append_pair("v", "1.2")
                .append_pair("token", &session.session_id)
                .append_pair("request_id", &make_request_id());
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.referer = Some(UC_DRIVE_REFERER.to_string());
            let res = rt.transport.send(req).await?;
            let val: Value = res.json().unwrap_or(Value::Null);
            let status = val.get("status").and_then(|v| v.as_i64()).unwrap_or(0);
            if status == 50004001 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Pending,
                    message: "请使用 UC 浏览器扫码确认登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 50004003 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Scanned,
                    message: "已扫码，请在手机上点击确认登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 50004002 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Expired,
                    message: "二维码已过期，请刷新重试".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if status == 2000000 {
                if let Some(ticket) = val
                    .pointer("/data/members/service_ticket")
                    .and_then(|v| v.as_str())
                {
                    let mut ck = String::new();
                    let mut boot = HttpRequest::get(UC_DRIVE_REFERER);
                    boot.ua = Some(BROWSER_HTML_UA.to_string());
                    boot.capture_cookies = true;
                    if let Ok(br) = rt.transport.send(boot).await {
                        ck = merge_cookies(&ck, &br.set_cookies);
                    }
                    let mut info = HttpRequest::get(format!(
                        "{}/account/info?st={}",
                        UC_DRIVE_ORIGIN,
                        url_enc(ticket)
                    ));
                    info.ua = Some(BROWSER_HTML_UA.to_string());
                    info.origin = Some(UC_DRIVE_ORIGIN.to_string());
                    info.referer = Some(UC_DRIVE_REFERER.to_string());
                    info.cookie = Some(ck.clone());
                    info.capture_cookies = true;
                    let info_res = rt.transport.send(info).await?;
                    ck = merge_cookies(&ck, &info_res.set_cookies);
                    let info_val: Value = info_res.json().unwrap_or(Value::Null);
                    let nick = info_val
                        .pointer("/data/nickname")
                        .or_else(|| info_val.pointer("/data/mobile"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("UC用户")
                        .to_string();

                    for ep in [
                        "/1/clouddrive/member?pr=UCBrowser&fr=pc&fetch_subscribe=true&_ch=home",
                        "/1/clouddrive/config?pr=UCBrowser&fr=pc",
                        "/1/clouddrive/auth/pc/flush?pr=UCBrowser&fr=pc",
                    ] {
                        let mut r = HttpRequest::get(format!("{}{}", UC_PC_API_BASE, ep));
                        r.ua = Some(UC_PC_UA.to_string());
                        r.origin = Some(UC_DRIVE_ORIGIN.to_string());
                        r.referer = Some(UC_DRIVE_REFERER.to_string());
                        r.cookie = Some(ck.clone());
                        r.capture_cookies = true;
                        if let Ok(sr) = rt.transport.send(r).await {
                            ck = merge_cookies(&ck, &sr.set_cookies);
                        }
                    }
                    rt.update_credentials(|c| {
                        c.uc_cookie = ck.clone();
                        c.uc_nickname = Some(nick.clone());
                    });
                    return Ok(CloudQrPollResult {
                        status: CloudQrPollStatus::Confirmed,
                        message: format!("登录成功（{}）", nick),
                        credential: Some(ck),
                        nickname: Some(nick),
                    });
                }
            }
            Ok(CloudQrPollResult {
                status: CloudQrPollStatus::Pending,
                message: "等待扫码中...".into(),
                credential: None,
                nickname: None,
            })
        }
        CloudProvider::Baidu => {
            let mut u = Url::parse("https://passport.baidu.com/channel/unicast").unwrap();
            u.query_pairs_mut()
                .append_pair("channel_id", &session.session_id)
                .append_pair("tpl", "netdisk")
                .append_pair("apiver", "v3")
                .append_pair("tt", &now_ms().to_string())
                .append_pair("callback", "");
            let mut req = HttpRequest::get(u.to_string());
            req.ua = Some(BROWSER_HTML_UA.to_string());
            req.referer = Some("https://pan.baidu.com".to_string());
            let res = rt.transport.send(req).await?;
            let outer: Value = serde_json::from_str(strip_jsonp(&res.text())).unwrap_or(Value::Null);
            if outer.get("errno").and_then(|v| v.as_i64()) != Some(0) {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Pending,
                    message: "请使用百度网盘 App 扫码登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            let inner: Value = outer
                .get("channel_v")
                .and_then(|v| v.as_str())
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or(Value::Null);
            let st = inner.get("status").and_then(|v| v.as_i64()).unwrap_or(-1);
            if st == 1 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Scanned,
                    message: "已扫码，请在手机上点击确认登录".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if st == 2 {
                return Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Expired,
                    message: "二维码已过期，请刷新重试".into(),
                    credential: None,
                    nickname: None,
                });
            }
            if st == 0 {
                if let Some(bduss_token) = inner.get("v").and_then(|v| v.as_str()) {
                    let mut ex_u =
                        Url::parse("https://passport.baidu.com/v3/login/main/qrbdusslogin").unwrap();
                    ex_u.query_pairs_mut()
                        .append_pair("v", &now_ms().to_string())
                        .append_pair("bduss", bduss_token)
                        .append_pair("u", "https://pan.baidu.com/disk/main")
                        .append_pair("loginVersion", "v5")
                        .append_pair("qrcode", "1")
                        .append_pair("tpl", "netdisk")
                        .append_pair("apiver", "v3")
                        .append_pair("tt", &now_ms().to_string());
                    let mut ex_req = HttpRequest::get(ex_u.to_string());
                    ex_req.ua = Some(BROWSER_HTML_UA.to_string());
                    ex_req.referer = Some("https://pan.baidu.com".to_string());
                    ex_req.capture_cookies = true;
                    let ex_res = rt.transport.send(ex_req).await?;
                    let body = ex_res.text();
                    let mut pairs = Vec::new();
                    if let Some(c) = Regex::new(r#"(?i)"bduss"\s*:\s*"([^"]+)""#).unwrap().captures(&body) {
                        pairs.push(format!("BDUSS={}", &c[1]));
                    }
                    if let Some(c) = Regex::new(r"(?i)netdisk#([0-9a-f]{32,128})")
                        .unwrap()
                        .captures(&body)
                        .or_else(|| Regex::new(r#"(?i)"stoken"\s*:\s*"([^"]+)""#).unwrap().captures(&body))
                    {
                        pairs.push(format!("STOKEN={}", &c[1]));
                    }
                    let full_ck = merge_cookies(&ex_res.set_cookies, &pairs.join("; "));
                    if !full_ck.contains("BDUSS=") {
                        return Ok(CloudQrPollResult {
                            status: CloudQrPollStatus::Error,
                            message: "登录凭证获取未完成，请重试".into(),
                            credential: None,
                            nickname: None,
                        });
                    }
                    let nick = Regex::new(r#"(?i)"(?:displayname|username)"\s*:\s*"([^"]+)""#)
                        .unwrap()
                        .captures(&body)
                        .map(|c| c[1].to_string())
                        .unwrap_or_else(|| "百度网盘用户".to_string());
                    rt.update_credentials(|c| {
                        c.baidu_cookie = full_ck.clone();
                        c.baidu_nickname = Some(nick.clone());
                    });
                    return Ok(CloudQrPollResult {
                        status: CloudQrPollStatus::Confirmed,
                        message: format!("登录成功（{}）", nick),
                        credential: Some(full_ck),
                        nickname: Some(nick),
                    });
                }
            }
            Ok(CloudQrPollResult {
                status: CloudQrPollStatus::Pending,
                message: "等待扫码中...".into(),
                credential: None,
                nickname: None,
            })
        }
        CloudProvider::Ali => {
            let query_url = ALI_QR_GENERATE_API.replace("/generate.do", "/query.do");
            let body = format!(
                "ck={}&t={}&appName=aliyun_drive&fromSite=52&appEntrance=web&isMobile=false&lang=zh_CN",
                url_enc(&session.session_id),
                url_enc(session.extra_token.as_deref().unwrap_or(""))
            );
            let mut req = HttpRequest::post_form(query_url, body);
            req.ua = Some(BROWSER_HTML_UA.to_string());
            let res = rt.transport.send(req).await?;
            let val: Value = res.json().unwrap_or(Value::Null);
            let st = val
                .pointer("/content/data/qrCodeStatus")
                .and_then(|v| v.as_str())
                .unwrap_or("NEW");
            match st {
                "SCANED" => Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Scanned,
                    message: "已扫码，请在手机上点击确认登录".into(),
                    credential: None,
                    nickname: None,
                }),
                "EXPIRED" | "CANCELED" => Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Expired,
                    message: "二维码已过期，请刷新重试".into(),
                    credential: None,
                    nickname: None,
                }),
                "CONFIRMED" => {
                    let biz_b64 = val
                        .pointer("/content/data/bizExt")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let decoded_bytes = base64::engine::general_purpose::STANDARD
                        .decode(biz_b64)
                        .unwrap_or_default();
                    let decoded_str = String::from_utf8_lossy(&decoded_bytes);
                    let biz: Value = serde_json::from_str(&decoded_str).unwrap_or(Value::Null);
                    let Some(rtok) = biz
                        .pointer("/pds_login_result/refreshToken")
                        .and_then(|v| v.as_str())
                    else {
                        return Ok(CloudQrPollResult {
                            status: CloudQrPollStatus::Error,
                            message: "未获取到阿里云盘授权令牌，请重试".into(),
                            credential: None,
                            nickname: None,
                        });
                    };
                    let nick = biz
                        .pointer("/pds_login_result/nickName")
                        .or_else(|| biz.pointer("/pds_login_result/userName"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("阿里云盘用户")
                        .to_string();
                    rt.update_credentials(|c| {
                        c.ali_refresh_token = rtok.to_string();
                        c.ali_nickname = Some(nick.clone());
                    });
                    Ok(CloudQrPollResult {
                        status: CloudQrPollStatus::Confirmed,
                        message: format!("登录成功（{}）", nick),
                        credential: Some(rtok.to_string()),
                        nickname: Some(nick),
                    })
                }
                _ => Ok(CloudQrPollResult {
                    status: CloudQrPollStatus::Pending,
                    message: "请使用阿里云盘 App 扫码登录".into(),
                    credential: None,
                    nickname: None,
                }),
            }
        }
        _ => Ok(CloudQrPollResult {
            status: CloudQrPollStatus::Error,
            message: "该网盘不支持二维码登录".into(),
            credential: None,
            nickname: None,
        }),
    }
}

pub async fn login_pan123_password(
    rt: &NetdiskRuntime,
    passport: &str,
    password: &str,
) -> AuvResult<String> {
    let user = passport.trim();
    let pass = password.trim();
    if user.is_empty() || pass.is_empty() {
        return Err(AuvError::Parse("请输入 123 云盘账号与密码".into()));
    }
    let payload = if user.contains('@') {
        json!({ "mail": user, "password": pass, "type": 2 })
    } else {
        json!({ "passport": user, "password": pass, "remember": true })
    };
    let mut req = HttpRequest::post_json(PAN123_LOGIN_API, payload.to_string());
    req.ua = Some(BROWSER_HTML_UA.to_string());
    req.origin = Some("https://www.123pan.com".to_string());
    req.referer = Some("https://www.123pan.com/".to_string());
    let res = rt.transport.send(req).await?;
    let val: Value = res.json().unwrap_or(Value::Null);
    let token = val
        .pointer("/data/token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| {
            AuvError::Other(
                val.get("message")
                    .and_then(|v| v.as_str())
                    .unwrap_or("123 云盘登录失败，请核对账号密码")
                    .to_string(),
            )
        })?;
    let nick = val
        .pointer("/data/nickname")
        .and_then(|v| v.as_str())
        .unwrap_or(user)
        .to_string();
    rt.update_credentials(|c| {
        c.pan123_token = token.to_string();
        c.pan123_nickname = Some(nick.clone());
    });
    Ok(nick)
}
