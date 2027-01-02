<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import bundledQuarkShares from '../../../quark-shares.json';
import versions from '../../../versions.json';

const WEB_APP_URL = 'https://auvtv.bbroot.com';
const QUARK_SHARES_API_URL = `${WEB_APP_URL}/api/release/quark-shares.json`;
const GITHUB_RELEASES_URL = 'https://github.com/a1245582339/AUV-TV/releases';

type DetectedPlatform = 'macos' | 'windows' | 'android' | 'linux' | 'ios' | null;
type MacArch = 'arm64' | 'intel';

interface QuarkSlotEntry {
  slot: string;
  fileName?: string;
  version?: string;
  shareUrl?: string;
}

const detectedPlatform = ref<DetectedPlatform>(null);
const detectedMacArch = ref<MacArch>('arm64');
const liveQuarkSlots = ref<Record<string, QuarkSlotEntry>>(
  (bundledQuarkShares?.slots as Record<string, QuarkSlotEntry> | undefined) || {}
);

function detectMacArchitecture(): void {
  if (typeof navigator === 'undefined') return;
  const uaData = (
    navigator as Navigator & {
      userAgentData?: {
        getHighEntropyValues?: (hints: string[]) => Promise<{ architecture?: string }>;
      };
    }
  ).userAgentData;

  if (typeof uaData?.getHighEntropyValues === 'function') {
    void uaData
      .getHighEntropyValues(['architecture'])
      .then((vals) => {
        const arch = (vals?.architecture || '').toLowerCase();
        if (arch.includes('x86') || arch.includes('amd64')) {
          detectedMacArch.value = 'intel';
        } else if (arch.includes('arm')) {
          detectedMacArch.value = 'arm64';
        }
      })
      .catch(() => {});
    return;
  }

  // Fallback for Safari on macOS via WebGL GPU renderer hint
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl') ||
      (canvas.getContext('experimental-webgl') as WebGLRenderingContext | null);
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = String(
        ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
      ).toLowerCase();
      if (renderer.includes('intel') || renderer.includes('amd') || renderer.includes('radeon')) {
        detectedMacArch.value = 'intel';
      } else if (renderer.includes('apple m') || renderer.includes('apple gpu')) {
        detectedMacArch.value = 'arm64';
      }
    }
  } catch {
    // Keep arm64 default
  }
}

onMounted(() => {
  if (typeof navigator === 'undefined') return;
  const ua = (navigator.userAgent || '').toLowerCase();
  const platform = (
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ||
    navigator.platform ||
    ''
  ).toLowerCase();

  if (/iphone|ipad|ipod/.test(ua) || (platform.includes('mac') && navigator.maxTouchPoints > 1)) {
    detectedPlatform.value = 'ios';
  } else if (/android/.test(ua)) {
    detectedPlatform.value = 'android';
  } else if (platform.includes('mac') || ua.includes('mac os')) {
    detectedPlatform.value = 'macos';
    detectMacArchitecture();
  } else if (platform.includes('win') || ua.includes('windows')) {
    detectedPlatform.value = 'windows';
  } else if (platform.includes('linux') || ua.includes('linux')) {
    detectedPlatform.value = 'linux';
  }

  void fetch(QUARK_SHARES_API_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { slots?: Record<string, QuarkSlotEntry> } | null) => {
      if (data?.slots && typeof data.slots === 'object') {
        liveQuarkSlots.value = {
          ...liveQuarkSlots.value,
          ...data.slots,
        };
      }
    })
    .catch(() => {});
});

interface DownloadButton {
  label: string;
  sub: string;
  fileName?: string;
  href: string;
  primary?: boolean;
}

interface PlatformCard {
  id: 'android' | 'android-tv' | 'macos' | 'windows' | 'linux' | 'web';
  name: string;
  tagline: string;
  version: string;
  recommendedFor?: DetectedPlatform;
  buttons: DownloadButton[];
  note: string;
}

const androidVer = versions.android.version;
const macVer = versions.macos.version;
const winVer = versions.windows.version;
const linuxVer = versions.linux.version;
const webVer = versions.web;

function resolvePerFileQuarkHref(slot: string, expectedVersion?: string): string {
  const hit = liveQuarkSlots.value[slot];
  if (
    hit?.shareUrl &&
    /^https:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9]+$/.test(hit.shareUrl) &&
    (!expectedVersion || !hit.version || hit.version === expectedVersion)
  ) {
    return hit.shareUrl;
  }
  return `${WEB_APP_URL}/api/release/quark/${encodeURIComponent(slot)}`;
}

