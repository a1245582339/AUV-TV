import React from 'react';
import aliLogo from '../assets/netdisk/ali.png';
import baiduLogo from '../assets/netdisk/baidu.png';
import biliLogo from '../assets/netdisk/bili.png';
import pan123Logo from '../assets/netdisk/pan123.png';
import quarkLogo from '../assets/netdisk/quark.png';
import ucLogo from '../assets/netdisk/uc.png';
import type { CloudProviderKey } from '../types/tvbox';

interface NetdiskBrandIconProps {
  provider: CloudProviderKey;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const BRAND_META: Record<CloudProviderKey, { label: string; src: string }> = {
  quark: { label: '夸克网盘', src: quarkLogo },
  uc: { label: 'UC 网盘', src: ucLogo },
  baidu: { label: '百度网盘', src: baiduLogo },
  ali: { label: '阿里云盘', src: aliLogo },
  pan123: { label: '123 云盘', src: pan123Logo },
  bili: { label: '哔哩哔哩', src: biliLogo },
};

/**
 * Official brand logo badge for each supported cloud drive.
 * Uses bundled authentic brand PNG assets (zero hand-drawn approximations or external hotlinks).
 */
export const NetdiskBrandIcon: React.FC<NetdiskBrandIconProps> = ({
  provider,
  size = 'md',
  className = '',
}) => {
  const meta = BRAND_META[provider];
  return (
    <span
      className={`tv-netdisk-brand-icon is-${provider} is-${size}${className ? ` ${className}` : ''}`}
      data-testid={`netdisk-brand-icon-${provider}`}
      aria-label={meta.label}
      title={meta.label}
    >
      <img
        src={meta.src}
        alt={meta.label}
        className="tv-netdisk-brand-img"
        draggable={false}
      />
    </span>
  );
};
