/**
 * Shared Netdisk Proxy Access Policy (runs identically on Cloudflare Pages Functions,
 * Vite Node dev/preview middleware, and browser runtime).
 *
 * Prevents unauthorized web visitors from consuming Cloudflare Pages Functions quota
 * via cloud-drive APIs, QR auth flows, PanSou aggregators, netdisk share portals,
 * or redirected cloud OSS video streams.
 */

export const NETDISK_CLIENT_ONLY_CODE = 'NETDISK_CLIENT_ONLY';
export const NETDISK_CLIENT_ONLY_MESSAGE =
  '网页端网盘功能仅对授权用户开放，请下载客户端 App 无限制使用';

const NETDISK_HOST_PATTERNS: RegExp[] = [
  // Quark (夸克 / 夸父)
  /(?:^|\.)quark\.cn$/i,
  // UC Drive (优汐 / UC)
  /(?:^|\.)uc\.cn$/i,
  /(?:^|\.)ucweb\.com$/i,
  // Baidu Netdisk (百度 / 嘟嘟) — note: `api.apibdzy.com` is an independent VOD station, NOT baidu.com
  /(?:^|\.)(?:pan|yun|pcs)\.baidu\.com$/i,
  /(?:^|\.)baidupcs\.com$/i,
  /^passport\.baidu\.com$/i,
  // Aliyun Drive (阿里云盘 / 阿狸)
  /(?:^|\.)alipan\.com$/i,
  /(?:^|\.)aliyundrive\.com$/i,
  /(?:^|\.)aliyundrive\.net$/i,
  // 123Pan
  /(?:^|\.)123pan\.(?:com|cn)$/i,
  /(?:^|\.)123(?:684|865|912|592)\.com$/i,
  /(?:^|\.)123panfx\.com$/i,
  /^pan1\.me$/i,
  // PanSou & Netdisk Share Portals (玩偶 / 虎斑 / 快映 / 欧哥 / 花卷 / 闪电 / 木偶 / 蜡笔 / 多多 / 至臻 / 二小)
  /(?:^|\.)252035\.xyz$/i,
  /(?:^|\.)wogg(?:pan)?\.[a-z0-9.-]+$/i,
  /(?:^|\.)nxog\.eu\.org$/i,
  /(?:^|\.)xhban\.xyz$/i,
  /(?:^|\.)xsayang\.fun$/i,
  /(?:^|\.)huanjuanwp\.shop$/i,
  /(?:^|\.)hjzhencai\.top$/i,
  /(?:^|\.)sduc\.(?:live|store)$/i,
  /(?:^|\.)shandian\.blog$/i,
  /(?:^|\.)muou\.(?:site|asia)$/i,
  /(?:^|\.)fmcf\.fun$/i,
  /(?:^|\.)feimaoai\.site$/i,
  /(?:^|\.)mmpanpan\.site$/i,
  /(?:^|\.)tvpanpan\.site$/i,
  /(?:^|\.)yydsys\.(?:top|cc)$/i,
  /(?:^|\.)mihdr\.top$/i,
  /(?:^|\.)2xiao(?:zhan|pan)\.top$/i,
  /^103\.40\.14\.172$/,
  /^38\.76\.197\.172$/,
];

function extractHostSafe(rawUrlOrHost: string | null | undefined): string {
  const s = (rawUrlOrHost || '').trim();
  if (!s) return '';
  try {
    if (s.includes('://')) {
      return new URL(s).hostname.toLowerCase();
    }
    return new URL(`https://${s}`).hostname.toLowerCase();
  } catch {
    return s.toLowerCase();
  }
}

export function isNetdiskProxyHost(hostnameOrUrl: string | null | undefined): boolean {
  const host = extractHostSafe(hostnameOrUrl);
  if (!host) return false;
  return NETDISK_HOST_PATTERNS.some((re) => re.test(host));
}

export function isNetdiskProxyRequest(
  rawTargetUrl: string,
  meta?: {
    netdiskFlag?: string | null;
    referer?: string | null;
    origin?: string | null;
  }
): boolean {
  if (meta?.netdiskFlag === '1' || meta?.netdiskFlag === 'true') {
    return true;
  }
  if (isNetdiskProxyHost(rawTargetUrl)) {
    return true;
  }
  // Catch cloud OSS / CDN redirect URLs carrying a netdisk Referer or Origin
  if (meta?.referer && isNetdiskProxyHost(meta.referer)) {
    return true;
  }
  if (meta?.origin && isNetdiskProxyHost(meta.origin)) {
    return true;
  }
  return false;
}
