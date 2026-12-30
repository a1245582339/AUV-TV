import React, { useId } from 'react';
import { Cloud } from 'lucide-react';
import aliLogo from '../assets/netdisk/ali.png';
import baiduLogo from '../assets/netdisk/baidu.png';
import pan123Logo from '../assets/netdisk/pan123.png';
import quarkLogo from '../assets/netdisk/quark.png';
import tianyiLogo from '../assets/netdisk/tianyi.png';
import ucLogo from '../assets/netdisk/uc.png';
import xunleiLogo from '../assets/netdisk/xunlei.png';
import yidongLogo from '../assets/netdisk/yidong.png';
import {
  POSTER_FALLBACK_LABELS,
  type PosterFallbackInput,
  type PosterFallbackKind,
  resolvePosterFallbackKind,
} from '../utils/posterFallback';

interface PosterFallbackArtworkProps extends PosterFallbackInput {
  kind?: PosterFallbackKind;
  compact?: boolean;
}

const AUV_MARK_PATH =
  'M 111.0 103.5 C 195.0 79.4, 317.0 79.4, 401.0 103.5 C 425.0 110.4, 436.2 129.6, 441.2 148.0 C 458.4 210.0, 458.4 302.0, 441.2 364.0 C 436.2 382.4, 425.0 401.6, 401.0 408.5 C 317.0 432.6, 195.0 432.6, 111.0 408.5 C 87.0 401.6, 75.8 382.4, 70.8 364.0 C 53.6 302.0, 53.6 210.0, 70.8 148.0 C 75.8 129.6, 87.0 110.4, 111.0 103.5 Z M 91.6 332.6 L 146.6 200.6 L 172.6 200.6 L 216.1 313.6 L 190.6 313.6 L 183.8 295.8 L 150.1 295.8 L 158.8 274.8 L 175.9 274.8 L 159.6 231.8 L 101.7 372.4 C 105.5 378.8, 114.5 382.3, 127.6 385.6 C 202.0 405.5, 310.0 405.5, 384.4 385.6 C 403.5 380.5, 413.5 365.5, 418.2 344.0 C 430.5 292.0, 430.8 224.0, 420.3 176.4 L 365.3 313.6 L 339.1 313.6 L 294.9 200.6 L 321.4 200.6 L 352.6 282.1 L 409.1 137.4 C 405.5 131.8, 396.8 129.5, 384.4 126.4 C 310.0 106.5, 202.0 106.5, 127.6 126.4 C 108.5 131.5, 98.5 146.5, 93.8 168.0 C 81.5 220.0, 81.2 286.0, 91.6 332.6 Z M 279.5 205.9 L 303.5 260.1 L 303.5 270.6 C 303.5 295.7, 283.1 316.1, 258.0 316.1 C 232.9 316.1, 212.5 295.7, 212.5 270.6 L 212.5 200.6 L 237.5 200.6 L 237.5 270.3 C 237.5 282.4, 246.9 292.2, 258.5 292.2 C 270.1 292.2, 279.5 282.4, 279.5 270.3 Z';

const NETDISK_FALLBACK_LOGO: Partial<Record<PosterFallbackKind, string>> = {
  quark: quarkLogo,
  uc: ucLogo,
  baidu: baiduLogo,
  ali: aliLogo,
  pan123: pan123Logo,
  xunlei: xunleiLogo,
  tianyi: tianyiLogo,
  yidong: yidongLogo,
};

const FallbackEmblem: React.FC<{ kind: PosterFallbackKind; gradId: string; label: string }> = ({
  kind,
  gradId,
  label,
}) => {
  const brandLogo = NETDISK_FALLBACK_LOGO[kind];
  if (brandLogo) {
    return (
      <img
        src={brandLogo}
        alt={label}
        className="tv-fallback-brand-img"
        draggable={false}
      />
    );
  }
  if (kind === 'auv-app') {
    return (
      <svg viewBox="0 0 512 512" className="tv-fallback-svg" aria-hidden="true">
        <defs>
          <linearGradient
            id={gradId}
            gradientUnits="userSpaceOnUse"
            x1="40"
            y1="184"
            x2="472"
            y2="328"
          >
            <stop offset="0%" stopColor="#FF5F03" />
            <stop offset="28%" stopColor="#FA5E1B" />
            <stop offset="42%" stopColor="#F4663B" />
            <stop offset="55%" stopColor="#918070" />
            <stop offset="70%" stopColor="#35C8E4" />
            <stop offset="100%" stopColor="#05D5F0" />
          </linearGradient>
        </defs>
        <path fill={`url(#${gradId})`} fillRule="evenodd" d={AUV_MARK_PATH} />
      </svg>
    );
  }
  return <Cloud className="tv-fallback-svg" strokeWidth={2.2} />;
};

export const PosterFallbackArtwork: React.FC<PosterFallbackArtworkProps> = ({
  kind,
  compact = false,
  ...input
}) => {
  const gradId = useId();
  const resolvedKind = kind || resolvePosterFallbackKind(input);
  const label = POSTER_FALLBACK_LABELS[resolvedKind];
  const hasBrandImg = Boolean(NETDISK_FALLBACK_LOGO[resolvedKind]);

  return (
    <div
      className={`tv-poster-placeholder is-fallback-${resolvedKind}${compact ? ' is-compact' : ''}`}
      data-testid={`poster-fallback-${resolvedKind}`}
      aria-label={label}
    >
      <div className={`tv-poster-fallback-medallion${hasBrandImg ? ' is-brand-img' : ''}`}>
        <FallbackEmblem kind={resolvedKind} gradId={gradId} label={label} />
      </div>
      {!compact && <span className="tv-poster-fallback-label">{label}</span>}
    </div>
  );
};
