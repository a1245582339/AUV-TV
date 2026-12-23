import { isTauriRuntime } from '../transport/proxyClient';
import type { LiveGroup } from '../types/tvbox';

export type CoreEngineMode = 'native-rust' | 'wasm' | 'js-fallback';

export interface UnwrapOutcome {
  kind: 'single' | 'multi';
  layers: string[];
  clean_json: string;
}

export interface PurifiedM3u8 {
  manifest: string;
  removed_segments: number;
  total_segments: number;
  is_live: boolean;
}

interface WasmCoreExports {
  wasm_normalize_url: (raw: string) => string;
  wasm_resolve_relative_url: (baseUrl: string, target: string) => string;
  wasm_unwrap_subscription: (rawBytes: Uint8Array) => string;
  wasm_purify_m3u8: (rawM3u8: string, baseUrl: string, extraAdsJson: string) => string;
  wasm_parse_live: (rawText: string, defaultUa?: string) => string;
  wasm_aes128_cbc_decrypt: (cipherB64: string, key: string, iv: string) => string;
}

declare global {
  interface Window {
    __TVBOX_WASM_ACTIVE__?: boolean;
    __TVBOX_CORE_ENGINE__?: CoreEngineMode;
  }
}

let wasmMod: WasmCoreExports | null = null;
let wasmInitPromise: Promise<WasmCoreExports | null> | null = null;

function isJsdomTestEnv(): boolean {
  if (typeof window === 'undefined') return true;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  return ua.toLowerCase().includes('jsdom');
}

async function invokeNativeCore<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/**
 * Heterogeneous core initialization:
 * - Desktop (Tauri v2): bypasses WebAssembly completely and routes directly to native compiled
 *   Rust `crates/tvbox-core` via Tauri IPC commands.
 * - Web (Cloudflare Pages / browser): dynamically loads and instantiates `tvbox_core_bg.wasm`.
 */
export async function ensureCoreWasm(): Promise<WasmCoreExports | null> {
  if (isTauriRuntime()) {
    if (typeof window !== 'undefined') {
      window.__TVBOX_WASM_ACTIVE__ = false;
      window.__TVBOX_CORE_ENGINE__ = 'native-rust';
    }
    return null;
  }

  if (wasmMod) return wasmMod;
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    try {
      if (isJsdomTestEnv()) {
        if (typeof window !== 'undefined') {
          window.__TVBOX_CORE_ENGINE__ = 'js-fallback';
        }
        return null;
      }
      const [wasmPkg, wasmUrlMod] = await Promise.all([
        import('./pkg/tvbox_core.js'),
        import('./pkg/tvbox_core_bg.wasm?url'),
      ]);
      await wasmPkg.default({ module_or_path: wasmUrlMod.default });
      wasmMod = {
        wasm_normalize_url: wasmPkg.wasm_normalize_url,
        wasm_resolve_relative_url: wasmPkg.wasm_resolve_relative_url,
        wasm_unwrap_subscription: wasmPkg.wasm_unwrap_subscription,
        wasm_purify_m3u8: wasmPkg.wasm_purify_m3u8,
        wasm_parse_live: wasmPkg.wasm_parse_live,
        wasm_aes128_cbc_decrypt: wasmPkg.wasm_aes128_cbc_decrypt,
      };
      window.__TVBOX_WASM_ACTIVE__ = true;
      window.__TVBOX_CORE_ENGINE__ = 'wasm';
      return wasmMod;
    } catch {
      if (typeof window !== 'undefined') {
        window.__TVBOX_WASM_ACTIVE__ = false;
        window.__TVBOX_CORE_ENGINE__ = 'js-fallback';
      }
      return null;
    }
  })();

  return wasmInitPromise;
}

export function getCoreEngineMode(): CoreEngineMode {
  if (isTauriRuntime()) return 'native-rust';
  if (wasmMod !== null) return 'wasm';
  return 'js-fallback';
}

