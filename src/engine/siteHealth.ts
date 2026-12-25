import type { TvBoxSite } from '../types/tvbox';

export const SITE_HEALTH_STORAGE_KEY = 'tvbox.site_health.v1';
export const SITE_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
export const SITE_FAILURE_THRESHOLD = 2;
const DEFAULT_INITIAL_SCORE = 78;

export interface SiteHealthRecord {
  score: number; // 0..100 integer
  avgLatencyMs: number;
  consecutiveFailures: number;
  cooldownUntil: number;
  alive: boolean;
  updatedAt: number;
  lastError?: string;
}

export interface SyncedSiteHealth {
  score: number;
  avgLatencyMs: number;
  cooldownUntil: number;
  updatedAt: number;
}

function clampScore(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_INITIAL_SCORE;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function readLedger(): Record<string, SiteHealthRecord> {
  try {
    const raw = localStorage.getItem(SITE_HEALTH_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SiteHealthRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLedger(ledger: Record<string, SiteHealthRecord>): void {
  try {
    localStorage.setItem(SITE_HEALTH_STORAGE_KEY, JSON.stringify(ledger));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tvbox-site-health-updated'));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function computeLatencyTargetScore(latencyMs: number): number {
  if (latencyMs <= 350) return 96;
  if (latencyMs <= 800) return 90;
  if (latencyMs <= 1600) return 82;
  if (latencyMs <= 2800) return 72;
  if (latencyMs <= 4500) return 62;
  return 52;
}

export function getSiteHealthLedger(): Record<string, SiteHealthRecord> {
  return readLedger();
}

export function getSiteHealth(siteKey: string, now = Date.now()): SiteHealthRecord | null {
  if (!siteKey) return null;
  const ledger = readLedger();
  const rec = ledger[siteKey];
  if (!rec) return null;
  if (rec.cooldownUntil > 0 && now >= rec.cooldownUntil) {
    // Cooldown expired naturally -> allow tentative probe again
    return {
      ...rec,
      cooldownUntil: 0,
      alive: true,
      score: Math.max(rec.score, 45),
    };
  }
  return rec;
}

export function isSiteInCooldown(siteKey: string, now = Date.now()): boolean {
  if (!siteKey || siteKey === '__douban_home__') return false;
  const ledger = readLedger();
  const rec = ledger[siteKey];
  if (!rec) return false;
  return rec.cooldownUntil > now;
}

export function getSiteEffectiveScore(siteKey: string, now = Date.now()): number {
  const rec = getSiteHealth(siteKey, now);
  if (!rec) return DEFAULT_INITIAL_SCORE;
  if (rec.cooldownUntil > now) return 0;
  return clampScore(rec.score);
}

/**
 * Records a successful site request along with elapsed latency in milliseconds.
 * Clears any failure streak / circuit-breaker cooldown.
 */
export function recordSiteRequestSuccess(
  siteKey: string,
  latencyMs: number,
  now = Date.now()
): SiteHealthRecord {
  const cleanLatency = Math.max(1, Math.round(Number.isFinite(latencyMs) ? latencyMs : 500));
  const ledger = readLedger();
  const prev = ledger[siteKey];
  const avgLatencyMs = prev?.avgLatencyMs
    ? Math.round(prev.avgLatencyMs * 0.65 + cleanLatency * 0.35)
    : cleanLatency;
  const targetScore = computeLatencyTargetScore(avgLatencyMs);
  const nextScore = prev
    ? clampScore(Math.max(prev.score, 55) * 0.4 + targetScore * 0.6)
    : clampScore(targetScore);

  const updated: SiteHealthRecord = {
    score: nextScore,
    avgLatencyMs,
    consecutiveFailures: 0,
    cooldownUntil: 0,
    alive: true,
    updatedAt: Math.round(now),
  };
  ledger[siteKey] = updated;
  writeLedger(ledger);
  return updated;
}

/**
 * Records a failed, timed-out, or disguised-empty site request.
 * Two consecutive failures trigger a 24-hour circuit breaker cooldown in localStorage.
 */
export function recordSiteRequestFailure(
  siteKey: string,
  reason = 'request_failed',
  now = Date.now()
): SiteHealthRecord {
  const ledger = readLedger();
  const prev = ledger[siteKey];
  const consecutiveFailures = (prev?.consecutiveFailures || 0) + 1;
  const tripped = consecutiveFailures >= SITE_FAILURE_THRESHOLD;
  const prevScore = prev ? prev.score : DEFAULT_INITIAL_SCORE;
  const nextScore = tripped ? Math.min(10, clampScore(prevScore - 45)) : clampScore(prevScore - 28);

  const updated: SiteHealthRecord = {
    score: nextScore,
    avgLatencyMs: prev?.avgLatencyMs || 5000,
    consecutiveFailures,
    cooldownUntil: tripped ? Math.round(now + SITE_COOLDOWN_MS) : prev?.cooldownUntil || 0,
    alive: !tripped,
    updatedAt: Math.round(now),
    lastError: reason,
  };
  ledger[siteKey] = updated;
  writeLedger(ledger);
  return updated;
}

/**
 * Incorporates real stream throughput results from DetailModalView 128KB micro-probing
 * back into the site's health score without falsely tripping the API circuit breaker on a single bad video link.
 */
export function recordSiteStreamProbeFeedback(
  siteKey: string,
  speedKbps: number,
  alive: boolean,
  ttfbMs = 0,
  now = Date.now()
): void {
  if (!siteKey) return;
  const ledger = readLedger();
  const prev = ledger[siteKey];
  const baseScore = prev ? prev.score : DEFAULT_INITIAL_SCORE;

  let nextScore = baseScore;
  if (alive && speedKbps > 0) {
    const bonus = speedKbps >= 3072 ? 12 : speedKbps >= 1024 ? 8 : 4;
    nextScore = clampScore(Math.max(baseScore, 60) + bonus);
  } else {
    nextScore = clampScore(Math.max(20, baseScore - 12));
  }

  const cleanTtfb = ttfbMs > 0 ? Math.round(ttfbMs) : prev?.avgLatencyMs || 1200;
  ledger[siteKey] = {
    score: nextScore,
    avgLatencyMs: prev?.avgLatencyMs
      ? Math.round(prev.avgLatencyMs * 0.75 + cleanTtfb * 0.25)
      : cleanTtfb,
    consecutiveFailures: alive ? 0 : prev?.consecutiveFailures || 0,
    cooldownUntil: alive ? 0 : prev?.cooldownUntil || 0,
    alive: alive ? true : prev?.alive ?? true,
    updatedAt: Math.round(now),
  };
  writeLedger(ledger);
}

/**
 * Detects disguised empty home payloads (e.g. dead/parked CMS domain returning 200 with zero categories & zero items).
 */
export function isDisguisedEmptyHomePayload(payload: {
  categories?: unknown[];
  recommend?: unknown[];
} | null | undefined): boolean {
  if (!payload) return true;
  const catLen = Array.isArray(payload.categories) ? payload.categories.length : 0;
  const recLen = Array.isArray(payload.recommend) ? payload.recommend.length : 0;
  return catLen === 0 && recLen === 0;
}

/**
 * Resets circuit breakers (all sites when `siteKey` is omitted, or a single site).
 */
export function resetSiteCircuitBreakers(siteKey?: string, now = Date.now()): void {
  const ledger = readLedger();
  if (siteKey) {
    if (ledger[siteKey]) {
      ledger[siteKey] = {
        ...ledger[siteKey],
        score: DEFAULT_INITIAL_SCORE,
        consecutiveFailures: 0,
        cooldownUntil: 0,
        alive: true,
        updatedAt: Math.round(now),
        lastError: undefined,
      };
      writeLedger(ledger);
    }
    return;
  }

  for (const key of Object.keys(ledger)) {
    if (ledger[key].cooldownUntil > 0 || !ledger[key].alive || ledger[key].consecutiveFailures > 0) {
      ledger[key] = {
        ...ledger[key],
        score: Math.max(ledger[key].score, DEFAULT_INITIAL_SCORE),
        consecutiveFailures: 0,
        cooldownUntil: 0,
        alive: true,
        updatedAt: Math.round(now),
        lastError: undefined,
      };
    }
  }
  writeLedger(ledger);
}

export function exportSyncedSiteHealth(): Record<string, SyncedSiteHealth> {
  const ledger = readLedger();
  const out: Record<string, SyncedSiteHealth> = {};
  for (const [key, rec] of Object.entries(ledger)) {
    if (!key) continue;
    out[key] = {
      score: clampScore(rec.score),
      avgLatencyMs: Math.max(0, Math.round(rec.avgLatencyMs || 0)),
      cooldownUntil: Math.max(0, Math.round(rec.cooldownUntil || 0)),
      updatedAt: Math.max(0, Math.round(rec.updatedAt || 0)),
    };
  }
  return out;
}

/**
 * Absorbs `siteHealth` records synced from Desktop/Android clients (or another browser)
 * using last-write-wins per `siteKey`.
 */
export function mergeSyncedSiteHealth(
  remoteMap: Record<string, SyncedSiteHealth> | undefined | null,
  now = Date.now()
): Record<string, SyncedSiteHealth> {
  if (!remoteMap || typeof remoteMap !== 'object') {
    return exportSyncedSiteHealth();
  }
  const ledger = readLedger();
  let changed = false;

  for (const [key, remote] of Object.entries(remoteMap)) {
    if (!key || !remote || typeof remote !== 'object') continue;
    const remoteUpdated = Math.max(0, Math.round(Number(remote.updatedAt) || 0));
    const local = ledger[key];
    if (!local || remoteUpdated > (local.updatedAt || 0)) {
      const cooldownUntil = Math.max(0, Math.round(Number(remote.cooldownUntil) || 0));
      const inCooldown = cooldownUntil > now;
      ledger[key] = {
        score: clampScore(Number(remote.score)),
        avgLatencyMs: Math.max(0, Math.round(Number(remote.avgLatencyMs) || 0)),
        consecutiveFailures: inCooldown ? SITE_FAILURE_THRESHOLD : 0,
        cooldownUntil,
        alive: !inCooldown,
        updatedAt: remoteUpdated,
      };
      changed = true;
    }
  }

  if (changed) {
    writeLedger(ledger);
  }
  return exportSyncedSiteHealth();
}

/**
 * Splits sites into healthy active sites (sorted by health score & latency while preserving relative stability
 * for untested sites) and 24h circuit-broken dead sites.
 */
export function partitionSitesByHealth<T extends TvBoxSite>(
  sites: T[],
  now = Date.now()
): { healthySites: T[]; cooledDownSites: T[] } {
  const ledger = readLedger();
  const healthyWithMeta: Array<{ site: T; score: number; latency: number; idx: number }> = [];
  const cooledDownSites: T[] = [];

  for (let idx = 0; idx < sites.length; idx++) {
    const site = sites[idx];
    const rec = ledger[site.key];
    if (rec && rec.cooldownUntil > now && site.key !== '__douban_home__') {
      cooledDownSites.push(site);
      continue;
    }
    const score = rec ? clampScore(rec.score) : DEFAULT_INITIAL_SCORE;
    const latency = rec?.avgLatencyMs || 1200;
    healthyWithMeta.push({ site, score, latency, idx });
  }

  healthyWithMeta.sort((a, b) => {
    // Group into 8-point score buckets so tested high-performing sites bubble up without thrashing untested peers
    const bucketDiff = Math.floor(b.score / 8) - Math.floor(a.score / 8);
    if (bucketDiff !== 0) return bucketDiff;
    if (Math.abs(a.latency - b.latency) > 400) return a.latency - b.latency;
    return a.idx - b.idx;
  });

  return {
    healthySites: healthyWithMeta.map((x) => x.site),
    cooledDownSites,
  };
}