function resolveFileNameForSlot(slot: string, fallbackFileName: string): string {
  return liveQuarkSlots.value[slot]?.fileName || fallbackFileName;
}

const cards = computed<PlatformCard[]>(() => [
  {
    id: 'macos',
    name: 'macOS',
    tagline: '苹果电脑桌面客户端 · 原生硬件解码',
    version: `v${macVer}`,
    recommendedFor: 'macos',
    buttons: [
      {
        label: 'Apple 芯片（M1–M4）',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'macos-applesilicon-m1-m4.dmg',
          `AUV-v${macVer}-macOS-AppleSilicon-M1-M4.dmg`
        ),
        href: resolvePerFileQuarkHref('macos-applesilicon-m1-m4.dmg', macVer),
        primary: true,
      },
      {
        label: 'Intel 芯片',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot('macos-intel.dmg', `AUV-v${macVer}-macOS-Intel.dmg`),
        href: resolvePerFileQuarkHref('macos-intel.dmg', macVer),
      },
    ],
    note: '支持 macOS 12 及以上版本，支持原生 HDR、加密离线缓存与网盘 4K 满速播放',
  },
  {
    id: 'windows',
    name: 'Windows',
    tagline: 'Windows 10 / 11 桌面客户端',
    version: `v${winVer}`,
    recommendedFor: 'windows',
    buttons: [
      {
        label: 'Windows 64 位（推荐）',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'windows-64bit-setup.exe',
          `AUV-v${winVer}-Windows-64bit-Setup.exe`
        ),
        href: resolvePerFileQuarkHref('windows-64bit-setup.exe', winVer),
        primary: true,
      },
      {
        label: 'MSI 标准安装包',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'windows-64bit-msi.msi',
          `AUV-v${winVer}-Windows-64bit-MSI.msi`
        ),
        href: resolvePerFileQuarkHref('windows-64bit-msi.msi', winVer),
      },
    ],
    note: '内置 libmpv 播放核心，支持加密离线缓存、多端同步与自动更新',
  },
  {
    id: 'android',
    name: 'Android 手机 / 平板',
    tagline: '原生触屏版 · 支持离线缓存、弹幕、手势与追更提醒',
    version: `v${androidVer}`,
    recommendedFor: 'android',
    buttons: [
      {
        label: 'Android 64 位 APK',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'android-phone-tablet-arm64.apk',
          `AUV-v${androidVer}-Android-Phone-Tablet-arm64.apk`
        ),
        href: resolvePerFileQuarkHref('android-phone-tablet-arm64.apk', androidVer),
        primary: true,
      },
    ],
    note: '适配华为 / 小米 / OPPO / vivo / 荣耀 / 三星等主流安卓手机和平板',
  },
  {
    id: 'android-tv',
    name: 'Android 电视 / 盒子',
    tagline: '客厅遥控器大屏版 · 适配新款与老机顶盒',
    version: `v${androidVer}`,
    buttons: [
      {
        label: '64 位新款电视 / 投影',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'androidtv-64bit-arm64.apk',
          `AUV-v${androidVer}-AndroidTV-64bit-arm64.apk`
        ),
        href: resolvePerFileQuarkHref('androidtv-64bit-arm64.apk', androidVer),
        primary: true,
      },
      {
        label: '32 位老电视 / 盒子',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'androidtv-32bit-armv7.apk',
          `AUV-v${androidVer}-AndroidTV-32bit-armv7.apk`
        ),
        href: resolvePerFileQuarkHref('androidtv-32bit-armv7.apk', androidVer),
      },
    ],
    note: '支持 6 位匹配码免打字同步片源与历史，老款 1G/2G 盒子推荐 32 位版',
  },
  {
    id: 'linux',
    name: 'Linux',
    tagline: 'Ubuntu / Debian 与通用桌面发行版',
    version: `v${linuxVer}`,
    recommendedFor: 'linux',
    buttons: [
      {
        label: 'AppImage 通用版',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'linux-64bit.appimage',
          `AUV-v${linuxVer}-Linux-64bit.AppImage`
        ),
        href: resolvePerFileQuarkHref('linux-64bit.appimage', linuxVer),
        primary: true,
      },
      {
        label: 'Ubuntu / Debian (.deb)',
        sub: '夸克网盘下载',
        fileName: resolveFileNameForSlot(
          'linux-64bit-ubuntu-debian.deb',
          `AUV-v${linuxVer}-Linux-64bit-Ubuntu-Debian.deb`
        ),
        href: resolvePerFileQuarkHref('linux-64bit-ubuntu-debian.deb', linuxVer),
      },
    ],
    note: '64 位 x86_64 架构，支持免安装运行或系统包安装',
  },
  {
    id: 'web',
    name: '在线网页版 / iOS',
    tagline: 'iPhone / iPad / 任意浏览器打开即看',
    version: `v${webVer}`,
    recommendedFor: 'ios',
    buttons: [
      {
        label: '立即打开在线网页版',
        sub: 'auvtv.bbroot.com',
        href: WEB_APP_URL,
        primary: true,
      },
    ],
    note: '免安装零门槛，支持添加至 iPhone / iPad 主屏幕像 App 一样使用',
  },
]);