export function isRustWasmActive(): boolean {
  return !isTauriRuntime() && wasmMod !== null;
}

export function isNativeRustCoreActive(): boolean {
  return isTauriRuntime();
}

export function toError(err: unknown, fallback = '操作失败'): Error {
  if (err instanceof Error) return err;
  if (typeof err === 'string' && err.trim()) return new Error(err.trim());
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = String((err as { message?: unknown }).message || '').trim();
    if (msg) return new Error(msg);
  }
  return new Error(fallback);
}

export async function coreNormalizeUrl(raw: string): Promise<string> {
  if (isTauriRuntime()) {
    try {
      return await invokeNativeCore<string>('core_normalize_url', { raw });
    } catch (err) {
      throw toError(err, '无效的 URL');
    }
  }
  const mod = await ensureCoreWasm();
  if (mod) {
    try {
      return mod.wasm_normalize_url(raw);
    } catch (err) {
      throw toError(err, '无效的 URL');
    }
  }
  const cleaned = raw.trim().replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (!cleaned) throw new Error('URL 不能为空');
  const withScheme = cleaned.includes('://') ? cleaned : `http://${cleaned}`;
  return new URL(withScheme).toString();
}

export async function coreResolveRelativeUrl(baseUrl: string, target: string): Promise<string> {
  if (isTauriRuntime()) {
    return invokeNativeCore<string>('core_resolve_relative_url', { baseUrl, target });
  }
  const mod = await ensureCoreWasm();
  if (mod) {
    return mod.wasm_resolve_relative_url(baseUrl, target);
  }
  const trimmed = target.trim();
  if (!trimmed) return '';
  const semi = trimmed.indexOf(';');
  const pathPart = semi >= 0 ? trimmed.slice(0, semi) : trimmed;
  const suffix = semi >= 0 ? trimmed.slice(semi) : '';
  if (pathPart.startsWith('csp_') || pathPart.startsWith('assets:')) return trimmed;
  if (pathPart.includes('://')) return `${new URL(pathPart).toString()}${suffix}`;
  const baseNorm = await coreNormalizeUrl(baseUrl);
  return `${new URL(pathPart, baseNorm).toString()}${suffix}`;
}

export function sanitizeLooseJsonFallback(input: string): string {
  const trimmed = input.replace(/^\uFEFF/, '').trim();
  let noComments = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (inStr) {
      noComments += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      noComments += c;
      continue;
    }
    if (c === '/' && trimmed[i + 1] === '/') {
      i += 2;
      while (i < trimmed.length && trimmed[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && trimmed[i + 1] === '*') {
      i += 2;
      while (i + 1 < trimmed.length && !(trimmed[i] === '*' && trimmed[i + 1] === '/')) i++;
      i += 1;
      continue;
    }
    noComments += c;
  }

  let out = '';
  inStr = false;
  esc = false;
  for (let j = 0; j < noComments.length; j++) {
    const c = noComments[j];
    if (inStr) {
      out += c;
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === ',') {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k])) k++;
      if (noComments[k] === '}' || noComments[k] === ']') continue;
    }
    out += c;
  }
  return out;
}

