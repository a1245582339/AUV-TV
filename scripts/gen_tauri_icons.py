#!/usr/bin/env python3
"""Generates all Web, Docs, Tauri desktop/mobile, and Android native icons from the official AUV SVGs.

Rasterization priority:
  1. `rsvg-convert` (librsvg) if available on PATH
  2. Playwright + local Google Chrome / Chromium (renders native Blink/Skia RGBA PNGs)
  3. macOS `qlmanage` fallback

Packaging:
  - Uses Pillow (PIL) for Lanczos resampling and multi-size `.ico` output
  - Uses macOS `iconutil` (when present) to build `src-tauri/icons/icon.icns`
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image

ROOT_DIR = Path(__file__).resolve().parent.parent

OFFICIAL_GRADIENT_STOPS = """      <stop offset="0%" stop-color="#FF5F03"/>
      <stop offset="28%" stop-color="#FA5E1B"/>
      <stop offset="42%" stop-color="#F4663B"/>
      <stop offset="55%" stop-color="#918070"/>
      <stop offset="70%" stop-color="#35C8E4"/>
      <stop offset="100%" stop-color="#05D5F0"/>"""

OFFICIAL_MARK_PATH = """
    M 111.0 103.5
    C 195.0 79.4, 317.0 79.4, 401.0 103.5
    C 425.0 110.4, 436.2 129.6, 441.2 148.0
    C 458.4 210.0, 458.4 302.0, 441.2 364.0
    C 436.2 382.4, 425.0 401.6, 401.0 408.5
    C 317.0 432.6, 195.0 432.6, 111.0 408.5
    C 87.0 401.6, 75.8 382.4, 70.8 364.0
    C 53.6 302.0, 53.6 210.0, 70.8 148.0
    C 75.8 129.6, 87.0 110.4, 111.0 103.5 Z
    M 91.6 332.6
    L 146.6 200.6 L 172.6 200.6 L 216.1 313.6 L 190.6 313.6
    L 183.8 295.8 L 150.1 295.8 L 158.8 274.8 L 175.9 274.8
    L 159.6 231.8 L 101.7 372.4
    C 105.5 378.8, 114.5 382.3, 127.6 385.6
    C 202.0 405.5, 310.0 405.5, 384.4 385.6
    C 403.5 380.5, 413.5 365.5, 418.2 344.0
    C 430.5 292.0, 430.8 224.0, 420.3 176.4
    L 365.3 313.6 L 339.1 313.6 L 294.9 200.6 L 321.4 200.6
    L 352.6 282.1 L 409.1 137.4
    C 405.5 131.8, 396.8 129.5, 384.4 126.4
    C 310.0 106.5, 202.0 106.5, 127.6 126.4
    C 108.5 131.5, 98.5 146.5, 93.8 168.0
    C 81.5 220.0, 81.2 286.0, 91.6 332.6 Z
    M 279.5 205.9
    L 303.5 260.1 L 303.5 270.6
    C 303.5 295.7, 283.1 316.1, 258.0 316.1
    C 232.9 316.1, 212.5 295.7, 212.5 270.6
    L 212.5 200.6 L 237.5 200.6 L 237.5 270.3
    C 237.5 282.4, 246.9 292.2, 258.5 292.2
    C 270.1 292.2, 279.5 282.4, 279.5 270.3 Z
  """

APP_ICON_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="1024" height="1024">
  <defs>
    <linearGradient id="auv-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="#0F1217"/>
  <path fill="url(#auv-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
</svg>
"""

