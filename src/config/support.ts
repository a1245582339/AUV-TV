/**
 * Creator sponsor / support configuration for 地道影视 · AUV.
 * Channels with empty URLs/paths stay hidden automatically.
 */
export const KO_FI_URL = 'https://ko-fi.com/zhipeng0216';
export const WECHAT_REWARD_QR = '/sponsor/wechat-reward.jpg';

export interface SponsorChannelOverrides {
  koFiUrl?: string;
  wechatQr?: string;
}

function sanitizeExternalHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function sanitizeAssetOrHttpUrl(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

/**
 * Returns the sanitized Ko-fi URL, or an empty string when unconfigured.
 */
export function getKoFiUrl(rawUrl: string = KO_FI_URL): string {
  return sanitizeExternalHttpUrl(rawUrl);
}

/**
 * Returns the sanitized WeChat reward QR image path/URL, or an empty string when unconfigured.
 */
export function getWechatRewardQr(rawPath: string = WECHAT_REWARD_QR): string {
  return sanitizeAssetOrHttpUrl(rawPath);
}

/**
 * Returns true if at least one sponsor channel (WeChat QR or Ko-fi) is configured.
 */
export function hasSponsorChannels(overrides?: SponsorChannelOverrides): boolean {
  return Boolean(getWechatRewardQr(overrides?.wechatQr) || getKoFiUrl(overrides?.koFiUrl));
}
