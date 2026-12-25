use crate::host::SecretStore;
use crate::model::{SiteCapability, TvBoxSite};
use crate::sync::SyncedSiteHealth;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CIRCUIT_BREAKER_COOLDOWN_MS: i64 = 86_400_000; // 24 hours
pub const CONSECUTIVE_FAILURE_THRESHOLD: u8 = 2;
pub const DEFAULT_UNTESTED_SITE_SCORE: u8 = 60;
const HEALTH_LEDGER_STORE_KEY: &str = "auv_site_health_ledger_v1";

pub fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteHealthRecord {
    #[serde(default)]
    pub site_key: String,
    #[serde(default)]
    pub score: u8, // 0..=100
    #[serde(default)]
    pub avg_latency_ms: u32,
    #[serde(default)]
    pub consecutive_failures: u8,
    #[serde(default)]
    pub cooldown_until_ms: i64,
    #[serde(default)]
    pub alive: bool,
    #[serde(default)]
    pub updated_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

impl Default for SiteHealthRecord {
    fn default() -> Self {
        Self {
            site_key: String::new(),
            score: DEFAULT_UNTESTED_SITE_SCORE,
            avg_latency_ms: 0,
            consecutive_failures: 0,
            cooldown_until_ms: 0,
            alive: true,
            updated_at_ms: 0,
            last_error: None,
        }
    }
}

impl SiteHealthRecord {
    pub fn is_in_cooldown(&self, now_ms: i64) -> bool {
        self.cooldown_until_ms > now_ms
    }

    /// Returns true if the site should be skipped by default in site lists and aggregate search.
    /// Once a 24h circuit-breaker cooldown expires (`now_ms >= cooldown_until_ms`), the site is
    /// allowed to be tried again.
    pub fn should_skip_by_default(&self, now_ms: i64) -> bool {
        if self.cooldown_until_ms > 0 {
            self.cooldown_until_ms > now_ms
        } else {
            !self.alive
                && self.updated_at_ms > 0
                && (now_ms.saturating_sub(self.updated_at_ms) < CIRCUIT_BREAKER_COOLDOWN_MS)
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteHealthLedger {
    #[serde(default)]
    pub records: HashMap<String, SiteHealthRecord>,
    #[serde(default)]
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteProbeOutcome {
    pub site_key: String,
    pub site_name: String,
    pub alive: bool,
    pub latency_ms: u32,
    pub score: u8,
    pub consecutive_failures: u8,
    pub cooldown_until_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteWithHealth {
    pub site: TvBoxSite,
    pub alive: bool,
    pub in_cooldown: bool,
    pub score: u8,
    pub avg_latency_ms: u32,
    pub consecutive_failures: u8,
    pub cooldown_until_ms: i64,
}

fn score_from_latency_ms(latency_ms: u32) -> u8 {
    match latency_ms {
        0..=250 => 98,
        251..=500 => 92,
        501..=900 => 85,
        901..=1500 => 76,
        1501..=2300 => 66,
        2301..=3000 => 58,
        _ => 50,
    }
}

fn score_from_stream_speed_kbps(speed_kbps: u32) -> u8 {
    match speed_kbps {
        4096..=u32::MAX => 99,
        2048..=4095 => 93,
        1024..=2047 => 86,
        512..=1023 => 78,
        200..=511 => 68,
        1..=199 => 56,
        0 => 0,
    }
}

impl SiteHealthLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, site_key: &str) -> Option<&SiteHealthRecord> {
        self.records.get(site_key)
    }

    pub fn is_in_cooldown(&self, site_key: &str, now_ms: i64) -> bool {
        self.records
            .get(site_key)
            .map(|r| r.is_in_cooldown(now_ms))
            .unwrap_or(false)
    }

    pub fn should_skip_by_default(&self, site_key: &str, now_ms: i64) -> bool {
        self.records
            .get(site_key)
            .map(|r| r.should_skip_by_default(now_ms))
            .unwrap_or(false)
    }

    pub fn record_site_success(
        &mut self,
        site_key: &str,
        latency_ms: u32,
        now_ms: i64,
    ) -> SiteHealthRecord {
        let clamped_lat = latency_ms.max(1);
        let target_score = score_from_latency_ms(clamped_lat);
        let prev = self.records.get(site_key);
        let avg_latency_ms = match prev {
            Some(p) if p.avg_latency_ms > 0 => {
                ((p.avg_latency_ms as u64 * 3 + clamped_lat as u64) / 4).max(1) as u32
            }
            _ => clamped_lat,
        };
        let score = match prev {
            Some(p) if p.alive && p.score > 0 => {
                ((p.score as u16 + target_score as u16 * 2) / 3).min(100) as u8
            }
            _ => target_score,
        };
        let rec = SiteHealthRecord {
            site_key: site_key.to_string(),
            score,
            avg_latency_ms,
            consecutive_failures: 0,
            cooldown_until_ms: 0,
            alive: true,
            updated_at_ms: now_ms,
            last_error: None,
        };
        self.records.insert(site_key.to_string(), rec.clone());
        self.updated_at_ms = now_ms;
        rec
    }

    pub fn record_site_failure(
        &mut self,
        site_key: &str,
        error: impl Into<String>,
        now_ms: i64,
    ) -> SiteHealthRecord {
        let err_msg = error.into();
        let prev_failures = self
            .records
            .get(site_key)
            .map(|r| {
                // If previous cooldown had already expired before this attempt, count from 1
                if r.cooldown_until_ms > 0 && r.cooldown_until_ms <= now_ms {
                    0
                } else {
                    r.consecutive_failures
                }
            })
            .unwrap_or(0);
        let prev_lat = self
            .records
            .get(site_key)
            .map(|r| r.avg_latency_ms)
            .unwrap_or(0);
        let prev_score = self
            .records
            .get(site_key)
            .map(|r| r.score)
            .unwrap_or(DEFAULT_UNTESTED_SITE_SCORE);

        let consecutive_failures = prev_failures.saturating_add(1);
        let (cooldown_until_ms, score) = if consecutive_failures >= CONSECUTIVE_FAILURE_THRESHOLD {
            (now_ms + CIRCUIT_BREAKER_COOLDOWN_MS, 0)
        } else {
            (0, (prev_score / 3).min(25))
        };

        let rec = SiteHealthRecord {
            site_key: site_key.to_string(),
            score,
            avg_latency_ms: prev_lat,
            consecutive_failures,
            cooldown_until_ms,
            alive: false,
            updated_at_ms: now_ms,
            last_error: if err_msg.is_empty() {
                None
            } else {
                Some(err_msg)
            },
        };
        self.records.insert(site_key.to_string(), rec.clone());
        self.updated_at_ms = now_ms;
        rec
    }

    /// Updates site health score based on a Stage-2 stream segment speed probe.
    pub fn record_stream_probe(
        &mut self,
        site_key: &str,
        alive: bool,
        ttfb_ms: u32,
        speed_kbps: u32,
        now_ms: i64,
    ) -> SiteHealthRecord {
        if site_key.trim().is_empty() {
            return SiteHealthRecord::default();
        }
        if alive && speed_kbps > 0 {
            let speed_score = score_from_stream_speed_kbps(speed_kbps);
            let prev = self.records.get(site_key);
            let avg_latency_ms = match (prev, ttfb_ms) {
                (Some(p), t) if p.avg_latency_ms > 0 && t > 0 => {
                    ((p.avg_latency_ms as u64 * 2 + t as u64) / 3).max(1) as u32
                }
                (_, t) if t > 0 => t,
                (Some(p), _) => p.avg_latency_ms,
                _ => 0,
            };
            let score = match prev {
                Some(p) if p.alive && p.score > 0 => {
                    ((p.score as u16 + speed_score as u16 * 2) / 3).min(100) as u8
                }
                _ => speed_score,
            };
            let rec = SiteHealthRecord {
                site_key: site_key.to_string(),
                score,
                avg_latency_ms,
                consecutive_failures: 0,
                cooldown_until_ms: 0,
                alive: true,
                updated_at_ms: now_ms,
                last_error: None,
            };
            self.records.insert(site_key.to_string(), rec.clone());
            self.updated_at_ms = now_ms;
            rec
        } else {
            let prev = self.records.get(site_key).cloned().unwrap_or_else(|| {
                SiteHealthRecord {
                    site_key: site_key.to_string(),
                    ..Default::default()
                }
            });
            let penalized_score = prev.score.saturating_sub(18).max(if prev.is_in_cooldown(now_ms) {
                0
            } else {
                8
            });
            let rec = SiteHealthRecord {
                site_key: site_key.to_string(),
                score: penalized_score,
                avg_latency_ms: prev.avg_latency_ms,
                consecutive_failures: prev.consecutive_failures,
                cooldown_until_ms: prev.cooldown_until_ms,
                alive: prev.alive && !prev.is_in_cooldown(now_ms),
                updated_at_ms: now_ms,
                last_error: Some("播放流测速不可用".to_string()),
            };
            self.records.insert(site_key.to_string(), rec.clone());
            self.updated_at_ms = now_ms;
            rec
        }
    }

    pub fn reset(&mut self, site_key: Option<&str>, now_ms: i64) {
        match site_key {
            Some(k) if !k.trim().is_empty() => {
                self.records.remove(k.trim());
            }
            _ => {
                self.records.clear();
            }
        }
        self.updated_at_ms = now_ms;
    }

    /// Exports non-decorative sites sorted by health score descending, then average latency ascending.
    /// When `include_dead` is false, dead / circuit-broken sites are filtered out.
    pub fn rank_sites(
        &self,
        sites: &[TvBoxSite],
        include_dead: bool,
        now_ms: i64,
    ) -> Vec<SiteWithHealth> {
        let mut indexed: Vec<(usize, SiteWithHealth)> = Vec::new();
        for (idx, site) in sites.iter().enumerate() {
            if matches!(
                site.capability,
                Some(SiteCapability::Config) | Some(SiteCapability::Notice)
            ) {
                continue;
            }
            let (alive, in_cooldown, score, avg_latency_ms, consecutive_failures, cooldown_until_ms, skip) =
                if let Some(rec) = self.records.get(&site.key) {
                    let cooling = rec.is_in_cooldown(now_ms);
                    let skip = rec.should_skip_by_default(now_ms);
                    let effective_alive = !skip;
                    let effective_score = if skip {
                        rec.score.min(15)
                    } else if rec.cooldown_until_ms > 0 && rec.cooldown_until_ms <= now_ms {
                        // Cooldown expired: give neutral recovery score
                        DEFAULT_UNTESTED_SITE_SCORE.saturating_sub(10)
                    } else {
                        rec.score
                    };
                    (
                        effective_alive,
                        cooling,
                        effective_score,
                        rec.avg_latency_ms,
                        rec.consecutive_failures,
                        rec.cooldown_until_ms,
                        skip,
                    )
                } else {
                    (
                        true,
                        false,
                        DEFAULT_UNTESTED_SITE_SCORE,
                        0,
                        0,
                        0,
                        false,
                    )
                };

            if !include_dead && skip {
                continue;
            }

            indexed.push((
                idx,
                SiteWithHealth {
                    site: site.clone(),
                    alive,
                    in_cooldown,
                    score,
                    avg_latency_ms,
                    consecutive_failures,
                    cooldown_until_ms,
                },
            ));
        }

        indexed.sort_by(|(idx_a, a), (idx_b, b)| {
            b.alive
                .cmp(&a.alive)
                .then_with(|| b.score.cmp(&a.score))
                .then_with(|| {
                    let lat_a = if a.avg_latency_ms == 0 {
                        1_500
                    } else {
                        a.avg_latency_ms
                    };
                    let lat_b = if b.avg_latency_ms == 0 {
                        1_500
                    } else {
                        b.avg_latency_ms
                    };
                    lat_a.cmp(&lat_b)
                })
                .then_with(|| idx_a.cmp(idx_b))
        });

        indexed.into_iter().map(|(_, item)| item).collect()
    }

    pub fn to_synced_map(&self) -> HashMap<String, SyncedSiteHealth> {
        self.records
            .iter()
            .map(|(k, r)| {
                (
                    k.clone(),
                    SyncedSiteHealth {
                        score: r.score,
                        avg_latency_ms: r.avg_latency_ms,
                        cooldown_until: r.cooldown_until_ms,
                        updated_at: r.updated_at_ms,
                    },
                )
            })
            .collect()
    }

    pub fn absorb_synced_map(&mut self, incoming: &HashMap<String, SyncedSiteHealth>, now_ms: i64) {
        let mut changed = false;
        for (site_key, s) in incoming {
            if site_key.trim().is_empty() {
                continue;
            }
            let should_take = match self.records.get(site_key) {
                Some(existing) => s.updated_at > existing.updated_at_ms,
                None => true,
            };
            if should_take {
                let in_cooldown = s.cooldown_until > now_ms;
                let alive = !in_cooldown && s.score > 0;
                self.records.insert(
                    site_key.clone(),
                    SiteHealthRecord {
                        site_key: site_key.clone(),
                        score: s.score.min(100),
                        avg_latency_ms: s.avg_latency_ms,
                        consecutive_failures: if in_cooldown {
                            CONSECUTIVE_FAILURE_THRESHOLD
                        } else {
                            0
                        },
                        cooldown_until_ms: s.cooldown_until,
                        alive,
                        updated_at_ms: s.updated_at,
                        last_error: None,
                    },
                );
                changed = true;
            }
        }
        if changed {
            self.updated_at_ms = self.updated_at_ms.max(now_ms);
        }
    }
}

pub fn load_health_ledger(store: &dyn SecretStore) -> SiteHealthLedger {
    store
        .get_string(HEALTH_LEDGER_STORE_KEY.to_string())
        .and_then(|raw| serde_json::from_str::<SiteHealthLedger>(&raw).ok())
        .map(|mut ledger| {
            for (k, v) in ledger.records.iter_mut() {
                if v.site_key.is_empty() {
                    v.site_key = k.clone();
                }
            }
            ledger
        })
        .unwrap_or_default()
}

pub fn save_health_ledger(store: &dyn SecretStore, ledger: &SiteHealthLedger) {
    if let Ok(raw) = serde_json::to_string(ledger) {
        store.set_string(HEALTH_LEDGER_STORE_KEY.to_string(), raw);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_two_consecutive_failures_trigger_24h_circuit_breaker_and_recovery() {
        let mut ledger = SiteHealthLedger::new();
        let now = 1_700_000_000_000i64;

        // 1st failure: not yet in 24h cooldown
        let r1 = ledger.record_site_failure("bad_site", "timeout", now);
        assert!(!r1.alive);
        assert_eq!(r1.consecutive_failures, 1);
        assert_eq!(r1.cooldown_until_ms, 0);
        assert!(!ledger.is_in_cooldown("bad_site", now));

        // 2nd consecutive failure: triggers 24h cooldown!
        let r2 = ledger.record_site_failure("bad_site", "HTTP 502", now + 1_000);
        assert!(!r2.alive);
        assert_eq!(r2.consecutive_failures, 2);
        assert_eq!(r2.score, 0);
        assert_eq!(r2.cooldown_until_ms, now + 1_000 + 86_400_000);
        assert!(ledger.is_in_cooldown("bad_site", now + 2_000));
        assert!(ledger.should_skip_by_default("bad_site", now + 2_000));

        // After 24h has elapsed, circuit breaker expires automatically
        let after_24h = now + 1_000 + 86_400_001;
        assert!(!ledger.is_in_cooldown("bad_site", after_24h));
        assert!(!ledger.should_skip_by_default("bad_site", after_24h));

        // Successful probe clears failures & restores high score
        let r3 = ledger.record_site_success("bad_site", 220, after_24h + 500);
        assert!(r3.alive);
        assert_eq!(r3.consecutive_failures, 0);
        assert_eq!(r3.cooldown_until_ms, 0);
        assert!(r3.score >= 90);
    }

    #[test]
    fn test_rank_sites_orders_by_score_and_latency_and_skips_dead() {
        let mut ledger = SiteHealthLedger::new();
        let now = 1_700_000_000_000i64;
        ledger.record_site_success("slow_ok", 1800, now);
        ledger.record_site_success("fast_ok", 180, now);
        ledger.record_site_failure("dead_site", "err1", now);
        ledger.record_site_failure("dead_site", "err2", now);

        let sites = vec![
            TvBoxSite {
                key: "dead_site".into(),
                name: "死源".into(),
                searchable: true,
                ..Default::default()
            },
            TvBoxSite {
                key: "slow_ok".into(),
                name: "慢源".into(),
                searchable: true,
                ..Default::default()
            },
            TvBoxSite {
                key: "untested".into(),
                name: "未测源".into(),
                searchable: true,
                ..Default::default()
            },
            TvBoxSite {
                key: "fast_ok".into(),
                name: "快源".into(),
                searchable: true,
                ..Default::default()
            },
        ];

        let ranked = ledger.rank_sites(&sites, false, now + 100);
        let keys: Vec<&str> = ranked.iter().map(|s| s.site.key.as_str()).collect();
        assert_eq!(keys, vec!["fast_ok", "slow_ok", "untested"]);

        let all = ledger.rank_sites(&sites, true, now + 100);
        assert_eq!(all.len(), 4);
        assert_eq!(all.last().unwrap().site.key, "dead_site");
        assert!(all.last().unwrap().in_cooldown);
    }
}
