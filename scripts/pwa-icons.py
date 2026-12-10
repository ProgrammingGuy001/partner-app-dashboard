"""Regenerate the PWA icons of both web apps from one source image.

Usage (from the repo root): python3 scripts/pwa-icons.py [source.png]
Default source: partnerfrontend/public/icon.png (the same image as the admin favicon).
Needs Pillow (pip install pillow). Commit the PNGs it writes.

Writes into <app>/public/:
  pwa/icon-192.png, pwa/icon-512.png  - "any" purpose, transparent corners kept
  pwa/maskable-512.png                - full-bleed tile; the logo sits inside the
                                        central 80% safe zone so Android masks never clip it
  apple-touch-icon.png (180)          - flattened: iOS paints transparency black
"""

import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
APPS = [ROOT / "partnerfrontend/public", ROOT / "admin_dashboard/public"]
SAFE_ZONE = 0.8  # maskable spec: keep content inside the central 80% circle


def tile_colour(img: Image.Image) -> tuple:
    # The logo is a rounded tile; its fill colour, read just inside the left edge.
    pixel = img.getpixel((img.width // 10, img.height // 2))
    assert isinstance(pixel, tuple)
    return pixel[:3]


def main() -> None:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else APPS[0] / "icon.png"
    img = Image.open(source).convert("RGBA")
    side = max(img.size)
    square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    square.paste(img, ((side - img.width) // 2, (side - img.height) // 2))
    fill = tile_colour(square)

    def resized(size: int) -> Image.Image:
        return square.resize((size, size), Image.Resampling.LANCZOS)

    def flattened(size: int, inset: float = 1.0) -> Image.Image:
        out = Image.new("RGBA", (size, size), fill + (255,))
        inner = resized(round(size * inset))
        offset = (size - inner.width) // 2
        out.alpha_composite(inner, (offset, offset))
        return out.convert("RGB")

    for public in APPS:
        (public / "pwa").mkdir(exist_ok=True)
        resized(192).save(public / "pwa/icon-192.png", optimize=True)
        resized(512).save(public / "pwa/icon-512.png", optimize=True)
        flattened(512, SAFE_ZONE).save(public / "pwa/maskable-512.png", optimize=True)
        flattened(180).save(public / "apple-touch-icon.png", optimize=True)
        print(f"wrote icons in {public.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
