export type PosterFallbackKind =
  | 'quark'
  | 'uc'
  | 'baidu'
  | 'ali'
  | 'pan123'
  | 'tianyi'
  | 'yidong'
  | 'xunlei'
  | 'generic-netdisk'
  | 'auv-app';

export interface PosterFallbackInput {
  siteKey?: string;
  siteName?: string;
  vodId?: string;
  vodName?: string;
  vodRemarks?: string;
  siteCapability?: string;
  siteApi?: string;
  extraHints?: string[];
}

export const POSTER_FALLBACK_LABELS: Record<PosterFallbackKind, string> = {
  quark: '夸克网盘',
  uc: 'UC 网盘',
  baidu: '百度网盘',
  ali: '阿里云盘',
  pan123: '123 云盘',
  tianyi: '天翼云盘',
  yidong: '移动云盘',
  xunlei: '迅雷云盘',
  'generic-netdisk': '云盘资源',
  'auv-app': '地道影视',
};

const UC_WORD_REGEX = /(^|[\s┃|·/_\-(（【])uc($|[\s┃|·/_\-)）】])/i;

const GENERIC_NETDISK_KEYWORDS = [
  '网盘',
  '云盘',
  '四盘',
  '三盘',
  '双盘',
  '多盘',
  '玩偶',
  '蜡笔',
  '木偶',
  '二小',
  '虎斑',
  '雷鲸',
  '盘搜',
  '小米盘',
  '欧歌',
  '小飒',
  '聚剧',
  'wogg',
  'yiso',
  'pansou',
  'pansearch',
  'alyp',
  'ucquark',
  'netdisk',
  'cloudpan',
];

function detectSpecificDrive(raw: string, lower: string): PosterFallbackKind | null {
  if (lower.includes('quark') || raw.includes('夸克') || raw.includes('夸父')) {
    return 'quark';
  }
  if (
    lower.includes('drive.uc.cn') ||
    lower.includes('uc网盘') ||
    lower.includes('uc盘') ||
    raw.includes('优视') ||
    UC_WORD_REGEX.test(raw)
  ) {
    return 'uc';
  }
  if (lower.includes('baidu') || raw.includes('百度') || raw.includes('度盘')) {
    return 'baidu';
  }
  if (
    lower.includes('aliyundrive') ||
    lower.includes('alipan') ||
    raw.includes('阿里云') ||
    raw.includes('阿里盘') ||
    raw.includes('小纸条') ||
    (lower.includes('ali') && (raw.includes('盘') || lower.includes('pan')))
  ) {
    return 'ali';
  }
  if (
    lower.includes('123pan') ||
    lower.includes('pan123') ||
    lower.includes('123云盘') ||
    lower.includes('123盘') ||
    lower.includes('123684') ||
    lower.includes('123865')
  ) {
    return 'pan123';
  }
  if (lower.includes('cloud.189.cn') || raw.includes('天翼') || raw.includes('189云')) {
    return 'tianyi';
  }
  if (lower.includes('yun.139.com') || raw.includes('移动云') || raw.includes('彩云')) {
    return 'yidong';
  }
  if (lower.includes('pan.xunlei.com') || raw.includes('迅雷')) {
    return 'xunlei';
  }
  return null;
}

export function resolvePosterFallbackKind(input: PosterFallbackInput): PosterFallbackKind {
  const primaryParts = [
    input.vodRemarks,
    input.vodId,
    input.siteName,
    input.siteKey,
    input.siteApi,
    ...(input.extraHints || []),
  ].filter((v): v is string => Boolean(v && v.trim()));

  const primaryRaw = primaryParts.join(' ');
  const primaryLower = primaryRaw.toLowerCase();
  const titleRaw = (input.vodName || '').trim();
  const fullLower = `${primaryLower} ${titleRaw.toLowerCase()}`;

  const direct = detectSpecificDrive(primaryRaw, primaryLower);
  if (direct) return direct;

  if (titleRaw) {
    const fromTitle = detectSpecificDrive(titleRaw, titleRaw.toLowerCase());
    if (fromTitle) return fromTitle;
  }

  const vodId = (input.vodId || '').trim().toLowerCase();
  const isNetdiskCapability = (input.siteCapability || '').toLowerCase() === 'netdisk';
  const isNetdiskVodId =
    vodId.startsWith('ndpan::') || vodId.startsWith('ndagg::') || vodId.startsWith('ndshare::');
  const hasGenericCue =
    GENERIC_NETDISK_KEYWORDS.some((kw) => primaryLower.includes(kw)) || fullLower.includes('pan.');

  if (isNetdiskCapability || isNetdiskVodId || hasGenericCue) {
    return 'generic-netdisk';
  }
  return 'auv-app';
}