const recommendedAction = computed(() => {
  switch (detectedPlatform.value) {
    case 'macos':
      return detectedMacArch.value === 'intel'
        ? {
            label: '下载 macOS Intel 版（夸克网盘）',
            href: resolvePerFileQuarkHref('macos-intel.dmg', macVer),
            external: true,
          }
        : {
            label: '下载 macOS Apple 芯片版（夸克网盘）',
            href: resolvePerFileQuarkHref('macos-applesilicon-m1-m4.dmg', macVer),
            external: true,
          };
    case 'windows':
      return {
        label: '下载 Windows 64 位版（夸克网盘）',
        href: resolvePerFileQuarkHref('windows-64bit-setup.exe', winVer),
        external: true,
      };
    case 'android':
      return {
        label: '下载 Android 手机版（夸克网盘）',
        href: resolvePerFileQuarkHref('android-phone-tablet-arm64.apk', androidVer),
        external: true,
      };
    case 'linux':
      return {
        label: '下载 Linux AppImage 版（夸克网盘）',
        href: resolvePerFileQuarkHref('linux-64bit.appimage', linuxVer),
        external: true,
      };
    case 'ios':
      return { label: '打开在线网页版', href: WEB_APP_URL, external: true };
    default:
      return { label: '选择对应设备下载安装包', href: '#platform-cards', external: false };
  }
});

const directLinks = [
  {
    label: 'Android 手机 64 位 APK',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.android.tag}/AUV-v${androidVer}-Android-Phone-Tablet-arm64.apk`,
  },
  {
    label: 'Android 电视 64 位 APK',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.android.tag}/AUV-v${androidVer}-AndroidTV-64bit-arm64.apk`,
  },
  {
    label: '老电视 / 盒子 32 位 APK',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.android.tag}/AUV-v${androidVer}-AndroidTV-32bit-armv7.apk`,
  },
  {
    label: 'macOS Apple 芯片 (.dmg)',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.macos.tag}/AUV-v${macVer}-macOS-AppleSilicon-M1-M4.dmg`,
  },
  {
    label: 'macOS Intel (.dmg)',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.macos.tag}/AUV-v${macVer}-macOS-Intel.dmg`,
  },
  {
    label: 'Windows 64 位 (.exe)',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.windows.tag}/AUV-v${winVer}-Windows-64bit-Setup.exe`,
  },
  {
    label: 'Linux AppImage',
    href: `https://auvtv.bbroot.com/api/release/download/${versions.linux.tag}/AUV-v${linuxVer}-Linux-64bit.AppImage`,
  },
];
</script>

