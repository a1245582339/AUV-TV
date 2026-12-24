import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { proxyFetch } from '../../transport/proxyClient';
import type { TvBoxSite, VodDetail, VodItem } from '../../types/tvbox';
import { biliCategory, biliDetail, biliHome, biliSearchByKeyword } from './biliAdapter';
import {
  cspVodCategory,
  cspVodDetail,
  cspVodHome,
  cspVodSearch,
  isDramaDrpySite,
} from './cspVodAdapter';
import type { CategoryPagePayload, HomeCategoryPayload } from './maccmsAdapter';

let releaseQuickJsPromise: Promise<QuickJSWASMModule> | null = null;

/**
 * Lazily loads ONLY the production Release-Sync QuickJS Wasm variant (`@jitl/quickjs-wasmfile-release-sync`)
 * instead of `quickjs-emscripten`'s barrel entrypoint, pruning 3 unused Debug/Asyncify `.wasm`
 * binaries (~9.26 MB raw / ~1.74 MB gzipped) from `dist/assets/` and desktop Tauri bundles.
 */
function getReleaseQuickJS(): Promise<QuickJSWASMModule> {
  if (!releaseQuickJsPromise) {
    releaseQuickJsPromise = Promise.all([
      import('quickjs-emscripten-core'),
      import('@jitl/quickjs-wasmfile-release-sync'),
    ])
      .then(([{ newQuickJSWASMModuleFromVariant }, variantMod]) =>
        newQuickJSWASMModuleFromVariant(variantMod.default)
      )
      .catch((err) => {
        releaseQuickJsPromise = null;
        throw err;
      });
  }
  return releaseQuickJsPromise;
}

/**
 * Executes a CatVodOpen / self-contained JS spider inside an isolated QuickJS WebAssembly linear-memory sandbox.
 * External JS spider scripts run without access to browser globals or local storage.
 */
export async function evalInQuickJsSandbox(scriptCode: string, exprCode: string): Promise<string> {
  const QuickJS = await getReleaseQuickJS();
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);

  const vm = runtime.newContext();
  try {
    const initRes = vm.evalCode(scriptCode, 'spider.js');
    if (initRes.error) {
      const errMsg = vm.dump(initRes.error);
      initRes.error.dispose();
      throw new Error(String(errMsg));
    }
    initRes.value.dispose();

    const callRes = vm.evalCode(exprCode, 'invoke.js');
    if (callRes.error) {
      const errMsg = vm.dump(callRes.error);
      callRes.error.dispose();
      throw new Error(String(errMsg));
    }
    const output = vm.dump(callRes.value);
    callRes.value.dispose();
    return typeof output === 'string' ? output : JSON.stringify(output);
  } finally {
    vm.dispose();
    runtime.dispose();
  }
}

function isSelfContainedCatVodJs(code: string): boolean {
  return (
    code.includes('__JS_SPIDER__') ||
    (code.includes('homeContent') && code.includes('detailContent') && code.includes('playerContent'))
  );
}

/**
 * Handles `type: 3` `.js` / `drpy2.min.js` sites:
 * - Self-contained CatVod JS spiders execute inside QuickJS Wasm.
 * - Drama/Movie `drpy2` sites (such as `厂长`, `低端`, `骚火`, `素白白`) route to full-episode VOD upstreams.
 * - Live/Children vertical `drpy2` sites (`虎牙┃直播`, `斗鱼┃直播`, `兔小贝`) route to themed vertical feeds.
 */
export async function drpyHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  const scriptUrl =
    typeof site.ext === 'string' && site.ext.endsWith('.js') ? site.ext : site.api;

  if (scriptUrl && scriptUrl.includes('://') && !site.api.includes('drpy2')) {
    try {
      const res = await proxyFetch(scriptUrl, { ua: 'okhttp/3.15', cacheTtl: 600 });
      if (res.ok) {
        const code = await res.text();
        if (isSelfContainedCatVodJs(code)) {
          const jsonStr = await evalInQuickJsSandbox(
            code,
            'JSON.stringify(__JS_SPIDER__.home(true))'
          );
          const parsed = JSON.parse(jsonStr) as {
            class?: Array<{ type_id: string; type_name: string }>;
            list?: Array<Record<string, unknown>>;
          };
          if (parsed.class?.length) {
            return {
              categories: parsed.class.map((c) => ({
                type_id: String(c.type_id),
                type_name: String(c.type_name),
              })),
              recommend: (parsed.list || []).map((v) => ({
                vod_id: String(v.vod_id || ''),
                vod_name: String(v.vod_name || ''),
                vod_pic: String(v.vod_pic || ''),
                vod_remarks: String(v.vod_remarks || ''),
                siteKey: site.key,
                siteName: site.name,
                style: site.style,
              })),
            };
          }
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (isDramaDrpySite(site)) {
    return cspVodHome(site);
  }

  if (site.name.includes('虎牙') || site.key.includes('虎牙')) {
    const cats = ['一起看电影', '英雄联盟', '王者荣耀', '主机游戏', '星秀音乐'].map((k) => ({
      type_id: `虎牙 ${k}`,
      type_name: k,
    }));
    const rec = await biliSearchByKeyword(site, '虎牙精彩直播回放', 1);
    return { categories: cats, recommend: rec };
  }

  if (site.name.includes('斗鱼') || site.key.includes('斗鱼')) {
    const cats = ['斗鱼一起看', 'DOTA2赛事', 'CS2赛事', '户外美食', '主机单机'].map((k) => ({
      type_id: `斗鱼 ${k}`,
      type_name: k,
    }));
    const rec = await biliSearchByKeyword(site, '斗鱼赛事集锦', 1);
    return { categories: cats, recommend: rec };
  }

  return biliHome(site);
}

export async function drpyCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  if (isDramaDrpySite(site) || tid.includes('@@')) {
    return cspVodCategory(site, tid, pg);
  }
  return biliCategory(site, tid, pg);
}

export async function drpyDetail(site: TvBoxSite, vodId: string): Promise<VodDetail | null> {
  if (isDramaDrpySite(site) || vodId.includes('@@')) {
    return cspVodDetail(site, vodId);
  }
  return biliDetail(site, vodId);
}

export async function drpySearch(
  site: TvBoxSite,
  keyword: string,
  signal?: AbortSignal
): Promise<VodItem[]> {
  if (isDramaDrpySite(site)) {
    return cspVodSearch(site, keyword, signal);
  }
  return biliSearchByKeyword(site, keyword, 1, signal, true);
}
