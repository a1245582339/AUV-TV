/**
 * Unicode-safe display label normalizer for TVBox site names.
 * Uses the `/u` flag so astral emoji surrogate pairs (e.g. `👽`) never split into U+FFFD (``).
 */
export function cleanSiteDisplayName(
  raw: string | null | undefined,
  options: { compact?: boolean } = {}
): string {
  const str = String(raw || '')
    .replace(/\uFFFD/gu, '')
    .replace(/<[^>]*>/gu, '')
    .trim();
  if (!str) return '';

  let cleaned = str
    .replace(
      /^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D┃|丨•·【\[\s]+|[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D┃|丨•·】\]\s]+$/gu,
      ''
    )
    .trim();

  if (options.compact) {
    cleaned = cleaned
      .replace(
        /\s*(?:[┃|丨•·]\s*(?:4K[^┃|丨•·]*|直连|网盘|云盘|APP|影视|官方|弹幕)|\s*\[[^\]]*\])\s*$/iu,
        ''
      )
      .replace(/^(?:影视|官源|动漫|网盘)\s*[┃|丨•·]\s*/iu, '')
      .replace(/\s*[┃|丨•]\s*/gu, ' · ')
      .trim();
  } else {
    cleaned = cleaned.replace(/\s*[┃|丨•]\s*/gu, ' · ').trim();
  }

  return cleaned || str;
}
