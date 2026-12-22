import QRCode from 'qrcode';
import { getCloudCredentials, saveCloudCredentials } from '../storage/localStore';
import { proxyFetch } from '../transport/proxyClient';
import type { CloudProviderKey } from '../types/tvbox';

const QUARK_QR_TOKEN_API = 'https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin';
const QUARK_QR_POLL_API = 'https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken';
const QUARK_QR_CONTENT_BASE = 'https://su.quark.cn/4_eMHBJ';
const QUARK_ACCOUNT_INFO_API = 'https://pan.quark.cn/account/info';
const QUARK_DRIVE_BASE = 'https://drive-pc.quark.cn/1/clouddrive/';
const QUARK_ORIGIN = 'https://pan.quark.cn';
const QUARK_REFERER = 'https://pan.quark.cn/';

const UC_OPEN_CAS_BASE = 'https://api.open.uc.cn';
const UC_DRIVE_ORIGIN = 'https://drive.uc.cn';
const UC_DRIVE_REFERER = 'https://drive.uc.cn/';
const UC_PC_API_BASE = 'https://pc-api.uc.cn';
const UC_SCAN_LOGIN_IFRAME =
  'https://broccoli.uc.cn/apps/ZY5qIZiK/routes/1hbcQwLhH?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&uc_biz_str=S%3Acustom%7CC%3Atitlebar_hover_2';
const DEFAULT_UC_QR_CONTENT_BASE = 'https://su.uc.cn/1_n0ZCv';

const BAIDU_QR_GENERATE_API = 'https://passport.baidu.com/v2/api/getqrcode';
const BAIDU_PAN_REF_URL = 'https://pan.baidu.com/share/pset';

const ALI_QR_GENERATE_API = 'https://passport.aliyundrive.com/newlogin/qrcode/generate.do';

const PAN123_LOGIN_API = 'https://www.123pan.com/b/api/user/sign_in';
const PAN123_ORIGIN = 'https://www.123pan.com';

const BILI_QR_GENERATE_API = 'https://passport.bilibili.com/x/passport-login/web/qrcode/generate';
const BILI_QR_POLL_API = 'https://passport.bilibili.com/x/passport-login/web/qrcode/poll';

const QUARK_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch';

export const UC_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const CLOUD_PROVIDER_META: Record<
  CloudProviderKey,
  { alias: string; brandName: string; tag: string; appName: string }
> = {
  quark: {
    alias: '夸父',
    brandName: '夸克网盘',
    tag: '4K',
    appName: '夸克 App',
  },
  uc: {
    alias: '优汐',
    brandName: 'UC网盘',
    tag: '4K',
    appName: 'UC浏览器',
  },
  baidu: {
    alias: '嘟嘟',
    brandName: '百度网盘',
    tag: '4K',
    appName: '百度网盘 App',
  },
  ali: {
    alias: '阿狸',
    brandName: '阿里云盘',
    tag: '4K',
    appName: '阿里云盘 App',
  },
  pan123: {
    alias: '123',
    brandName: '123云盘',
    tag: '4K',
    appName: '123云盘',
  },
  bili: {
    alias: '哔哩',
    brandName: '哔哩哔哩',
    tag: '4K',
    appName: '哔哩哔哩 App',
  },
};

export interface QrLoginSession {
  provider: CloudProviderKey;
  providerLabel: string;
  appHint: string;
  qrText: string;
  qrImageDataUrl: string;
  token: string;
  ck?: string;
  t?: string;
  createdAt: number;
}

export interface QrPollOutcome {
  state: 'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error';
  message: string;
  nickname?: string;
}

let cachedUcQrConfirmBase = '';

function makeRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function mergeTwoCookieStrings(a: string, b: string): string {
  const map = new Map<string, string>();
  for (const src of [a, b]) {
    for (const part of (src || '').split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const k = part.slice(0, eq).trim();
        const v = part.slice(eq + 1).trim();
        if (k && v) map.set(k, v);
      }
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function renderQrDataUrl(content: string): Promise<string> {
  return QRCode.toDataURL(content, {
    width: 280,
    margin: 2,
    color: {
      dark: '#090d16',
      light: '#ffffff',
    },
  });
}

function stripJsonpWrapper(rawText: string): string {
  const trimmed = rawText.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return trimmed;
}

function extractUcConfirmBaseFromScript(text: string): string {
  const suMatch = text.match(/https?:\/\/su\.uc\.cn\/[A-Za-z0-9_-]{4,20}/);
  if (suMatch?.[0]) {
    return suMatch[0].replace(/^http:/i, 'https:');
  }

  const broMatches =
    text.match(/https?:\/\/broccoli\.uc\.cn\/apps\/[A-Za-z0-9_-]+\/routes\/[A-Za-z0-9_-]+/g) || [];
  for (const candidate of broMatches) {
    if (!candidate.includes('ZY5qIZiK/routes/1hbcQwLhH')) {
      return candidate.replace(/^http:/i, 'https:');
    }
  }
  return '';
}

async function resolveOfficialUcQrConfirmBase(): Promise<string> {
  if (cachedUcQrConfirmBase) return cachedUcQrConfirmBase;

  try {
    const res = await proxyFetch(UC_SCAN_LOGIN_IFRAME, {
      ua: BROWSER_UA,
      referer: UC_DRIVE_REFERER,
    });
    if (res.ok) {
      const html = await res.text();
      const inlineHit = extractUcConfirmBaseFromScript(html);
      if (inlineHit) {
        cachedUcQrConfirmBase = inlineHit;
        return inlineHit;
      }

      const scriptUrls = Array.from(
        html.matchAll(/<script[^>]+src=["']([^"']+\.js[^"']*)["']/gi)
      )
        .map((m) => m[1])
        .filter((u) => u && !u.includes('hm.baidu') && !u.includes('itrace'));

      for (const rawScript of scriptUrls.slice(0, 5)) {
        const fullScriptUrl = rawScript.startsWith('//')
          ? `https:${rawScript}`
          : new URL(rawScript, UC_SCAN_LOGIN_IFRAME).toString();
        const jsRes = await proxyFetch(fullScriptUrl, {
          ua: BROWSER_UA,
          referer: UC_SCAN_LOGIN_IFRAME,
        });
        if (!jsRes.ok) continue;
        const jsText = await jsRes.text();
        const jsHit = extractUcConfirmBaseFromScript(jsText);
        if (jsHit) {
          cachedUcQrConfirmBase = jsHit;
          return jsHit;
        }
      }
    }
  } catch {
    // Fall back to default official UC short link when offline or mocked
  }

  cachedUcQrConfirmBase = DEFAULT_UC_QR_CONTENT_BASE;
  return cachedUcQrConfirmBase;
}

export function buildUcAppQrConfirmUrl(baseUrl: string, token: string): string {
  const cleanBase = (baseUrl || DEFAULT_UC_QR_CONTENT_BASE).split('?')[0];
  return (
    `${cleanBase}?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt` +
    `&token=${encodeURIComponent(token)}` +
    `&client_id=381` +
    `&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400`
  );
}

export async function loginPan123WithPassword(
  passport: string,
  password: string
): Promise<{ nickname: string }> {
  const cleanUser = passport.trim();
  const cleanPass = password.trim();
  if (!cleanUser || !cleanPass) {
    throw new Error('请输入 123 云盘手机号/账号与密码');
  }

  const isMail = cleanUser.includes('@');
  const res = await proxyFetch(PAN123_LOGIN_API, {
    method: 'POST',
    ua: BROWSER_UA,
    origin: PAN123_ORIGIN,
    referer: `${PAN123_ORIGIN}/`,
    contentType: 'application/json',
    body: JSON.stringify(
      isMail
        ? { mail: cleanUser, password: cleanPass, type: 2 }
        : { passport: cleanUser, password: cleanPass, remember: true }
    ),
  });

  const json = (await res.json().catch(() => ({}))) as {
    code?: number;
    message?: string;
    data?: { token?: string; nickname?: string };
  };

  const token = json.data?.token;
  if (!token) {
    throw new Error(json.message || '123 云盘登录失败，请核对账号密码');
  }

  const nickname = json.data?.nickname || cleanUser;
  saveCloudCredentials({
    pan123Token: token,
    pan123Nickname: nickname,
  });

  return { nickname };
}

export async function startCloudQrSession(provider: CloudProviderKey): Promise<QrLoginSession> {
  if (provider === 'quark') {
    const u = new URL(QUARK_QR_TOKEN_API);
    u.searchParams.set('pr', 'ucpro');
    u.searchParams.set('fr', 'pc');
    u.searchParams.set('sys', 'win32');
    u.searchParams.set('client_id', '386');
    u.searchParams.set('v', '1.2');
    u.searchParams.set('uc_param_str', 'utprfr');
    u.searchParams.set('request_id', makeRequestId());

    const res = await proxyFetch(u.toString(), {
      ua: QUARK_PC_UA,
      referer: QUARK_REFERER,
    });
    if (!res.ok) {
      throw new Error(`获取二维码失败 (HTTP ${res.status})`);
    }
    const json = (await res.json()) as {
      status?: number;
      data?: { members?: { token?: string } };
    };
    const token = json.data?.members?.token;
    if (!token) {
      throw new Error('未获取到夸克登录二维码，请重试');
    }

    const qrText = `${QUARK_QR_CONTENT_BASE}?token=${token}&client_id=386&sch=pckk@other_ch&sve=3.24.0&ssb=weblogin&uc_param_str=&uc_biz_str=S:custom|OPT:SAREA@0|OPT:IMMERSIVE@1|OPT:BACK_BTN_STYLE@0`;
    const qrImageDataUrl = await renderQrDataUrl(qrText);

    return {
      provider: 'quark',
      providerLabel: '夸克网盘',
      appHint: '请使用夸克 App 扫码登录',
      qrText,
      qrImageDataUrl,
      token,
      createdAt: Date.now(),
    };
  }

  if (provider === 'uc') {
    const tokenReqUrl = new URL('/cas/ajax/getTokenForQrcodeLogin', UC_OPEN_CAS_BASE);
    tokenReqUrl.searchParams.set('__t', String(Date.now()));

    const tokenBody = new URLSearchParams();
    tokenBody.set('client_id', '381');
    tokenBody.set('v', '1.2');
    tokenBody.set('request_id', makeRequestId());

    let ucToken = '';
    const [postAttempt, confirmBase] = await Promise.all([
      proxyFetch(tokenReqUrl.toString(), {
        method: 'POST',
        ua: BROWSER_UA,
        origin: 'https://broccoli.uc.cn',
        referer: UC_SCAN_LOGIN_IFRAME,
        contentType: 'application/x-www-form-urlencoded',
        body: tokenBody.toString(),
      }).catch(() => null),
      resolveOfficialUcQrConfirmBase(),
    ]);

    if (postAttempt?.ok) {
      const json = (await postAttempt.json().catch(() => ({}))) as {
        data?: { members?: { token?: string } };
      };
      ucToken = json.data?.members?.token || '';
    }

    if (!ucToken) {
      const getUrl = new URL('/cas/ajax/getTokenForQrcodeLogin', UC_OPEN_CAS_BASE);
      getUrl.searchParams.set('client_id', '381');
      getUrl.searchParams.set('v', '1.2');
      getUrl.searchParams.set('request_id', makeRequestId());

      const getRes = await proxyFetch(getUrl.toString(), {
        ua: BROWSER_UA,
        referer: UC_DRIVE_REFERER,
      });
      if (!getRes.ok) {
        throw new Error(`获取二维码失败 (HTTP ${getRes.status})`);
      }
      const json = (await getRes.json().catch(() => ({}))) as {
        data?: { members?: { token?: string } };
      };
      ucToken = json.data?.members?.token || '';
    }

    if (!ucToken) {
      throw new Error('未获取到 UC 网盘登录二维码，请刷新重试');
    }

    const qrText = buildUcAppQrConfirmUrl(confirmBase, ucToken);
    const qrImageDataUrl = await renderQrDataUrl(qrText);

    return {
      provider: 'uc',
      providerLabel: 'UC网盘',
      appHint: '请使用 UC 浏览器扫码确认登录',
      qrText,
      qrImageDataUrl,
      token: ucToken,
      createdAt: Date.now(),
    };
  }

  if (provider === 'baidu') {
    const baiduPanOrigin = new URL('/', BAIDU_PAN_REF_URL).origin;
    const u = new URL(BAIDU_QR_GENERATE_API);
    u.searchParams.set('lp', 'pc');
    u.searchParams.set('qrloginfrom', 'pc');
    u.searchParams.set('apiver', 'v3');
    u.searchParams.set('tt', String(Date.now()));
    u.searchParams.set('tpl', 'netdisk');

    const res = await proxyFetch(u.toString(), {
      ua: BROWSER_UA,
      referer: baiduPanOrigin,
    });
    if (!res.ok) {
      throw new Error(`获取二维码失败 (HTTP ${res.status})`);
    }
    const text = await res.text();
    const json = JSON.parse(stripJsonpWrapper(text)) as {
      sign?: string;
      imgurl?: string;
    };
    const sign = json.sign;
    if (!sign) {
      throw new Error('未获取到百度网盘登录二维码，请重试');
    }

    const qrPngEndpoint = new URL('/v2/api/qrcode', BAIDU_QR_GENERATE_API);
    qrPngEndpoint.searchParams.set('sign', sign);
    qrPngEndpoint.searchParams.set('lp', 'pc');

    let qrImageDataUrl = '';
    try {
      const imgRes = await proxyFetch(qrPngEndpoint.toString(), {
        ua: BROWSER_UA,
        referer: baiduPanOrigin,
      });
      if (imgRes.ok) {
        const buf = await imgRes.arrayBuffer();
        if (buf.byteLength > 100) {
          qrImageDataUrl = `data:image/png;base64,${arrayBufferToBase64(buf)}`;
        }
      }
    } catch {
      qrImageDataUrl = '';
    }
    if (!qrImageDataUrl) {
      qrImageDataUrl = await renderQrDataUrl(qrPngEndpoint.toString());
    }

    return {
      provider: 'baidu',
      providerLabel: '百度网盘',
      appHint: '请使用百度网盘 App 扫码登录',
      qrText: qrPngEndpoint.toString(),
      qrImageDataUrl,
      token: sign,
      createdAt: Date.now(),
    };
  }

  if (provider === 'ali') {
    const u = new URL(ALI_QR_GENERATE_API);
    u.searchParams.set('appName', 'aliyun_drive');
    u.searchParams.set('fromSite', '52');
    u.searchParams.set('appEntrance', 'web');
    u.searchParams.set('isMobile', 'false');
    u.searchParams.set('lang', 'zh_CN');
    u.searchParams.set('returnUrl', '');
    u.searchParams.set('bizParams', '');

    const res = await proxyFetch(u.toString(), { ua: BROWSER_UA });
    if (!res.ok) {
      throw new Error(`获取二维码失败 (HTTP ${res.status})`);
    }
    const json = (await res.json()) as {
      content?: {
        data?: {
          codeContent?: string;
          ck?: string;
          t?: number | string;
        };
      };
    };
    const d = json.content?.data;
    if (!d?.codeContent || !d?.ck || d.t === undefined) {
      throw new Error('未获取到阿里云盘登录二维码，请重试');
    }
    const qrImageDataUrl = await renderQrDataUrl(d.codeContent);

    return {
      provider: 'ali',
      providerLabel: '阿里云盘',
      appHint: '请使用阿里云盘 App 扫码登录',
      qrText: d.codeContent,
      qrImageDataUrl,
      token: d.ck,
      ck: d.ck,
      t: String(d.t),
      createdAt: Date.now(),
    };
  }

  if (provider === 'pan123') {
    return {
      provider: 'pan123',
      providerLabel: '123云盘',
      appHint: '使用 123 云盘手机号或账号登录',
      qrText: '',
      qrImageDataUrl: '',
      token: 'pan123-password-auth',
      createdAt: Date.now(),
    };
  }

  const res = await proxyFetch(BILI_QR_GENERATE_API, { ua: BROWSER_UA });
  if (!res.ok) {
    throw new Error(`获取二维码失败 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    code?: number;
    data?: { url?: string; qrcode_key?: string };
  };
  const qrUrl = json.data?.url;
  const qrKey = json.data?.qrcode_key;
  if (!qrUrl || !qrKey) {
    throw new Error('未获取到哔哩哔哩登录二维码，请重试');
  }
  const qrImageDataUrl = await renderQrDataUrl(qrUrl);

  return {
    provider: 'bili',
    providerLabel: '哔哩哔哩',
    appHint: '请使用哔哩哔哩 App 扫码登录',
    qrText: qrUrl,
    qrImageDataUrl,
    token: qrKey,
    createdAt: Date.now(),
  };
}

export async function pollCloudQrSession(session: QrLoginSession): Promise<QrPollOutcome> {
  if (session.provider === 'pan123') {
    return { state: 'waiting', message: '请输入账号与密码登录' };
  }

  if (session.provider === 'quark') {
    const u = new URL(QUARK_QR_POLL_API);
    u.searchParams.set('pr', 'ucpro');
    u.searchParams.set('fr', 'pc');
    u.searchParams.set('sys', 'win32');
    u.searchParams.set('client_id', '386');
    u.searchParams.set('v', '1.2');
    u.searchParams.set('uc_param_str', 'utprfr');
    u.searchParams.set('token', session.token);
    u.searchParams.set('request_id', makeRequestId());

    const res = await proxyFetch(u.toString(), {
      ua: QUARK_PC_UA,
      referer: QUARK_REFERER,
    });
    const json = (await res.json()) as {
      status?: number;
      message?: string;
      data?: { members?: { service_ticket?: string } };
    };

    if (json.status === 50004001) {
      return { state: 'waiting', message: '请使用夸克 App 扫码登录' };
    }
    if (json.status === 50004003) {
      return { state: 'scanned', message: '已扫码，请在手机上点击确认登录' };
    }
    if (json.status === 50004002) {
      return { state: 'expired', message: '二维码已过期，请刷新重试' };
    }

    if (json.status === 2000000 && json.data?.members?.service_ticket) {
      const ticket = json.data.members.service_ticket;
      const infoUrl = new URL(QUARK_ACCOUNT_INFO_API);
      infoUrl.searchParams.set('st', ticket);
      infoUrl.searchParams.set('lw', 'scan');

      const infoRes = await proxyFetch(infoUrl.toString(), {
        ua: QUARK_PC_UA,
        referer: QUARK_REFERER,
        captureCookies: true,
      });
      const step1Cookies = infoRes.headers.get('X-TVBox-Set-Cookie') || '';
      const infoJson = (await infoRes.json().catch(() => ({}))) as {
        data?: { nickname?: string; mobile?: string };
      };

      const configUrl = new URL('config?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
      const configRes = await proxyFetch(configUrl, {
        ua: QUARK_PC_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie: step1Cookies,
        captureCookies: true,
      });
      const step2Cookies = mergeTwoCookieStrings(
        step1Cookies,
        configRes.headers.get('X-TVBox-Set-Cookie') || ''
      );

      const flushUrl = new URL('auth/pc/flush?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
      const flushRes = await proxyFetch(flushUrl, {
        ua: QUARK_PC_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie: step2Cookies,
        captureCookies: true,
      });
      const fullCookie = mergeTwoCookieStrings(
        step2Cookies,
        flushRes.headers.get('X-TVBox-Set-Cookie') || ''
      );

      if (!fullCookie.includes('__pus')) {
        return { state: 'error', message: '登录凭证获取未完成，请重试' };
      }

      const nickname = infoJson.data?.nickname || infoJson.data?.mobile || '夸克用户';
      saveCloudCredentials({
        quarkCookie: fullCookie,
        quarkNickname: nickname,
      });

      return {
        state: 'confirmed',
        message: `登录成功（${nickname}）`,
        nickname,
      };
    }

    return { state: 'waiting', message: '请使用夸克 App 扫码登录' };
  }

  if (session.provider === 'uc') {
    const u = new URL('/cas/ajax/getServiceTicketByQrcodeToken', UC_OPEN_CAS_BASE);
    u.searchParams.set('__t', String(Date.now()));

    const pollBody = new URLSearchParams();
    pollBody.set('client_id', '381');
    pollBody.set('v', '1.2');
    pollBody.set('token', session.token);
    pollBody.set('request_id', makeRequestId());

    let res = await proxyFetch(u.toString(), {
      method: 'POST',
      ua: BROWSER_UA,
      origin: 'https://broccoli.uc.cn',
      referer: UC_SCAN_LOGIN_IFRAME,
      contentType: 'application/x-www-form-urlencoded',
      body: pollBody.toString(),
    }).catch(() => null);

    if (!res || !res.ok) {
      const getPollUrl = new URL('/cas/ajax/getServiceTicketByQrcodeToken', UC_OPEN_CAS_BASE);
      getPollUrl.searchParams.set('client_id', '381');
      getPollUrl.searchParams.set('v', '1.2');
      getPollUrl.searchParams.set('token', session.token);
      getPollUrl.searchParams.set('request_id', makeRequestId());
      res = await proxyFetch(getPollUrl.toString(), {
        ua: BROWSER_UA,
        referer: UC_DRIVE_REFERER,
      });
    }

    const json = (await res.json().catch(() => ({}))) as {
      status?: number;
      data?: { members?: { service_ticket?: string } };
    };

    if (json.status === 50004001) {
      return { state: 'waiting', message: '请使用 UC 浏览器扫码确认登录' };
    }
    if (json.status === 50004003) {
      return { state: 'scanned', message: '已扫码，请在手机上点击确认登录' };
    }
    if (json.status === 50004002) {
      return { state: 'expired', message: '二维码已过期，请刷新重试' };
    }

    if (json.status === 2000000 && json.data?.members?.service_ticket) {
      const ticket = json.data.members.service_ticket;

      // Step 0: Bootstrap ctoken from drive.uc.cn root so /account/info ticket exchange succeeds cleanly
      let cookieAcc = '';
      const bootRes = await proxyFetch(UC_DRIVE_REFERER, {
        ua: BROWSER_UA,
        captureCookies: true,
      }).catch(() => null);
      if (bootRes) {
        cookieAcc = mergeTwoCookieStrings(
          cookieAcc,
          bootRes.headers.get('X-TVBox-Set-Cookie') || ''
        );
      }

      // Step 1: Exchange CAS service_ticket via official drive.uc.cn/account/info?st=<ticket>
      // (per official uc-cloud-drive-login-static-page bootstrap: do NOT send fr=pc&platform=pc,
      // which caused UC to return an unauthenticated guest UDRIVE_TRANSFER_SESS cookie!)
      const pcInfoUrl = new URL('/account/info', UC_DRIVE_ORIGIN);
      pcInfoUrl.searchParams.set('st', ticket);

      const infoRes = await proxyFetch(pcInfoUrl.toString(), {
        ua: BROWSER_UA,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie: cookieAcc || undefined,
        captureCookies: true,
      });
      cookieAcc = mergeTwoCookieStrings(
        cookieAcc,
        infoRes.headers.get('X-TVBox-Set-Cookie') || ''
      );
      let infoJson = (await infoRes.json().catch(() => ({}))) as {
        success?: boolean;
        code?: string | number;
        data?: { nickname?: string; mobile?: string };
      };

      const hasWebOrDriveAuth = (ck: string) =>
        /(?:^|;\s*)(?:__pus|__puus|_UP_A4A_11_|_UP_D_|__kp|__uid)=/i.test(ck);

      if (!hasWebOrDriveAuth(cookieAcc) && infoJson.code !== 'AUTH_ERROR') {
        const scanInfoUrl = new URL('/account/info', UC_DRIVE_ORIGIN);
        scanInfoUrl.searchParams.set('st', ticket);
        scanInfoUrl.searchParams.set('lw', 'scan');
        const scanRes = await proxyFetch(scanInfoUrl.toString(), {
          ua: UC_PC_UA,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie: cookieAcc || undefined,
          captureCookies: true,
        });
        cookieAcc = mergeTwoCookieStrings(
          cookieAcc,
          scanRes.headers.get('X-TVBox-Set-Cookie') || ''
        );
        const scanJson = (await scanRes.json().catch(() => ({}))) as {
          success?: boolean;
          code?: string | number;
          data?: { nickname?: string; mobile?: string };
        };
        if (!infoJson.data?.nickname && scanJson.data) {
          infoJson = scanJson;
        }
      }

      // Step 2: Initialize clouddrive member & config on pc-api.uc.cn (try UC_PC_UA, fallback BROWSER_UA)
      for (const ep of [
        '/1/clouddrive/member?pr=UCBrowser&fr=pc&fetch_subscribe=true&_ch=home',
        '/1/clouddrive/config?pr=UCBrowser&fr=pc',
      ]) {
        const targetUrl = new URL(ep, UC_PC_API_BASE).toString();
        let stepRes = await proxyFetch(targetUrl, {
          ua: UC_PC_UA,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie: cookieAcc,
          captureCookies: true,
        }).catch(() => null);
        if (stepRes && stepRes.status === 401) {
          stepRes = await proxyFetch(targetUrl, {
            ua: BROWSER_UA,
            origin: UC_DRIVE_ORIGIN,
            referer: UC_DRIVE_REFERER,
            cookie: cookieAcc,
            captureCookies: true,
          }).catch(() => null);
        }
        if (stepRes) {
          cookieAcc = mergeTwoCookieStrings(
            cookieAcc,
            stepRes.headers.get('X-TVBox-Set-Cookie') || ''
          );
        }
      }

      // Step 3: Critical `/1/clouddrive/auth/pc/flush` call to mint `__puus` for playback & OSS callbacks!
      const flushUrl = new URL('/1/clouddrive/auth/pc/flush?pr=UCBrowser&fr=pc', UC_PC_API_BASE);
      let flushRes = await proxyFetch(flushUrl.toString(), {
        ua: UC_PC_UA,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie: cookieAcc,
        captureCookies: true,
      }).catch(() => null);
      if (flushRes && flushRes.status === 401) {
        flushRes = await proxyFetch(flushUrl.toString(), {
          ua: BROWSER_UA,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie: cookieAcc,
          captureCookies: true,
        }).catch(() => null);
      }
      if (flushRes) {
        cookieAcc = mergeTwoCookieStrings(
          cookieAcc,
          flushRes.headers.get('X-TVBox-Set-Cookie') || ''
        );
      }

      // Step 4: Verify live drive session via `/1/clouddrive/file/sort` and capture rotated `__puus`
      const sortUrl = new URL(
        '/1/clouddrive/file/sort?pr=UCBrowser&fr=pc&pdir_fid=0&_page=1&_size=20&_fetch_total=1&_fetch_sub_dirs=0&_sort=file_type:asc,updated_at:desc',
        UC_PC_API_BASE
      );
      let sortRes = await proxyFetch(sortUrl.toString(), {
        ua: UC_PC_UA,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie: cookieAcc,
        captureCookies: true,
      });
      if (sortRes.status === 401) {
        sortRes = await proxyFetch(sortUrl.toString(), {
          ua: BROWSER_UA,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie: cookieAcc,
          captureCookies: true,
        });
      }
      const fullCookie = mergeTwoCookieStrings(
        cookieAcc,
        sortRes.headers.get('X-TVBox-Set-Cookie') || ''
      );
      const sortText = await sortRes.text().catch(() => '');
      let sortJson: { status?: number; code?: number } = {};
      try {
        sortJson = JSON.parse(sortText) as typeof sortJson;
      } catch {
        sortJson = {};
      }

      const sortAuthedOk =
        sortRes.status === 200 &&
        sortJson.code === 0 &&
        !/<!doctype|<html/i.test(sortText);
      const sortExplicitlyUnauthed =
        sortRes.status === 401 ||
        sortJson.status === 401 ||
        sortJson.code === 401 ||
        sortJson.code === 41001 ||
        sortJson.code === 31001 ||
        /<!doctype|<html/i.test(sortText);

      const sessionValid =
        !sortExplicitlyUnauthed && hasWebOrDriveAuth(fullCookie) && (sortAuthedOk || fullCookie.includes('__puus='));

      if (!sessionValid) {
        return { state: 'error', message: 'UC 网盘登录凭证交换未完成，请刷新二维码重试' };
      }

      const nickname = infoJson.data?.nickname || infoJson.data?.mobile || 'UC用户';
      saveCloudCredentials({
        ucCookie: fullCookie,
        ucNickname: nickname,
      });
      return {
        state: 'confirmed',
        message: `登录成功（${nickname}）`,
        nickname,
      };
    }

    return { state: 'waiting', message: '请使用 UC 浏览器扫码确认登录' };
  }

  if (session.provider === 'baidu') {
    const baiduPanOrigin = new URL('/', BAIDU_PAN_REF_URL).origin;
    const pollUrl = new URL('/channel/unicast', BAIDU_QR_GENERATE_API);
    pollUrl.searchParams.set('channel_id', session.token);
    pollUrl.searchParams.set('tpl', 'netdisk');
    pollUrl.searchParams.set('apiver', 'v3');
    pollUrl.searchParams.set('tt', String(Date.now()));
    pollUrl.searchParams.set('callback', '');

    const res = await proxyFetch(pollUrl.toString(), {
      ua: BROWSER_UA,
      referer: baiduPanOrigin,
    });
    const rawText = await res.text();
    const outer = JSON.parse(stripJsonpWrapper(rawText)) as {
      errno?: number;
      channel_v?: string;
    };

    if (outer.errno !== 0 || !outer.channel_v) {
      return { state: 'waiting', message: '请使用百度网盘 App 扫码登录' };
    }

    const inner = JSON.parse(outer.channel_v) as {
      status?: number;
      v?: string;
    };

    if (inner.status === 1) {
      return { state: 'scanned', message: '已扫码，请在手机上点击确认登录' };
    }
    if (inner.status === 2) {
      return { state: 'expired', message: '二维码已过期，请刷新重试' };
    }

    if (inner.status === 0 && inner.v) {
      const diskMainUrl = new URL('/disk/main', BAIDU_PAN_REF_URL).toString();
      const loginUrl = new URL('/v3/login/main/qrbdusslogin', BAIDU_QR_GENERATE_API);
      loginUrl.searchParams.set('v', String(Date.now()));
      loginUrl.searchParams.set('bduss', inner.v);
      loginUrl.searchParams.set('u', diskMainUrl);
      loginUrl.searchParams.set('loginVersion', 'v5');
      loginUrl.searchParams.set('qrcode', '1');
      loginUrl.searchParams.set('tpl', 'netdisk');
      loginUrl.searchParams.set('apiver', 'v3');
      loginUrl.searchParams.set('tt', String(Date.now()));

      const exRes = await proxyFetch(loginUrl.toString(), {
        ua: BROWSER_UA,
        referer: baiduPanOrigin,
        captureCookies: true,
      });
      const headerCookies = exRes.headers.get('X-TVBox-Set-Cookie') || '';
      const exBody = await exRes.text();

      const bdussMatch = exBody.match(/"bduss"\s*:\s*"([^"]+)"/i);
      const stokenMatch =
        exBody.match(/netdisk#([0-9a-f]{32,128})/i) ||
        exBody.match(/"stoken"\s*:\s*"([^"]+)"/i);
      const userMatch =
        exBody.match(/"displayname"\s*:\s*"([^"]+)"/i) ||
        exBody.match(/"username"\s*:\s*"([^"]+)"/i);

      const extractedPairs: string[] = [];
      if (bdussMatch?.[1]) extractedPairs.push(`BDUSS=${bdussMatch[1]}`);
      if (stokenMatch?.[1]) extractedPairs.push(`STOKEN=${stokenMatch[1]}`);

      const fullCookie = mergeTwoCookieStrings(headerCookies, extractedPairs.join('; '));
      if (!/BDUSS=/i.test(fullCookie)) {
        return { state: 'error', message: '登录凭证获取未完成，请重新扫码' };
      }

      const nickname = userMatch?.[1] || '百度网盘用户';
      saveCloudCredentials({
        baiduCookie: fullCookie,
        baiduNickname: nickname,
      });

      return {
        state: 'confirmed',
        message: `登录成功（${nickname}）`,
        nickname,
      };
    }

    return { state: 'waiting', message: '请使用百度网盘 App 扫码登录' };
  }

  if (session.provider === 'ali') {
    const queryEndpoint = ALI_QR_GENERATE_API.replace('/generate.do', '/query.do');
    const bodyParams = new URLSearchParams();
    bodyParams.set('ck', session.ck || session.token);
    bodyParams.set('t', session.t || '');
    bodyParams.set('appName', 'aliyun_drive');
    bodyParams.set('fromSite', '52');
    bodyParams.set('appEntrance', 'web');
    bodyParams.set('isMobile', 'false');
    bodyParams.set('lang', 'zh_CN');

    const res = await proxyFetch(queryEndpoint, {
      method: 'POST',
      ua: BROWSER_UA,
      contentType: 'application/x-www-form-urlencoded',
      body: bodyParams.toString(),
    });
    const json = (await res.json()) as {
      content?: {
        data?: {
          qrCodeStatus?: string;
          bizExt?: string;
        };
      };
    };

    const st = json.content?.data?.qrCodeStatus;
    if (!st || st === 'NEW') {
      return { state: 'waiting', message: '请使用阿里云盘 App 扫码登录' };
    }
    if (st === 'SCANED') {
      return { state: 'scanned', message: '已扫码，请在手机上点击确认登录' };
    }
    if (st === 'EXPIRED' || st === 'CANCELED') {
      return { state: 'expired', message: '二维码已过期，请刷新重试' };
    }
    if (st === 'CONFIRMED' && json.content?.data?.bizExt) {
      try {
        const bin = atob(json.content.data.bizExt);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        let decodedText = '';
        try {
          decodedText = new TextDecoder('gbk').decode(bytes);
        } catch {
          decodedText = new TextDecoder('utf-8').decode(bytes);
        }
        const biz = JSON.parse(decodedText) as {
          pds_login_result?: {
            refreshToken?: string;
            nickName?: string;
            userName?: string;
          };
        };
        const refreshToken = biz.pds_login_result?.refreshToken;
        if (!refreshToken) {
          return { state: 'error', message: '未获取到阿里云盘授权令牌，请重试' };
        }
        const nickname =
          biz.pds_login_result?.nickName || biz.pds_login_result?.userName || '阿里云盘用户';
        saveCloudCredentials({
          aliRefreshToken: refreshToken,
          aliNickname: nickname,
        });
        return {
          state: 'confirmed',
          message: `登录成功（${nickname}）`,
          nickname,
        };
      } catch {
        return { state: 'error', message: '解析登录凭证失败，请重试' };
      }
    }

    return { state: 'waiting', message: '请使用阿里云盘 App 扫码登录' };
  }

  const u = new URL(BILI_QR_POLL_API);
  u.searchParams.set('qrcode_key', session.token);

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    captureCookies: true,
  });
  const captured = res.headers.get('X-TVBox-Set-Cookie') || '';
  const json = (await res.json()) as {
    data?: {
      code?: number;
      message?: string;
      url?: string;
    };
  };

  const code = json.data?.code;
  if (code === 86101) {
    return { state: 'waiting', message: '请使用哔哩哔哩 App 扫码登录' };
  }
  if (code === 86090) {
    return { state: 'scanned', message: '已扫码，请在手机上点击确认登录' };
  }
  if (code === 86038) {
    return { state: 'expired', message: '二维码已过期，请刷新重试' };
  }
  if (code === 0) {
    let cookieStr = captured;
    if (!cookieStr.includes('SESSDATA') && json.data?.url) {
      try {
        const cb = new URL(json.data.url);
        const pairs: string[] = [];
        for (const key of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5']) {
          const val = cb.searchParams.get(key);
          if (val) pairs.push(`${key}=${val}`);
        }
        cookieStr = mergeTwoCookieStrings(cookieStr, pairs.join('; '));
      } catch {
        // ignore
      }
    }

    const uidMatch = cookieStr.match(/DedeUserID=([^;]+)/);
    const nickname = uidMatch ? `UID:${uidMatch[1]}` : '哔哩哔哩用户';
    saveCloudCredentials({
      biliCookie: cookieStr,
      biliNickname: nickname,
    });
    return {
      state: 'confirmed',
      message: `登录成功（${nickname}）`,
      nickname,
    };
  }

  return { state: 'waiting', message: '等待扫码…' };
}

export interface QuarkCloudFileEntry {
  fid: string;
  fileName: string;
  isDir: boolean;
  sizeBytes: number;
  updatedAt: number;
  isVideo: boolean;
  /** Optional extra path or driveId for Baidu/Ali direct playback */
  extraId?: string;
}

const DRIVE_VIDEO_EXT_RE = /\.(mkv|mp4|m3u8|ts|flv|mov|avi|webm|m4v|mpg|mpeg)$/i;

export async function listMyQuarkDriveFiles(pdirFid = '0'): Promise<QuarkCloudFileEntry[]> {
  const cookie = getCloudCredentials().quarkCookie.trim();
  if (!cookie) {
    throw new Error('[AUTH_REQUIRED:quark] 请先登录夸克网盘');
  }

  const sortUrl = new URL('file/sort', QUARK_DRIVE_BASE);
  sortUrl.searchParams.set('pr', 'ucpro');
  sortUrl.searchParams.set('fr', 'pc');
  sortUrl.searchParams.set('uc_param_str', '');
  sortUrl.searchParams.set('pdir_fid', pdirFid);
  sortUrl.searchParams.set('_page', '1');
  sortUrl.searchParams.set('_size', '100');
  sortUrl.searchParams.set('_fetch_total', '1');
  sortUrl.searchParams.set('_fetch_sub_dirs', '0');
  sortUrl.searchParams.set('_sort', 'file_type:asc,updated_at:desc');

  const res = await proxyFetch(sortUrl.toString(), {
    ua: QUARK_PC_UA,
    origin: QUARK_ORIGIN,
    referer: QUARK_REFERER,
    cookie,
  });

  const json = (await res.json()) as {
    status?: number;
    code?: number;
    message?: string;
    data?: {
      list?: Array<{
        fid: string;
        file_name: string;
        dir?: boolean;
        file?: boolean;
        file_type?: number;
        size?: number;
        updated_at?: number;
      }>;
    };
  };

  if (res.status === 401 || json.code === 401 || json.code === 41001 || json.status === 401) {
    throw new Error('[AUTH_REQUIRED:quark] 夸克网盘登录已过期，请重新登录');
  }

  const list = json.data?.list || [];
  return list.map((item) => {
    const isDir = item.dir === true || (item.file === false && item.dir !== false);
    const isVideo = !isDir && DRIVE_VIDEO_EXT_RE.test(item.file_name);
    return {
      fid: item.fid,
      fileName: item.file_name,
      isDir,
      sizeBytes: Number(item.size || 0),
      updatedAt: Number(item.updated_at || 0),
      isVideo,
    };
  });
}

export async function listMyBaiduDriveFiles(dirPath = '/'): Promise<QuarkCloudFileEntry[]> {
  const cookie = getCloudCredentials().baiduCookie.trim();
  if (!cookie) {
    throw new Error('[AUTH_REQUIRED:baidu] 请先登录百度网盘');
  }
  const baiduOrigin = new URL('/', BAIDU_PAN_REF_URL).origin;
  const listUrl = new URL('/api/list', BAIDU_PAN_REF_URL);
  listUrl.searchParams.set('dir', dirPath || '/');
  listUrl.searchParams.set('order', 'time');
  listUrl.searchParams.set('desc', '1');
  listUrl.searchParams.set('num', '100');
  listUrl.searchParams.set('page', '1');
  listUrl.searchParams.set('web', '1');
  listUrl.searchParams.set('channel', 'chunlei');
  listUrl.searchParams.set('app_id', '250528');
  listUrl.searchParams.set('clienttype', '0');

  const res = await proxyFetch(listUrl.toString(), {
    ua: BROWSER_UA,
    origin: baiduOrigin,
    referer: `${baiduOrigin}/disk/main`,
    cookie,
  });
  const json = (await res.json().catch(() => ({}))) as {
    errno?: number;
    list?: Array<{
      fs_id: string | number;
      server_filename: string;
      path: string;
      isdir: number;
      size?: number;
      server_mtime?: number;
    }>;
  };
  if (json.errno === -6 || res.status === 401) {
    throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
  }

  return (json.list || []).map((item) => {
    const isDir = Number(item.isdir) === 1;
    const isVideo = !isDir && DRIVE_VIDEO_EXT_RE.test(item.server_filename);
    return {
      fid: item.path,
      fileName: item.server_filename,
      isDir,
      sizeBytes: Number(item.size || 0),
      updatedAt: Number(item.server_mtime || 0),
      isVideo,
      extraId: item.path,
    };
  });
}

export async function listMyAliDriveFiles(parentFileId = 'root'): Promise<QuarkCloudFileEntry[]> {
  const refreshToken = getCloudCredentials().aliRefreshToken.trim();
  if (!refreshToken) {
    throw new Error('[AUTH_REQUIRED:ali] 请先登录阿里云盘');
  }

  const authRes = await proxyFetch('https://auth.aliyundrive.com/v2/account/token', {
    method: 'POST',
    ua: BROWSER_UA,
    contentType: 'application/json',
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: refreshToken }),
  });
  const authJson = (await authRes.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    default_drive_id?: string;
    resource_drive_id?: string;
  };
  if (!authJson.access_token) {
    throw new Error('[AUTH_REQUIRED:ali] 阿里云盘登录已过期，请重新登录');
  }
  if (authJson.refresh_token && authJson.refresh_token !== refreshToken) {
    saveCloudCredentials({ aliRefreshToken: authJson.refresh_token });
  }

  const driveId = authJson.default_drive_id || authJson.resource_drive_id || '';
  if (!driveId) return [];

  const listRes = await proxyFetch('https://api.alipan.com/adrive/v3/file/list', {
    method: 'POST',
    ua: BROWSER_UA,
    origin: 'https://www.alipan.com',
    referer: 'https://www.alipan.com/',
    contentType: 'application/json',
    extraHeaders: { Authorization: `Bearer ${authJson.access_token}` },
    body: JSON.stringify({
      drive_id: driveId,
      parent_file_id: parentFileId || 'root',
      limit: 100,
      order_by: 'updated_at',
      order_direction: 'DESC',
    }),
  });
  const listJson = (await listRes.json().catch(() => ({}))) as {
    items?: Array<{
      file_id: string;
      name: string;
      type: string;
      size?: number;
      updated_at?: string;
    }>;
  };
  return (listJson.items || []).map((item) => {
    const isDir = item.type === 'folder';
    const isVideo = !isDir && DRIVE_VIDEO_EXT_RE.test(item.name);
    return {
      fid: item.file_id,
      fileName: item.name,
      isDir,
      sizeBytes: Number(item.size || 0),
      updatedAt: item.updated_at ? Date.parse(item.updated_at) || 0 : 0,
      isVideo,
      extraId: driveId,
    };
  });
}
