/**
 * 赞赏支持通道配置（VitePress 文档站）。
 *
 * - KO_FI_URL: Ko-fi 主页链接（支持 PayPal / 信用卡）
 * - WECHAT_REWARD_QR: 微信赞赏码图片路径（对应 docs/public/sponsor/wechat-reward.jpg）
 */
export const KO_FI_URL = 'https://ko-fi.com/zhipeng0216';
export const WECHAT_REWARD_QR = '/sponsor/wechat-reward.jpg';

function normalizeExternalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export function getKoFiUrl(): string {
  return normalizeExternalUrl(KO_FI_URL);
}

export function hasSponsorChannels(): boolean {
  return Boolean(WECHAT_REWARD_QR.trim() || getKoFiUrl());
}
