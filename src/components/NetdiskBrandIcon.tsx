import React from 'react';
import type { CloudProviderKey } from '../types/tvbox';

interface NetdiskBrandIconProps {
  provider: CloudProviderKey;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const BRAND_LABEL: Record<CloudProviderKey, string> = {
  quark: '夸克网盘',
  uc: 'UC 网盘',
  baidu: '百度网盘',
  ali: '阿里云盘',
  pan123: '123 云盘',
  bili: '哔哩哔哩',
};

/**
 * Authentic brand-colored emblem badge for each supported cloud drive.
 * Used across Settings account cards, netdisk file browser tabs, and multi-device sync pickers.
 */
export const NetdiskBrandIcon: React.FC<NetdiskBrandIconProps> = ({
  provider,
  size = 'md',
  className = '',
}) => {
  return (
    <span
      className={`tv-netdisk-brand-icon is-${provider} is-${size}${className ? ` ${className}` : ''}`}
      data-testid={`netdisk-brand-icon-${provider}`}
      aria-label={BRAND_LABEL[provider]}
      title={BRAND_LABEL[provider]}
    >
      {provider === 'quark' && (
        <svg viewBox="0 0 64 64" className="tv-netdisk-brand-svg" aria-hidden="true">
          <circle cx="30" cy="30" r="16" fill="none" stroke="#FFFFFF" strokeWidth="6.2" />
          <ellipse
            cx="32"
            cy="32"
            rx="25"
            ry="9.5"
            transform="rotate(-26 32 32)"
            fill="none"
            stroke="#67E8F9"
            strokeWidth="4.2"
          />
          <line
            x1="39.5"
            y1="39.5"
            x2="51.5"
            y2="51.5"
            stroke="#FFFFFF"
            strokeWidth="6.2"
            strokeLinecap="round"
          />
        </svg>
      )}
      {provider === 'uc' && <span className="tv-netdisk-brand-mono">UC</span>}
      {provider === 'baidu' && (
        <svg viewBox="0 0 64 64" className="tv-netdisk-brand-svg" aria-hidden="true">
          <circle cx="23" cy="37" r="13.5" fill="none" stroke="#FFFFFF" strokeWidth="5.8" />
          <circle cx="43" cy="37" r="11.5" fill="none" stroke="#FFFFFF" strokeWidth="5.8" />
          <circle cx="33" cy="21" r="7.5" fill="#FF4D4F" />
        </svg>
      )}
      {provider === 'ali' && (
        <svg viewBox="0 0 64 64" className="tv-netdisk-brand-svg" aria-hidden="true">
          <rect
            x="9"
            y="25"
            width="46"
            height="24"
            rx="12"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="5.8"
          />
          <path
            d="M19 26 C21 13, 43 13, 45 26"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="5.8"
            strokeLinecap="round"
          />
        </svg>
      )}
      {provider === 'pan123' && <span className="tv-netdisk-brand-mono is-123">123</span>}
      {provider === 'bili' && (
        <svg viewBox="0 0 64 64" className="tv-netdisk-brand-svg" aria-hidden="true">
          <line x1="20" y1="12" x2="28" y2="21" stroke="#FFFFFF" strokeWidth="5.2" strokeLinecap="round" />
          <line x1="44" y1="12" x2="36" y2="21" stroke="#FFFFFF" strokeWidth="5.2" strokeLinecap="round" />
          <rect x="10" y="21" width="44" height="30" rx="8" fill="none" stroke="#FFFFFF" strokeWidth="5.4" />
          <circle cx="24" cy="36" r="3.4" fill="#FFFFFF" />
          <circle cx="40" cy="36" r="3.4" fill="#FFFFFF" />
        </svg>
      )}
    </span>
  );
};
