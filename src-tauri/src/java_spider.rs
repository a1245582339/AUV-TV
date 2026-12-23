use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaSpiderStatus {
    pub available: bool,
    pub running: bool,
    pub bundled_jre: bool,
    pub java_path: String,
    pub jar_path: String,
    pub port: u16,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaSpiderInvokeRequest {
    pub jar_url: String,
    pub api: String,
    pub action: String,
    #[serde(default)]
    pub ext: serde_json::Value,
    #[serde(default)]
    pub tid: Option<String>,
    #[serde(default)]
    pub page: Option<String>,
    #[serde(default)]
    pub filter: Option<bool>,
    #[serde(default)]
    pub extend: Option<serde_json::Value>,
    #[serde(default)]
    pub keyword: Option<String>,
    #[serde(default)]
    pub quick: Option<bool>,
    #[serde(default)]
    pub ids: Option<Vec<String>>,
    #[serde(default)]
    pub flag: Option<String>,
    #[serde(default)]
    pub play_id: Option<String>,
    #[serde(default)]
    pub vip_flags: Option<Vec<String>>,
}

struct RunningSidecar {
    child: Child,
    _stdin: ChildStdin,
    port: u16,
    token: String,
    java_path: PathBuf,
    jar_path: PathBuf,
    bundled_jre: bool,
}

#[derive(Clone, Default)]
pub struct JavaSpiderState {
    inner: Arc<Mutex<Option<RunningSidecar>>>,
    last_error: Arc<Mutex<Option<String>>>,
}

impl Drop for RunningSidecar {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn java_exe_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "java.exe"
    } else {
        "java"
    }
}

fn generate_session_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos ^ (pid.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    format!("{:032x}", mixed)
}

