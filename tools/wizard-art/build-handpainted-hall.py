#!/usr/bin/env python3
"""Write the four exact-pixel lossless WebP tiles into a staging directory."""

from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path

from PIL import Image


def compress_tile(source):
    with Image.open(source) as image:
        if image.size != (640, 360) or image.mode != "RGB":
            raise ValueError(f"Expected a 640 x 360 opaque RGB source: {source}")
        if image.info.get("icc_profile") or image.info.get("srgb") != 0:
            raise ValueError(f"Expected a source tagged as standard sRGB: {source}")
        output = BytesIO()
        image.save(output, "WEBP", lossless=True, exact=True, method=6)
        with Image.open(output) as decoded:
            if decoded.mode != image.mode or decoded.size != image.size or decoded.tobytes() != image.tobytes():
                raise ValueError(f"Decoded WebP differs from source: {source}")
        return output.getvalue()


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="staging directory for four generated WebP files")
    args = parser.parse_args()
    sprites = Path(__file__).resolve().parents[2] / "games/wizard/public/sprites"
    result = {}
    for tile in range(4):
        source = sprites / f"hall-handpainted-{tile}.png"
        result[args.output / f"hall-{tile}.webp"] = compress_tile(source)
    for file, data in result.items():
        if file.is_symlink() or file.exists() and file.read_bytes() != data:
            raise FileExistsError(f"Output conflict: {file}")
    args.output.mkdir(parents=True, exist_ok=True)
    for file, data in result.items():
        if not file.exists():
            with file.open("xb") as output:
                output.write(data)
    print(f"Verified {len(result)} identical RGB tiles, {sum(map(len, result.values()))} bytes")


if __name__ == "__main__":
    main()
