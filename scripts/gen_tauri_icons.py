#!/usr/bin/env python3
"""Generates valid 8-bit RGBA PNG icons required by Tauri v2 desktop bundler without external dependencies."""

import os
import struct
import zlib


def write_rgba_png(path: str, width: int, height: int) -> None:
    raw_rows = bytearray()
    cx = width / 2.0
    cy = height / 2.0
    radius = min(width, height) * 0.44

    for y in range(height):
        raw_rows.append(0)  # PNG filter type 0 (None)
        for x in range(width):
            dx = x - cx
            dy = y - cy
            # Rounded dark cinema badge with amber TVBox play triangle
            in_badge = abs(dx) <= radius and abs(dy) <= radius
            if not in_badge:
                raw_rows.extend((0, 0, 0, 0))
                continue

            # Play triangle coordinates
            tx = (x - width * 0.36) / (width * 0.32)
            ty = abs(y - cy) / (height * 0.24)
            in_triangle = 0.0 <= tx <= 1.0 and ty <= (1.0 - tx)

            if in_triangle:
                raw_rows.extend((245, 158, 11, 255))  # TVBox amber accent
            else:
                raw_rows.extend((15, 20, 32, 255))  # Deep cinema slate

    def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA (color type 6)
    idat = zlib.compress(bytes(raw_rows), 9)
    png_bytes = (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", idat)
        + png_chunk(b"IEND", b"")
    )

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png_bytes)


def main() -> None:
    base_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src-tauri", "icons")
    targets = [
        ("32x32.png", 32, 32),
        ("128x128.png", 128, 128),
        ("128x128@2x.png", 256, 256),
        ("icon.png", 512, 512),
    ]
    for filename, w, h in targets:
        write_rgba_png(os.path.join(base_dir, filename), w, h)
    print(f"Generated {len(targets)} RGBA PNG icons in {base_dir}")


if __name__ == "__main__":
    main()
