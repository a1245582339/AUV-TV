export interface SubtitleCue {
  startSec: number;
  endSec: number;
  text: string;
}

/**
 * Decode raw subtitle bytes into UTF-8 text, automatically handling UTF-8 BOM,
 * UTF-16LE/BE BOM, and legacy Chinese GBK/GB18030 `.srt` / `.ass` files.
 */
export function decodeSubtitleBytes(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return '';

  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  // UTF-16LE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  // UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    } catch {
      // Fall through if runtime lacks utf-16be
    }
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (const enc of ['gb18030', 'gbk', 'big5']) {
      try {
        return new TextDecoder(enc).decode(bytes);
      } catch {
        // Try next encoding
      }
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function parseTimestampSec(raw: string): number {
  const clean = (raw || '').trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if (Number.isFinite(h) && Number.isFinite(m) && Number.isFinite(s)) {
      return h * 3600 + m * 60 + s;
    }
  } else if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if (Number.isFinite(m) && Number.isFinite(s)) {
      return m * 60 + s;
    }
  }
  return NaN;
}

function cleanCueMarkup(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\\N|\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/g, '')
    .replace(/<\/?(?:b|i|u|s|font|c|v|ruby|rt|span)[^>]*>/gi, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function parseAssOrSsa(rawText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let startCol = 1;
  let endCol = 2;
  let textCol = 9;
  let colCount = 10;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (/^Format\s*:/i.test(trimmed)) {
      const cols = trimmed
        .slice(trimmed.indexOf(':') + 1)
        .split(',')
        .map((c) => c.trim().toLowerCase());
      const sIdx = cols.indexOf('start');
      const eIdx = cols.indexOf('end');
      const tIdx = cols.indexOf('text');
      if (sIdx >= 0 && eIdx >= 0 && tIdx >= 0) {
        startCol = sIdx;
        endCol = eIdx;
        textCol = tIdx;
        colCount = cols.length;
      }
      continue;
    }

    if (!/^Dialogue\s*:/i.test(trimmed)) continue;
    const payload = trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
    // Split only up to textCol so commas inside dialogue text stay intact
    const fields: string[] = [];
    let cursor = 0;
    const maxSplits = Math.max(textCol, colCount - 1);
    for (let i = 0; i < maxSplits; i++) {
      const comma = payload.indexOf(',', cursor);
      if (comma < 0) break;
      fields.push(payload.slice(cursor, comma));
      cursor = comma + 1;
    }
    fields.push(payload.slice(cursor));

    if (fields.length <= textCol) continue;
    const rawBody = fields[textCol] || '';
    // Skip ASS vector drawing commands (`{\p1}...`)
    if (/\{[^}]*\\p[1-9]\b/i.test(rawBody)) continue;

    const startSec = parseTimestampSec(fields[startCol]);
    const endSec = parseTimestampSec(fields[endCol]);
    const text = cleanCueMarkup(rawBody);
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && text) {
      cues.push({ startSec, endSec, text });
    }
  }

  cues.sort((a, b) => (a.startSec !== b.startSec ? a.startSec - b.startSec : a.endSec - b.endSec));
  return cues;
}

function parseSrtOrVtt(rawText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;
    if (/^(?:WEBVTT|NOTE|STYLE|REGION)\b/i.test(lines[0].trim())) continue;

    const timingLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingLineIdx < 0) continue;

    const timingMatch = lines[timingLineIdx].match(
      /(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/
    );
    if (!timingMatch) continue;

    const startSec = parseTimestampSec(timingMatch[1]);
    const endSec = parseTimestampSec(timingMatch[2]);
    const body = cleanCueMarkup(lines.slice(timingLineIdx + 1).join('\n'));
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && body) {
      cues.push({ startSec, endSec, text: body });
    }
  }

  cues.sort((a, b) => (a.startSec !== b.startSec ? a.startSec - b.startSec : a.endSec - b.endSec));
  return cues;
}

/**
 * Parse SRT, WebVTT, ASS, or SSA subtitle text into sorted cues.
 */
export function parseSubtitleText(rawText: string, formatHint?: string): SubtitleCue[] {
  const text = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const hint = (formatHint || '').trim().toLowerCase();
  const looksAss =
    hint === 'ass' ||
    hint === 'ssa' ||
    /\[Script Info\]/i.test(text) ||
    /^Dialogue\s*:/im.test(text);
  if (looksAss) {
    const assCues = parseAssOrSsa(text);
    if (assCues.length > 0) return assCues;
  }
  return parseSrtOrVtt(text);
}

/**
 * Look up all active subtitle lines at `timeSec` (supporting overlapping dialogue cues).
 */
export function findActiveSubtitleText(cues: SubtitleCue[], timeSec: number): string {
  if (!cues.length || !Number.isFinite(timeSec) || timeSec < 0) return '';

  // Binary search for the rightmost cue with startSec <= timeSec
  let lo = 0;
  let hi = cues.length - 1;
  let lastStartLe = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startSec <= timeSec) {
      lastStartLe = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (lastStartLe < 0) return '';

  const active: string[] = [];
  // Walk backwards across potentially overlapping cues (capped window for O(1) playback lookup)
  const minIdx = Math.max(0, lastStartLe - 12);
  for (let i = minIdx; i <= lastStartLe; i++) {
    const c = cues[i];
    if (c.startSec <= timeSec && timeSec < c.endSec) {
      if (!active.includes(c.text)) {
        active.push(c.text);
      }
    }
  }
  return active.join('\n');
}
