import { describe, expect, it } from 'vitest';
import { checkNativeMpvAvailability, formatMpvTrackLabel } from '../../src/player/nativeMpvBridge';

describe('nativeMpvBridge', () => {
  it('returns unavailable cleanly outside Tauri desktop runtime', async () => {
    const res = await checkNativeMpvAvailability(true);
    expect(res.available).toBe(false);
    expect(res.backend).toBe('WebView');
  });

  it('formats audio and subtitle track labels clearly', () => {
    expect(
      formatMpvTrackLabel(
        {
          id: 1,
          trackType: 'audio',
          title: '国语全景声',
          lang: 'chi',
          codec: 'truehd',
          selected: true,
        },
        '音轨'
      )
    ).toBe('国语全景声 (CHI · TRUEHD)');

    expect(
      formatMpvTrackLabel(
        {
          id: 2,
          trackType: 'sub',
          title: '',
          lang: 'zho',
          codec: 'hdmv_pgs_subtitle',
          selected: false,
        },
        '字幕'
      )
    ).toBe('ZHO (PGS)');

    expect(
      formatMpvTrackLabel(
        {
          id: 3,
          trackType: 'sub',
          title: '',
          lang: '',
          codec: '',
          selected: false,
        },
        '字幕'
      )
    ).toBe('字幕 3');
  });
});