TRANSPARENT_MARK_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="auv-mark-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <path fill="url(#auv-mark-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
</svg>
"""

IOS_FULL_BLEED_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="1024" height="1024">
  <defs>
    <linearGradient id="auv-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="#0F1217"/>
  <path fill="url(#auv-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
</svg>
"""

ANDROID_ROUND_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="1024" height="1024">
  <defs>
    <linearGradient id="auv-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <circle cx="256" cy="256" r="256" fill="#0F1217"/>
  <g transform="translate(35.84, 35.84) scale(0.86)">
    <path fill="url(#auv-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
  </g>
</svg>
"""

ANDROID_FOREGROUND_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="1024" height="1024">
  <defs>
    <linearGradient id="auv-mark-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <g transform="translate(81.92, 81.92) scale(0.68)">
    <path fill="url(#auv-mark-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
  </g>
</svg>
"""

TV_BANNER_SVG = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" width="1280" height="720">
  <defs>
    <radialGradient id="banner-glow-left" cx="38%" cy="50%" r="44%">
      <stop offset="0%" stop-color="#FF5F03" stop-opacity="0.14"/>
      <stop offset="62%" stop-color="#F4663B" stop-opacity="0.04"/>
      <stop offset="100%" stop-color="#0F1217" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="banner-glow-right" cx="62%" cy="50%" r="44%">
      <stop offset="0%" stop-color="#05D5F0" stop-opacity="0.14"/>
      <stop offset="62%" stop-color="#35C8E4" stop-opacity="0.04"/>
      <stop offset="100%" stop-color="#0F1217" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="auv-banner-grad" gradientUnits="userSpaceOnUse" x1="40" y1="184" x2="472" y2="328">
{OFFICIAL_GRADIENT_STOPS}
    </linearGradient>
  </defs>
  <rect width="320" height="180" fill="#0F1217"/>
  <rect width="320" height="180" fill="url(#banner-glow-left)"/>
  <rect width="320" height="180" fill="url(#banner-glow-right)"/>
  <g transform="translate(76, 6) scale(0.328125)">
    <path fill="url(#auv-banner-grad)" fill-rule="evenodd" d="{OFFICIAL_MARK_PATH}"/>
  </g>
</svg>
"""


def find_playwright_core() -> Path | None:
    candidates = [ROOT_DIR / "node_modules" / "playwright-core" / "index.mjs"]
    try:
        common_git = subprocess.check_output(
            ["git", "rev-parse", "--git-common-dir"],
            cwd=str(ROOT_DIR),
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()
        common_path = Path(common_git)
        if not common_path.is_absolute():
            common_path = (ROOT_DIR / common_path).resolve()
        candidates.append(common_path.parent / "node_modules" / "playwright-core" / "index.mjs")
    except Exception:
        pass
    for c in candidates:
        if c.is_file():
            return c
    return None


def find_chrome_binary() -> str | None:
    for path in (
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
    ):
        if path and os.path.isfile(path):
            return path
    return None


def rasterize_svgs(jobs: List[Tuple[str, str, int, int]], tmp_dir: Path) -> Dict[str, Image.Image]:
    """Rasterize (name, svg_xml, width, height) jobs into RGBA PIL Images."""
    rsvg = shutil.which("rsvg-convert")
    if rsvg:
        images: Dict[str, Image.Image] = {}
        for name, svg_xml, w, h in jobs:
            svg_path = tmp_dir / f"{name}.svg"
            png_path = tmp_dir / f"{name}.png"
            svg_path.write_text(svg_xml, encoding="utf-8")
            subprocess.run(
                [rsvg, "-w", str(w), "-h", str(h), "-o", str(png_path), str(svg_path)],
                check=True,
            )
            images[name] = Image.open(png_path).convert("RGBA")
        return images

    pw_core = find_playwright_core()
    chrome = find_chrome_binary()
    node = shutil.which("node")
    if pw_core and chrome and node:
        manifest = []
        for name, svg_xml, w, h in jobs:
            svg_path = tmp_dir / f"{name}.svg"
            png_path = tmp_dir / f"{name}.png"
            svg_path.write_text(svg_xml, encoding="utf-8")
            manifest.append(
                {
                    "name": name,
                    "svgPath": str(svg_path),
                    "pngPath": str(png_path),
                    "width": w,
                    "height": h,
                }
            )
        manifest_path = tmp_dir / "jobs.json"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        render_js = tmp_dir / "render.mjs"
        render_js.write_text(
            f"""
import fs from 'node:fs';
import {{ pathToFileURL }} from 'node:url';
const {{ chromium }} = await import({json.dumps(pw_core.as_uri())});
const jobs = JSON.parse(fs.readFileSync({json.dumps(str(manifest_path))}, 'utf8'));
const browser = await chromium.launch({{
  executablePath: {json.dumps(chrome)},
  headless: true,
}});
try {{
  const context = await browser.newContext({{ deviceScaleFactor: 1 }});
  const page = await context.newPage();
  for (const job of jobs) {{
    const svg = fs.readFileSync(job.svgPath, 'utf8');
    await page.setViewportSize({{ width: job.width, height: job.height }});
    await page.setContent(
      `<!DOCTYPE html><html><head><style>
        html, body {{ margin: 0; padding: 0; width: 100%; height: 100%; background: transparent; overflow: hidden; }}
        svg {{ display: block; width: 100%; height: 100%; }}
      </style></head><body>${{svg}}</body></html>`,
      {{ waitUntil: 'load' }}
    );
    await page.screenshot({{
      path: job.pngPath,
      omitBackground: true,
      type: 'png',
    }});
  }}
}} finally {{
  await browser.close();
}}
""",
            encoding="utf-8",
        )
        subprocess.run([node, str(render_js)], check=True)
        return {name: Image.open(tmp_dir / f"{name}.png").convert("RGBA") for name, *_ in jobs}

    qlmanage = shutil.which("qlmanage")
    if qlmanage:
        images = {}
        for name, svg_xml, w, h in jobs:
            svg_path = tmp_dir / f"{name}.svg"
            svg_path.write_text(svg_xml, encoding="utf-8")
            subprocess.run(
                [qlmanage, "-t", "-s", str(max(w, h)), "-o", str(tmp_dir), str(svg_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            out_png = tmp_dir / f"{name}.svg.png"
            im = Image.open(out_png).convert("RGBA")
            if im.size != (w, h):
                im = im.resize((w, h), Image.Resampling.LANCZOS)
            images[name] = im
        return images

    raise RuntimeError("No SVG rasterizer found (tried rsvg-convert, Playwright+Chrome, qlmanage).")


def save_png(img: Image.Image, path: Path, size: Tuple[int, int], opaque_bg: Tuple[int, int, int] | None = None) -> None:
    resized = img.resize(size, Image.Resampling.LANCZOS)
    if opaque_bg is not None:
        base = Image.new("RGBA", size, (*opaque_bg, 255))
        base.alpha_composite(resized)
        out = base.convert("RGB")
    else:
        out = resized.convert("RGBA")
    path.parent.mkdir(parents=True, exist_ok=True)
    out.save(path, format="PNG", optimize=True)


def save_ico(
    master: Image.Image,
    path: Path,
    sizes: List[int],
    exact_frames: Dict[int, Image.Image] | None = None,
) -> None:
    """Save multi-size RGBA ICO with crisp frames (using exact native renders when supplied)."""
    sorted_sizes = sorted(set(sizes))
    frames = [
        (
            exact_frames[s].convert("RGBA")
            if exact_frames and s in exact_frames
            else master.resize((s, s), Image.Resampling.LANCZOS).convert("RGBA")
        )
        for s in sorted_sizes
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    largest = frames[-1]
    others = frames[:-1]
    largest.save(
        path,
        format="ICO",
        sizes=[(s, s) for s in sorted_sizes],
        append_images=others,
        bitmap_format="png",
    )


def save_icns(master: Image.Image, path: Path, tmp_dir: Path) -> None:
    iconutil = shutil.which("iconutil")
    path.parent.mkdir(parents=True, exist_ok=True)
    if iconutil:
        iconset_dir = tmp_dir / "auv.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)
        entries = [
            ("icon_16x16.png", 16),
            ("icon_16x16@2x.png", 32),
            ("icon_32x32.png", 32),
            ("icon_32x32@2x.png", 64),
            ("icon_128x128.png", 128),
            ("icon_128x128@2x.png", 256),
            ("icon_256x256.png", 256),
            ("icon_256x256@2x.png", 512),
            ("icon_512x512.png", 512),
            ("icon_512x512@2x.png", 1024),
        ]
        for fname, px in entries:
            save_png(master, iconset_dir / fname, (px, px))
        subprocess.run([iconutil, "-c", "icns", str(iconset_dir), "-o", str(path)], check=True)
        return
    # Cross-platform fallback via Pillow
    master.resize((1024, 1024), Image.Resampling.LANCZOS).save(path, format="ICNS")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="auv_icons_") as tmp:
        tmp_dir = Path(tmp)
        masters = rasterize_svgs(
            [
                ("app", APP_ICON_SVG, 2048, 2048),
                ("app_16", APP_ICON_SVG, 16, 16),
                ("app_24", APP_ICON_SVG, 24, 24),
                ("app_32", APP_ICON_SVG, 32, 32),
                ("app_48", APP_ICON_SVG, 48, 48),
                ("mark", TRANSPARENT_MARK_SVG, 2048, 2048),
                ("mark_16", TRANSPARENT_MARK_SVG, 16, 16),
                ("mark_32", TRANSPARENT_MARK_SVG, 32, 32),
                ("mark_48", TRANSPARENT_MARK_SVG, 48, 48),
                ("ios", IOS_FULL_BLEED_SVG, 2048, 2048),
                ("android_round", ANDROID_ROUND_SVG, 1024, 1024),
                ("android_fg", ANDROID_FOREGROUND_SVG, 1024, 1024),
                ("tv_banner", TV_BANNER_SVG, 1280, 720),
            ],
            tmp_dir,
        )

        app_img = masters["app"]
        mark_img = masters["mark"]
        ios_img = masters["ios"]
        android_round_img = masters["android_round"]
        android_fg_img = masters["android_fg"]
        tv_banner_img = masters["tv_banner"]
        dark_bg = (0x0F, 0x12, 0x17)

        mark_ico_exact = {16: masters["mark_16"], 32: masters["mark_32"], 48: masters["mark_48"]}
        app_ico_exact = {
            16: masters["app_16"],
            24: masters["app_24"],
            32: masters["app_32"],
            48: masters["app_48"],
        }

        # 1. Web & Docs SVG + PNG + ICO
        for svg_target in (
            ROOT_DIR / "public" / "favicon.svg",
            ROOT_DIR / "docs" / "public" / "favicon.svg",
            ROOT_DIR / "docs" / "public" / "logo.svg",
        ):
            svg_target.parent.mkdir(parents=True, exist_ok=True)
            svg_target.write_text(TRANSPARENT_MARK_SVG, encoding="utf-8")

        for web_dir in (ROOT_DIR / "public", ROOT_DIR / "docs" / "public"):
            save_ico(mark_img, web_dir / "favicon.ico", [16, 32, 48], exact_frames=mark_ico_exact)
            save_png(app_img, web_dir / "icon-192.png", (192, 192))
            save_png(app_img, web_dir / "icon-512.png", (512, 512))
            save_png(ios_img, web_dir / "apple-touch-icon.png", (180, 180), opaque_bg=dark_bg)

        # 2. Tauri Desktop icons
        tauri_icons = ROOT_DIR / "src-tauri" / "icons"
        tauri_pngs = [
            ("icon.png", 1024),
            ("32x32.png", 32),
            ("64x64.png", 64),
            ("128x128.png", 128),
            ("128x128@2x.png", 256),
            ("StoreLogo.png", 50),
            ("Square30x30Logo.png", 30),
            ("Square44x44Logo.png", 44),
            ("Square71x71Logo.png", 71),
            ("Square89x89Logo.png", 89),
            ("Square107x107Logo.png", 107),
            ("Square142x142Logo.png", 142),
            ("Square150x150Logo.png", 150),
            ("Square284x284Logo.png", 284),
            ("Square310x310Logo.png", 310),
        ]
        for filename, px in tauri_pngs:
            if px in app_ico_exact:
                app_ico_exact[px].save(tauri_icons / filename, format="PNG", optimize=True)
            else:
                save_png(app_img, tauri_icons / filename, (px, px))

        save_ico(
            app_img,
            tauri_icons / "icon.ico",
            [16, 24, 32, 48, 64, 128, 256],
            exact_frames=app_ico_exact,
        )
        save_icns(app_img, tauri_icons / "icon.icns", tmp_dir)

        # 3. Tauri Android icons
        tauri_android = tauri_icons / "android"
        (tauri_android / "values" / "ic_launcher_background.xml").write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            "  <color name=\"ic_launcher_background\">#0F1217</color>\n"
            "</resources>\n",
            encoding="utf-8",
        )
        android_densities = [
            ("mipmap-mdpi", 48, 108),
            ("mipmap-hdpi", 72, 162),
            ("mipmap-xhdpi", 96, 216),
            ("mipmap-xxhdpi", 144, 324),
            ("mipmap-xxxhdpi", 192, 432),
        ]
        for folder, base_px, fg_px in android_densities:
            d = tauri_android / folder
            save_png(app_img, d / "ic_launcher.png", (base_px, base_px))
            save_png(android_round_img, d / "ic_launcher_round.png", (base_px, base_px))
            save_png(android_fg_img, d / "ic_launcher_foreground.png", (fg_px, fg_px))

        # 4. Tauri iOS icons (opaque RGB #0F1217 for App Store compliance)
        tauri_ios = tauri_icons / "ios"
        ios_icons = [
            ("AppIcon-20x20@1x.png", 20),
            ("AppIcon-20x20@2x-1.png", 40),
            ("AppIcon-20x20@2x.png", 40),
            ("AppIcon-20x20@3x.png", 60),
            ("AppIcon-29x29@1x.png", 29),
            ("AppIcon-29x29@2x-1.png", 58),
            ("AppIcon-29x29@2x.png", 58),
            ("AppIcon-29x29@3x.png", 87),
            ("AppIcon-40x40@1x.png", 40),
            ("AppIcon-40x40@2x-1.png", 80),
            ("AppIcon-40x40@2x.png", 80),
            ("AppIcon-40x40@3x.png", 120),
            ("AppIcon-512@2x.png", 1024),
            ("AppIcon-60x60@2x.png", 120),
            ("AppIcon-60x60@3x.png", 180),
            ("AppIcon-76x76@1x.png", 76),
            ("AppIcon-76x76@2x.png", 152),
            ("AppIcon-83.5x83.5@2x.png", 167),
        ]
        for filename, px in ios_icons:
            save_png(ios_img, tauri_ios / filename, (px, px), opaque_bg=dark_bg)

        # 5. Native Android Mobile mipmaps
        mobile_res = ROOT_DIR / "android" / "app-mobile" / "src" / "main" / "res"
        for folder, base_px, _ in android_densities:
            save_png(app_img, mobile_res / folder / "ic_auv_launcher.png", (base_px, base_px))

        # 6. Native Android TV mipmaps + xhdpi Banner (320x180)
        tv_res = ROOT_DIR / "android" / "app-tv" / "src" / "main" / "res"
        for folder, base_px, _ in android_densities:
            save_png(app_img, tv_res / folder / "ic_auv_tv_launcher.png", (base_px, base_px))
        save_png(tv_banner_img, tv_res / "drawable-xhdpi" / "tv_banner.png", (320, 180), opaque_bg=dark_bg)

    print("Generated all AUV icons across public/, docs/public/, src-tauri/icons/, android/app-mobile/, and android/app-tv/.")


if __name__ == "__main__":
    main()
