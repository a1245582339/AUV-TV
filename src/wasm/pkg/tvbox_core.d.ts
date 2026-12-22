/* tslint:disable */
/* eslint-disable */

/**
 * Wasm & native entry: AES-128-CBC Base64 decrypt helper for encrypted spider payloads.
 */
export function wasm_aes128_cbc_decrypt(cipher_b64: string, key: string, iv: string): string;

/**
 * Wasm & native entry: normalizes IDN / Punycode URLs (e.g. `http://www.饭太硬.cc/tv`).
 */
export function wasm_normalize_url(raw: string): string;

/**
 * Wasm & native entry: parses M3U or TVBox `#genre#` TXT live playlists into grouped JSON.
 */
export function wasm_parse_live(raw_text: string, default_ua?: string | null): string;

/**
 * Wasm & native entry: purifies HLS `.m3u8` manifest (rewrites relative URLs & strips ad discontinuities).
 */
export function wasm_purify_m3u8(raw_m3u8: string, base_url: string, extra_ads_json: string): string;

/**
 * Wasm & native entry: resolves relative `./jar/...` or `./FTY/...` paths against config URL.
 */
export function wasm_resolve_relative_url(base_url: string, target: string): string;

/**
 * Wasm & native entry: unwraps raw subscription bytes (Gzip, PNG+`**`+Base64, 2423 Hex-AES, loose JSON)
 * and returns serialized `UnwrapOutcome` JSON.
 */
export function wasm_unwrap_subscription(raw_bytes: Uint8Array | number[]): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly wasm_aes128_cbc_decrypt: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly wasm_normalize_url: (a: number, b: number) => [number, number, number, number];
    readonly wasm_parse_live: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly wasm_purify_m3u8: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly wasm_resolve_relative_url: (a: number, b: number, c: number, d: number) => [number, number];
    readonly wasm_unwrap_subscription: (a: number, b: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