fn probe_java_in_path() -> Option<PathBuf> {
    if let Ok(java_home) = std::env::var("JAVA_HOME") {
        let cand = PathBuf::from(java_home).join("bin").join(java_exe_name());
        if cand.is_file() {
            return Some(cand);
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(java_exe_name());
            if cand.is_file() {
                return Some(cand);
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        for cand in [
            "/opt/homebrew/opt/openjdk@17/bin/java",
            "/opt/homebrew/opt/openjdk/bin/java",
            "/usr/local/opt/openjdk@17/bin/java",
            "/usr/bin/java",
        ] {
            let p = PathBuf::from(cand);
            if p.is_file() {
                return Some(p);
            }
        }
    }

    None
}

fn resolve_runtime_paths(app: &tauri::AppHandle) -> (Option<(PathBuf, bool)>, Option<PathBuf>) {
    let mut resource_roots: Vec<PathBuf> = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        resource_roots.push(res_dir.join("java-spider"));
        resource_roots.push(res_dir.join("vendor").join("java-spider"));
    }

    // Dev workspace fallback paths
    if let Ok(cwd) = std::env::current_dir() {
        resource_roots.push(cwd.join("src-tauri").join("vendor").join("java-spider"));
        resource_roots.push(cwd.join("vendor").join("java-spider"));
    }
    let manifest_vendor = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("vendor")
        .join("java-spider");
    resource_roots.push(manifest_vendor);

    let jar_path = resource_roots
        .iter()
        .map(|root| root.join("auv-spider-runtime.jar"))
        .find(|p| p.is_file());

    let bundled_jre = resource_roots
        .iter()
        .map(|root| root.join("jre").join("bin").join(java_exe_name()))
        .find(|p| p.is_file());

    let java_bin = if let Some(jre_java) = bundled_jre {
        Some((jre_java, true))
    } else {
        probe_java_in_path().map(|p| (p, false))
    };

    (java_bin, jar_path)
}

impl JavaSpiderState {
    pub fn status(&self, app: &tauri::AppHandle) -> JavaSpiderStatus {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut proc) = *guard {
            if matches!(proc.child.try_wait(), Ok(Some(_))) {
                *guard = None;
            }
        }

        if let Some(ref proc) = *guard {
            return JavaSpiderStatus {
                available: true,
                running: true,
                bundled_jre: proc.bundled_jre,
                java_path: proc.java_path.to_string_lossy().into_owned(),
                jar_path: proc.jar_path.to_string_lossy().into_owned(),
                port: proc.port,
                error: None,
            };
        }

        let (java_opt, jar_opt) = resolve_runtime_paths(app);
        let last_err = self
            .last_error
            .lock()
            .ok()
            .and_then(|g| g.clone());

        JavaSpiderStatus {
            available: java_opt.is_some() && jar_opt.is_some(),
            running: false,
            bundled_jre: java_opt.as_ref().map(|(_, b)| *b).unwrap_or(false),
            java_path: java_opt
                .as_ref()
                .map(|(p, _)| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            jar_path: jar_opt
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            port: 0,
            error: last_err,
        }
    }

    fn ensure_running(&self, app: &tauri::AppHandle) -> Result<(u16, String), String> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(ref mut proc) = *guard {
            if matches!(proc.child.try_wait(), Ok(None)) {
                return Ok((proc.port, proc.token.clone()));
            }
            *guard = None;
        }

        let (java_opt, jar_opt) = resolve_runtime_paths(app);
        let (java_path, bundled_jre) = java_opt
            .ok_or_else(|| "未检测到内置或系统 Java 17 运行时".to_string())?;
        let jar_path = jar_opt
            .ok_or_else(|| "未找到 auv-spider-runtime.jar 爬虫运行时".to_string())?;

        let cache_dir = app
            .path()
            .app_cache_dir()
            .or_else(|_| app.path().app_data_dir())
            .unwrap_or_else(|_| std::env::temp_dir().join("auv-tv"))
            .join("java-spider-cache");
        let _ = std::fs::create_dir_all(&cache_dir);

        let token = generate_session_token();
        let mut cmd = Command::new(&java_path);
        cmd.arg("-Xmx256m")
            .arg("-Dfile.encoding=UTF-8")
            .arg("-jar")
            .arg(&jar_path)
            .arg("--cache-dir")
            .arg(&cache_dir)
            .arg("--token")
            .arg(&token)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            let msg = format!("启动 Java 爬虫引擎失败: {}", e);
            if let Ok(mut err_g) = self.last_error.lock() {
                *err_g = Some(msg.clone());
            }
            msg
        })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法接管 Java 爬虫进程 stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "无法读取 Java 爬虫进程 stdout".to_string())?;

        let (tx, rx) = std::sync::mpsc::channel::<Result<u16, String>>();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            let mut ready_sent = false;
            for line in reader.lines().map_while(Result::ok) {
                if !ready_sent {
                    if let Some(rest) = line.strip_prefix("AUV_JAVA_SPIDER_READY port=") {
                        if let Ok(port) = rest.trim().parse::<u16>() {
                            let _ = tx.send(Ok(port));
                            ready_sent = true;
                        }
                    }
                }
            }
            if !ready_sent {
                let _ = tx.send(Err("Java 爬虫进程在就绪前意外退出".to_string()));
            }
        });

        let port = rx
            .recv_timeout(Duration::from_secs(12))
            .map_err(|_| "Java 爬虫引擎启动超时（12s）".to_string())?
            .map_err(|e| {
                let _ = child.kill();
                let _ = child.wait();
                if let Ok(mut err_g) = self.last_error.lock() {
                    *err_g = Some(e.clone());
                }
                e
            })?;

        if let Ok(mut err_g) = self.last_error.lock() {
            *err_g = None;
        }

        *guard = Some(RunningSidecar {
            child,
            _stdin: stdin,
            port,
            token: token.clone(),
            java_path,
            jar_path,
            bundled_jre,
        });

        Ok((port, token))
    }

    pub async fn invoke(
        &self,
        app: &tauri::AppHandle,
        req: JavaSpiderInvokeRequest,
    ) -> Result<String, String> {
        let state_clone = self.clone();
        let app_clone = app.clone();
        let (port, token) = tokio::task::spawn_blocking(move || state_clone.ensure_running(&app_clone))
            .await
            .map_err(|e| format!("调度 Java 爬虫引擎失败: {}", e))??;

        let url = format!("http://127.0.0.1:{}/api/invoke", port);
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(18))
            .no_proxy()
            .build()
            .map_err(|e| format!("创建本地 HTTP 客户端失败: {}", e))?;

        let body_json = serde_json::to_string(&req)
            .map_err(|e| format!("序列化 Java 爬虫请求失败: {}", e))?;

        let resp = client
            .post(&url)
            .header("X-AUV-Spider-Token", token)
            .header("Content-Type", "application/json")
            .body(body_json)
            .send()
            .await
            .map_err(|e| format!("调用 Java 爬虫引擎失败: {}", e))?;

        let status = resp.status();
        let body = resp
            .text()
            .await
            .map_err(|e| format!("读取 Java 爬虫响应失败: {}", e))?;

        if !status.is_success() {
            return Err(format!("Java 爬虫引擎返回 HTTP {}: {}", status.as_u16(), body));
        }

        Ok(body)
    }

    pub fn shutdown_cleanly(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            // Dropping RunningSidecar drops ChildStdin and kills+waits the child process
            *guard = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_generate_session_token_is_nonempty_hex() {
        let token = generate_session_token();
        assert_eq!(token.len(), 32);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));
    }

    #[test]
    fn test_invoke_request_camel_case_serialization() {
        let req = JavaSpiderInvokeRequest {
            jar_url: "https://example.com/spider.jar".to_string(),
            api: "csp_GuaZi".to_string(),
            action: "search".to_string(),
            ext: serde_json::json!(""),
            tid: None,
            page: Some("1".to_string()),
            filter: Some(true),
            extend: None,
            keyword: Some("庆余年".to_string()),
            quick: Some(false),
            ids: None,
            flag: None,
            play_id: Some("ep1".to_string()),
            vip_flags: None,
        };
        let v = serde_json::to_value(&req).unwrap();
        assert_eq!(v["jarUrl"], "https://example.com/spider.jar");
        assert_eq!(v["playId"], "ep1");
        assert_eq!(v["keyword"], "庆余年");
    }
}
