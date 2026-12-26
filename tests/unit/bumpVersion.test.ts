// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyVersionBump,
  computeTargetBump,
  parseCliArgs,
  updateDownloadDocLinks,
  // @ts-expect-error ESM helper script without .d.ts
} from '../../scripts/bump-version.mjs';

describe('bump-version per-platform release manager', () => {
  it('parses --target flags and legacy shorthand cleanly', () => {
    expect(parseCliArgs(['--target', 'android', 'patch'])).toEqual({
      help: false,
      target: 'android',
      bump: 'patch',
      dryRun: false,
    });
    expect(parseCliArgs(['--target=macos', 'minor', '--dry-run'])).toEqual({
      help: false,
      target: 'macos',
      bump: 'minor',
      dryRun: true,
    });
    expect(parseCliArgs(['1.6.0'])).toEqual({
      help: false,
      target: 'all',
      bump: '1.6.0',
      dryRun: false,
    });
    expect(() => parseCliArgs(['--target', 'ios'])).toThrow(/Invalid --target/);
  });

  it('bumps only the targeted platform in versions.json without touching sibling platforms', () => {
    const initial = {
      android: { version: '1.5.5', tag: 'v1.5.5' },
      macos: { version: '1.5.5', tag: 'v1.5.5' },
      windows: { version: '1.5.5', tag: 'v1.5.5' },
      linux: { version: '1.5.5', tag: 'v1.5.5' },
      web: '1.5.5',
    };

    const androidBump = computeTargetBump(initial, 'android', 'patch');
    expect(androidBump.nextVersion).toBe('1.5.6');
    expect(androidBump.tag).toBe('android-v1.5.6');
    expect(androidBump.nextVersions.android).toEqual({ version: '1.5.6', tag: 'android-v1.5.6' });
    expect(androidBump.nextVersions.macos).toEqual({ version: '1.5.5', tag: 'v1.5.5' });
    expect(androidBump.nextVersions.windows).toEqual({ version: '1.5.5', tag: 'v1.5.5' });
    expect(androidBump.nextVersions.linux).toEqual({ version: '1.5.5', tag: 'v1.5.5' });
    expect(androidBump.nextVersions.web).toBe('1.5.5');

    const macBump = computeTargetBump(androidBump.nextVersions, 'macos', 'patch');
    expect(macBump.nextVersion).toBe('1.5.6');
    expect(macBump.tag).toBe('macos-v1.5.6');
    expect(macBump.nextVersions.macos).toEqual({ version: '1.5.6', tag: 'macos-v1.5.6' });
    expect(macBump.nextVersions.windows).toEqual({ version: '1.5.5', tag: 'v1.5.5' });

    const desktopBump = computeTargetBump(macBump.nextVersions, 'desktop', 'patch');
    expect(desktopBump.nextVersion).toBe('1.5.7');
    expect(desktopBump.tag).toBe('desktop-v1.5.7');
    expect(desktopBump.nextVersions.macos).toEqual({ version: '1.5.7', tag: 'desktop-v1.5.7' });
    expect(desktopBump.nextVersions.windows).toEqual({ version: '1.5.7', tag: 'desktop-v1.5.7' });
    expect(desktopBump.nextVersions.linux).toEqual({ version: '1.5.7', tag: 'desktop-v1.5.7' });
    expect(desktopBump.nextVersions.android).toEqual({ version: '1.5.6', tag: 'android-v1.5.6' });
  });

  it('surgically updates only the targeted platform links in docs/download.md', () => {
    const sampleDoc = [
      '- [安卓手机](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-Android-Phone-Tablet-arm64.apk)',
      '- [安卓电视](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-AndroidTV-64bit-arm64.apk)',
      '- [Mac M](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg)',
      '- [Win](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-Windows-64bit-Setup.exe)',
      '- [Linux](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-Linux-64bit.AppImage)',
    ].join('\n');

    const afterAndroid = updateDownloadDocLinks(sampleDoc, 'android', '1.5.6', 'android-v1.5.6');
    expect(afterAndroid).toContain('/api/release/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk');
    expect(afterAndroid).toContain('/api/release/download/android-v1.5.6/AUV-v1.5.6-AndroidTV-64bit-arm64.apk');
    expect(afterAndroid).toContain('/api/release/download/v1.5.5/AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg');
    expect(afterAndroid).toContain('/api/release/download/v1.5.5/AUV-v1.5.5-Windows-64bit-Setup.exe');
    expect(afterAndroid).toContain('/api/release/download/v1.5.5/AUV-v1.5.5-Linux-64bit.AppImage');

    const afterMac = updateDownloadDocLinks(afterAndroid, 'macos', '1.5.7', 'macos-v1.5.7');
    expect(afterMac).toContain('/api/release/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk');
    expect(afterMac).toContain('/api/release/download/macos-v1.5.7/AUV-v1.5.7-macOS-AppleSilicon-M1-M4.dmg');
    expect(afterMac).toContain('/api/release/download/v1.5.5/AUV-v1.5.5-Windows-64bit-Setup.exe');
  });

  it('applies Android-only bump on disk without mutating package.json or Tauri manifests', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'auv-bump-test-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'src-tauri'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'docs'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'auv-tv', version: '1.5.5' }, null, 2));
      await fs.writeFile(
        path.join(tmpDir, 'versions.json'),
        JSON.stringify(
          {
            android: { version: '1.5.5', tag: 'v1.5.5' },
            macos: { version: '1.5.5', tag: 'v1.5.5' },
            windows: { version: '1.5.5', tag: 'v1.5.5' },
            linux: { version: '1.5.5', tag: 'v1.5.5' },
            web: '1.5.5',
          },
          null,
          2
        )
      );
      await fs.writeFile(
        path.join(tmpDir, 'src-tauri/tauri.conf.json'),
        JSON.stringify({ version: '1.5.5' }, null, 2)
      );
      await fs.writeFile(
        path.join(tmpDir, 'docs/download.md'),
        '[APK](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-Android-Phone-Tablet-arm64.apk)\n[DMG](https://auvtv.bbroot.com/api/release/download/v1.5.5/AUV-v1.5.5-macOS-AppleSilicon-M1-M4.dmg)\n'
      );

      const res = applyVersionBump({ rootDir: tmpDir, target: 'android', bump: 'patch' });
      expect(res.tag).toBe('android-v1.5.6');
      expect(res.changedFiles).toEqual(['versions.json', 'docs/download.md']);

      const pkgAfter = JSON.parse(await fs.readFile(path.join(tmpDir, 'package.json'), 'utf8'));
      const tauriAfter = JSON.parse(await fs.readFile(path.join(tmpDir, 'src-tauri/tauri.conf.json'), 'utf8'));
      const versionsAfter = JSON.parse(await fs.readFile(path.join(tmpDir, 'versions.json'), 'utf8'));
      expect(pkgAfter.version).toBe('1.5.5');
      expect(tauriAfter.version).toBe('1.5.5');
      expect(versionsAfter.android).toEqual({ version: '1.5.6', tag: 'android-v1.5.6' });
      expect(versionsAfter.macos).toEqual({ version: '1.5.5', tag: 'v1.5.5' });
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