<template>
  <div class="auv-dl-page">
    <section class="auv-dl-hero">
      <div class="auv-dl-hero-brand">
        <img src="/logo.svg?v=2" alt="地道影视 · AUV" class="auv-dl-hero-logo" width="52" height="52" />
      </div>
      <h1 class="auv-dl-hero-title">下载地道影视 · AUV</h1>
      <p class="auv-dl-hero-sub">
        覆盖手机、客厅电视与电脑全平台，选择你的设备前往夸克网盘免费获取最新版（免提取码）
      </p>
      <div class="auv-dl-hero-actions">
        <a
          :href="recommendedAction.href"
          :target="recommendedAction.external ? '_blank' : undefined"
          :rel="recommendedAction.external ? 'noopener noreferrer' : undefined"
          class="auv-dl-hero-primary"
        >
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          <span>{{ recommendedAction.label }}</span>
        </a>
        <a :href="WEB_APP_URL" target="_blank" rel="noopener noreferrer" class="auv-dl-hero-secondary">
          <span>免安装直接看网页版</span>
        </a>
      </div>
    </section>

    <section id="platform-cards" class="auv-dl-grid" aria-label="选择设备平台下载">
      <article
        v-for="card in cards"
        :key="card.id"
        :id="card.id"
        class="auv-dl-card"
        :class="{ 'is-recommended': detectedPlatform && card.recommendedFor === detectedPlatform }"
      >
        <div class="auv-dl-card-head">
          <div class="auv-dl-platform-icon" :data-platform="card.id" aria-hidden="true">
            <!-- macOS -->
            <svg v-if="card.id === 'macos'" viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
              <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.78-.96 2.84 1.04.08 2.09-.52 2.72-1.3" />
            </svg>
            <!-- Windows -->
            <svg v-else-if="card.id === 'windows'" viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
              <path d="M3 5.55 10.35 4.5v7.05H3V5.55Zm8.45-1.2L21 3v8.55h-9.55V4.35ZM3 12.6h7.35v7.05L3 18.6V12.6Zm8.45 0H21V21l-9.55-1.35V12.6Z" />
            </svg>
            <!-- Android Mobile -->
            <svg v-else-if="card.id === 'android'" viewBox="0 0 24 24" width="26" height="26" fill="currentColor">
              <path d="M17.6 9.48 19.44 6.3a.49.49 0 0 0-.18-.67.49.49 0 0 0-.67.18L16.72 9.05A11.4 11.4 0 0 0 12 8.07c-1.7 0-3.3.35-4.72.98L5.41 5.81a.49.49 0 0 0-.67-.18.49.49 0 0 0-.18.67L6.4 9.48C3.3 11.25 1.28 14.44 1 18h22c-.28-3.56-2.3-6.75-5.4-8.52ZM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z" />
            </svg>
            <!-- Android TV -->
            <svg v-else-if="card.id === 'android-tv'" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="2" y="4" width="20" height="14" rx="2.5" />
              <path d="M8 21h8" />
              <path d="M12 18v3" />
            </svg>
            <!-- Linux -->
            <svg v-else-if="card.id === 'linux'" viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="4 17 10 11 4 5" />
              <line x1="12" y1="19" x2="20" y2="19" />
            </svg>
            <!-- Web / iOS -->
            <svg v-else viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
            </svg>
          </div>
          <div class="auv-dl-card-meta">
            <div class="auv-dl-card-title-row">
              <h2>{{ card.name }}</h2>
              <span class="auv-dl-ver-pill">{{ card.version }}</span>
              <span v-if="detectedPlatform && card.recommendedFor === detectedPlatform" class="auv-dl-rec-pill">当前设备</span>
            </div>
            <p class="auv-dl-card-tagline">{{ card.tagline }}</p>
          </div>
        </div>

        <div class="auv-dl-btn-group">
          <a
            v-for="btn in card.buttons"
            :key="btn.label"
            :href="btn.href"
            target="_blank"
            rel="noopener noreferrer"
            class="auv-dl-platform-btn"
            :class="{ 'is-primary': btn.primary }"
          >
            <div class="auv-dl-btn-text">
              <span class="auv-dl-btn-label">{{ btn.label }}</span>
              <span v-if="btn.fileName" class="auv-dl-btn-file">{{ btn.fileName }}</span>
            </div>
            <span class="auv-dl-btn-arrow" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </span>
          </a>
        </div>

        <p class="auv-dl-card-note">{{ card.note }}</p>
      </article>
    </section>

    <section class="auv-dl-extras">
      <details id="android-install-guide" class="auv-dl-fold" open>
        <summary>安卓安装提示「来源不明 / 未经安全检测 / 纯净模式」放行步骤</summary>
        <div class="auv-dl-fold-body">
          <p class="auv-dl-bypass-intro">
            地道影视为开源自签名安装包，未上架商业应用商店，安装时手机系统会触发常规安全提醒。按下方对应品牌放行一次即可完成安装：
          </p>
          <div class="auv-dl-bypass-grid">
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">华为 / 荣耀（HarmonyOS / MagicOS）</div>
              <ol class="auv-dl-bypass-steps">
                <li>打开 <strong>设置 → 系统和更新 → 纯净模式</strong>，关闭「增强防护」（旧版点退出纯净模式）。</li>
                <li>重新点击 APK，在弹窗勾选「已了解风险」后点 <strong>继续安装</strong> 并验证锁屏密码（鸿蒙 4.2+ 也可点右上角选「单次安装授权」）。</li>
              </ol>
            </div>
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">小米 / 红米（HyperOS / MIUI）</div>
              <ol class="auv-dl-bypass-steps">
                <li>首次安装时先开启下载工具（夸克 / 浏览器 / 文件管理）的 <strong>允许安装未知应用</strong>。</li>
                <li>遇到风险提示页点 <strong>继续安装</strong>；若没有继续按钮，前往安装页右上角设置或 <strong>手机管家 → 设置 → 安全守护</strong> 临时关闭安全守护，装完再开回。</li>
              </ol>
            </div>
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">OPPO / 一加 / 真我（ColorOS）</div>
              <ol class="auv-dl-bypass-steps">
                <li>前往 <strong>设置 → 应用 / 权限与隐私 → 安装未知应用</strong>，允许当前下载工具安装应用。</li>
                <li>返回点击 APK，选择 <strong>仍要安装 / 继续安装</strong> 并输入锁屏密码确认即可。</li>
              </ol>
            </div>
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">vivo / iQOO（OriginOS）</div>
              <ol class="auv-dl-bypass-steps">
                <li>先在系统提示中开启下载工具的 <strong>允许安装未知应用</strong> 权限。</li>
                <li>安装页提示未在应用商店上架或来源不明时，点击底部 <strong>继续安装 / 了解风险并继续</strong>，验证密码即可完成。</li>
              </ol>
            </div>
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">三星 / 原生 Android</div>
              <ol class="auv-dl-bypass-steps">
                <li>开启下载工具的 <strong>允许安装未知应用</strong>。</li>
                <li>若弹出 Google Play Protect 提示，点击 <strong>更多详情 → 仍要安装</strong> 即可继续。</li>
              </ol>
            </div>
            <div class="auv-dl-bypass-card">
              <div class="auv-dl-bypass-brand">安卓电视 / 机顶盒</div>
              <ol class="auv-dl-bypass-steps">
                <li>进入电视 <strong>设置 → 账号与安全 / 通用</strong>，开启 <strong>允许安装未知来源应用</strong>。</li>
                <li>用 U 盘拷贝带 <code>AndroidTV</code> 字样的 APK 安装；老盒子若 64 位提示解析失败，请改用 32 位版。</li>
              </ol>
            </div>
          </div>
        </div>
      </details>

      <details class="auv-dl-fold">
        <summary>电脑端安全提示（Mac / Windows）与多端同步说明</summary>
        <div class="auv-dl-fold-body auv-dl-tips-list">
          <div class="auv-dl-tip-item">
            <strong>如何确认 Mac 是 M 芯片还是 Intel？</strong>
            <p>点击屏幕左上角 🍎 →「关于本机」，看「芯片 / 处理器」一行即可对应选择。</p>
          </div>
          <div class="auv-dl-tip-item">
            <strong>Mac 首次打开提示安全拦截</strong>
            <p>将图标拖入「应用程序」后，若系统拦截，前往「系统设置 → 隐私与安全性」点击「仍要打开」确认一次即可。</p>
          </div>
          <div class="auv-dl-tip-item">
            <strong>Windows 提示「Windows 已保护你的电脑」</strong>
            <p>点击弹窗里的「更多信息」，再点右下角「仍要运行」继续安装。</p>
          </div>
          <div class="auv-dl-tip-item">
            <strong>手机 / 电脑 / 电视一键同步片源与历史</strong>
            <p>在任意两台设备上登录同一个个人网盘，进入「设置 → 我的设备」输入 6 位匹配码即可自动同步片源、追更与观看进度。</p>
          </div>
        </div>
      </details>

      <details class="auv-dl-fold">
        <summary>备用直连与开源仓库（无需夸克网盘）</summary>
        <div class="auv-dl-fold-body">
          <div class="auv-dl-direct-grid">
            <a
              v-for="item in directLinks"
              :key="item.label"
              :href="item.href"
              class="auv-dl-direct-chip"
            >
              {{ item.label }}
            </a>
            <a
              :href="GITHUB_RELEASES_URL"
              target="_blank"
              rel="noopener noreferrer"
              class="auv-dl-direct-chip is-github"
            >
              GitHub Releases 全部版本
            </a>
          </div>
        </div>
      </details>
    </section>
  </div>
</template>