function decodeBase64Flexible(b64: string): Uint8Array | null {
  try {
    const cleaned = b64.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    const pad = cleaned.length % 4 === 0 ? cleaned : cleaned + '='.repeat(4 - (cleaned.length % 4));
    const bin = atob(pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function looksLikeHtmlDocument(text: string): boolean {
  const lowerHead = text.replace(/^\uFEFF/, '').trimStart().slice(0, 512).toLowerCase();
  return (
    /^<(?:!doctype|html|head|body|script|meta|title|a\s|center)/i.test(lowerHead) ||
    /^<!--[\s\S]*?-->\s*<(?:!doctype|html|head|body|script)/i.test(lowerHead)
  );
}

const HTML_DECOY_ERROR_MSG =
  '上游返回了 HTML 网页而非 TVBox 配置（可能需要 okhttp 请求头或地址已失效）';

function enrichUnwrapError(err: unknown, rawBytes: Uint8Array): Error {
  const errObj = toError(err, '订阅配置解析失败');
  if (!/HTML\s*网页/i.test(errObj.message) && rawBytes.length > 0) {
    const preview = new TextDecoder('utf-8', { fatal: false }).decode(
      rawBytes.subarray(0, Math.min(rawBytes.length, 1024))
    );
    if (looksLikeHtmlDocument(preview)) {
      return new Error(HTML_DECOY_ERROR_MSG);
    }
  }
  return errObj;
}

export async function coreUnwrapSubscription(rawBytes: Uint8Array): Promise<UnwrapOutcome> {
  if (isTauriRuntime()) {
    try {
      const jsonStr = await invokeNativeCore<string>('core_unwrap_subscription', {
        rawBytes: Array.from(rawBytes),
      });
      return JSON.parse(jsonStr) as UnwrapOutcome;
    } catch (err) {
      throw enrichUnwrapError(err, rawBytes);
    }
  }

  const mod = await ensureCoreWasm();
  if (mod) {
    try {
      const jsonStr = mod.wasm_unwrap_subscription(rawBytes);
      return JSON.parse(jsonStr) as UnwrapOutcome;
    } catch (err) {
      throw enrichUnwrapError(err, rawBytes);
    }
  }

  if (!rawBytes.length) throw new Error('订阅响应内容为空');
  const layers: string[] = [];
  let working = rawBytes;

  for (let i = working.length - 2; i > 0; i--) {
    if (working[i] === 0x2a && working[i + 1] === 0x2a) {
      const tail = new TextDecoder().decode(working.subarray(i + 2)).replace(/\s+/g, '');
      if (tail.length >= 16) {
        const dec = decodeBase64Flexible(tail);
        if (dec) {
          const textCandidate = new TextDecoder().decode(dec).trim();
          if (textCandidate.startsWith('{') || textCandidate.startsWith('//') || textCandidate.startsWith('/*')) {
            working = dec;
            layers.push('image_stego_base64');
            break;
          }
        }
      }
    }
  }

  let text = new TextDecoder('utf-8').decode(working).replace(/^\uFEFF/, '').trim();
  if (looksLikeHtmlDocument(text)) {
    throw new Error(HTML_DECOY_ERROR_MSG);
  }
  if (text.startsWith('**')) {
    const dec = decodeBase64Flexible(text.slice(2));
    if (dec) {
      text = new TextDecoder().decode(dec);
      layers.push('star_prefix_base64');
    }
  }
  const sanitized = sanitizeLooseJsonFallback(text);
  const parsed = JSON.parse(sanitized) as Record<string, unknown>;
  const kind = parsed.urls || parsed.storeHouse ? 'multi' : parsed.sites || parsed.lives ? 'single' : null;
  if (!kind) throw new Error('JSON 中未找到 sites、lives、urls 或 storeHouse 字段');
  return {
    kind,
    layers,
    clean_json: JSON.stringify(parsed),
  };
}

export async function corePurifyM3u8(
  rawM3u8: string,
  baseUrl: string,
  extraAds: string[] = []
): Promise<PurifiedM3u8> {
  if (isTauriRuntime()) {
    try {
      const jsonStr = await invokeNativeCore<string>('core_purify_m3u8', {
        rawM3u8,
        baseUrl,
        extraAds,
      });
      return JSON.parse(jsonStr) as PurifiedM3u8;
    } catch (err) {
      throw toError(err, 'M3U8 解析失败');
    }
  }

  const mod = await ensureCoreWasm();
  if (mod) {
    try {
      return JSON.parse(mod.wasm_purify_m3u8(rawM3u8, baseUrl, JSON.stringify(extraAds))) as PurifiedM3u8;
    } catch (err) {
      throw toError(err, 'M3U8 解析失败');
    }
  }

  const isLive = !rawM3u8.includes('#EXT-X-ENDLIST');
  const lines = rawM3u8
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      if (line.startsWith('#') || line.includes('://')) return line;
      try {
        return new URL(line, baseUrl).toString();
      } catch {
        return line;
      }
    });
  return {
    manifest: lines.join('\n'),
    removed_segments: 0,
    total_segments: lines.filter((l) => !l.startsWith('#')).length,
    is_live: isLive,
  };
}

export async function coreParseLive(rawText: string, defaultUa?: string): Promise<LiveGroup[]> {
  if (isTauriRuntime()) {
    try {
      const jsonStr = await invokeNativeCore<string>('core_parse_live', {
        rawText,
        defaultUa: defaultUa ?? null,
      });
      return JSON.parse(jsonStr) as LiveGroup[];
    } catch (err) {
      throw toError(err, '直播列表解析失败');
    }
  }

  const mod = await ensureCoreWasm();
  if (mod) {
    try {
      return JSON.parse(mod.wasm_parse_live(rawText, defaultUa)) as LiveGroup[];
    } catch (err) {
      throw toError(err, '直播列表解析失败');
    }
  }

  const groups = new Map<string, LiveGroup>();
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  if (trimmed.includes('#EXTINF:')) {
    let curGroup = '综合直播';
    let curName = '频道';
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#EXTM3U')) continue;
      if (line.startsWith('#EXTINF:')) {
        const gMatch = line.match(/group-title="([^"]+)"/);
        curGroup = gMatch?.[1] || '综合直播';
        curName = line.split(',').pop()?.trim() || '频道';
      } else if (!line.startsWith('#')) {
        const [u, label] = line.split('$');
        if (!groups.has(curGroup)) groups.set(curGroup, { name: curGroup, channels: [] });
        const grp = groups.get(curGroup)!;
        const existing = grp.channels.find((c) => c.name === curName);
        if (existing) {
          existing.lines.push({ label: label || `线路 ${existing.lines.length + 1}`, url: u.trim(), ua: defaultUa });
        } else {
          grp.channels.push({
            id: `${curGroup}::${curName}`,
            name: curName,
            group: curGroup,
            lines: [{ label: label || '线路 1', url: u.trim(), ua: defaultUa }],
          });
        }
      }
    }
  } else {
    let curGroup = '精选频道';
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf(',');
      if (idx <= 0) continue;
      const left = line.slice(0, idx).trim();
      const right = line.slice(idx + 1).trim();
      if (right.toLowerCase() === '#genre#') {
        curGroup = left || curGroup;
        continue;
      }
      if (!groups.has(curGroup)) groups.set(curGroup, { name: curGroup, channels: [] });
      const grp = groups.get(curGroup)!;
      const lines = right.split('#').map((seg, i) => {
        const [u, lbl] = seg.split('$');
        return { label: lbl || `线路 ${i + 1}`, url: u.trim(), ua: defaultUa };
      });
      grp.channels.push({
        id: `${curGroup}::${left}`,
        name: left,
        group: curGroup,
        lines,
      });
    }
  }
  return Array.from(groups.values());
}

export async function coreAes128CbcDecrypt(
  cipherB64: string,
  key: string,
  iv: string
): Promise<string> {
  if (isTauriRuntime()) {
    try {
      return await invokeNativeCore<string>('core_aes128_cbc_decrypt', { cipherB64, key, iv });
    } catch (err) {
      throw toError(err, 'AES 解密失败');
    }
  }
  const mod = await ensureCoreWasm();
  if (mod) {
    try {
      return mod.wasm_aes128_cbc_decrypt(cipherB64, key, iv);
    } catch (err) {
      throw toError(err, 'AES 解密失败');
    }
  }
  throw new Error('当前环境不支持 AES-128-CBC 解密');
}
