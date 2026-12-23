/**
 * Creator support configuration for 地道影视 · AUV.
 * Keep BUY_ME_A_COFFEE_URL empty ('') until the official Buy Me a Coffee URL is configured;
 * all Coffee support buttons stay hidden when empty.
 */
export const BUY_ME_A_COFFEE_URL = '';

/**
 * Returns the sanitized Buy Me a Coffee URL, or an empty string when unconfigured.
 */
export function getBuyMeACoffeeUrl(rawUrl: string = BUY_ME_A_COFFEE_URL): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}
