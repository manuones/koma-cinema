"""Generate a crisp macOS .icns icon for Koma Cinema."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = BASE_DIR / "build_assets"
ICONSET_DIR = OUT_DIR / "AppIcon.iconset"
ICNS_PATH = OUT_DIR / "AppIcon.icns"


def render_master_icon(size: int = 1024) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # macOS-style rounded squircle padding
    pad = int(size * 0.08)
    radius = int(size * 0.21)
    box = [pad, pad, size - pad, size - pad]

    # Deep refined obsidian background
    draw.rounded_rectangle(box, radius=radius, fill=(24, 24, 27, 255))

    # Subtle inner border
    inner = [pad + 8, pad + 8, size - pad - 8, size - pad - 8]
    draw.rounded_rectangle(inner, radius=radius - 6, outline=(255, 255, 255, 32), width=4)

    # Stylized 3-panel manga layout inside the icon (Kindle Guided View motif!)
    m_pad = int(size * 0.19)
    gap = int(size * 0.032)
    left = m_pad
    top = m_pad
    right = size - m_pad
    bottom = size - m_pad
    mid_x = int(left + (right - left) * 0.44)
    mid_y = int(top + (bottom - top) * 0.56)

    # Top-left muted panel
    draw.rounded_rectangle([left, top, mid_x - gap // 2, mid_y - gap // 2], radius=22, fill=(63, 63, 70, 255))
    # Bottom full-width muted panel
    draw.rounded_rectangle([left, mid_y + gap // 2, right, bottom], radius=22, fill=(48, 48, 54, 255))
    # Top-right ACTIVE FOCUSED PANEL (bright warm paper white + amber cinema accent!)
    focus_box = [mid_x + gap // 2, top, right, mid_y - gap // 2]
    draw.rounded_rectangle(focus_box, radius=24, fill=(255, 255, 255, 255), outline=(245, 158, 11, 255), width=12)

    # Cinema play triangle inside the focused panel
    fx1, fy1, fx2, fy2 = focus_box
    cx = (fx1 + fx2) * 0.52
    cy = (fy1 + fy2) * 0.50
    tri_r = (fx2 - fx1) * 0.22
    draw.polygon(
        [
            (cx - tri_r * 0.72, cy - tri_r * 0.92),
            (cx - tri_r * 0.72, cy + tri_r * 0.92),
            (cx + tri_r * 1.05, cy),
        ],
        fill=(24, 24, 27, 255),
    )

    # Subtle manga lines in bottom panel for visual texture
    bx1, by1, bx2, by2 = left + 36, mid_y + gap // 2 + 44, right - 36, bottom - 44
    draw.rounded_rectangle([bx1, by1, bx1 + int((bx2 - bx1) * 0.42), by1 + 26], radius=12, fill=(113, 113, 122, 180))
    draw.rounded_rectangle([bx1, by1 + 48, bx1 + int((bx2 - bx1) * 0.68), by1 + 72], radius=12, fill=(113, 113, 122, 120))

    return img


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    if ICONSET_DIR.exists():
        shutil.rmtree(ICONSET_DIR)

    master = render_master_icon(1024)
    master.save(OUT_DIR / "AppIcon_1024.png")
    master.save(
        ICNS_PATH,
        format="ICNS",
        sizes=[(16, 16), (32, 32), (64, 64), (128, 128), (256, 256), (512, 512), (1024, 1024)],
    )
    print(f"Generated macOS icon: {ICNS_PATH} ({ICNS_PATH.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
