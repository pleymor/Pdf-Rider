#!/usr/bin/env python3
"""JPEG variants for e2e/perf/jpeg-decoder.e2e.mjs (docs/perf-checkup.md,
recommendation 1): the kinds of JPEG found in scanned and photo PDFs, so that
pages decoded by the browser can be compared with pages decoded by pdf.js.

    python3 e2e/perf/jpeg-variants.py e2e/out/jpeg-variants    (needs Pillow)

Writes one .jpg per variant and variants.json (name, file, PDF colour space,
extra image dictionary entries). Every image is synthetic: gradients, colour
bars, fine text-like strokes and a diagonal, so that a wrong colour
conversion, a lost orientation or a shifted chroma plane shows.
"""
import json
import os
import struct
import sys

from PIL import Image, ImageCms, ImageDraw

out = sys.argv[1] if len(sys.argv) > 1 else "e2e/out/jpeg-variants"
os.makedirs(out, exist_ok=True)

W, H = 640, 480


def base_rgb():
    im = Image.new("RGB", (W, H))
    px = im.load()
    for y in range(H):
        for x in range(W):
            px[x, y] = (x * 255 // (W - 1), y * 255 // (H - 1), (x + y) * 255 // (W + H - 2))
    d = ImageDraw.Draw(im)
    bars = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0), (0, 255, 255), (255, 0, 255), (255, 255, 255), (0, 0, 0)]
    for i, c in enumerate(bars):
        d.rectangle([20 + i * 75, 20, 20 + i * 75 + 60, 90], fill=c)
    for i in range(12):  # thin dark strokes, like text on a scan
        d.line([(40, 140 + i * 18), (600, 140 + i * 18)], fill=(20, 20, 20), width=1 + i % 3)
    d.line([(0, H - 1), (W - 1, 0)], fill=(255, 128, 0), width=4)  # shows a flip or a rotation
    d.rectangle([20, H - 60, 60, H - 20], fill=(255, 0, 0))  # bottom-left marker
    return im


rgb = base_rgb()
variants = []


def save(name, im, colorspace, extra="", **kw):
    path = os.path.join(out, name + ".jpg")
    im.save(path, "JPEG", **kw)
    variants.append({"name": name, "file": name + ".jpg", "colorSpace": colorspace, "extra": extra,
                     "width": im.width, "height": im.height})


save("rgb-420", rgb, "/DeviceRGB", quality=85, subsampling=2)
save("rgb-444", rgb, "/DeviceRGB", quality=92, subsampling=0)
save("rgb-progressive", rgb, "/DeviceRGB", quality=85, progressive=True)
save("gray", rgb.convert("L"), "/DeviceGray", quality=85)
save("gray-progressive", rgb.convert("L"), "/DeviceGray", quality=85, progressive=True)
save("gray-decode-inverted", rgb.convert("L"), "/DeviceGray", "/Decode [1 0]", quality=85)
# CMYK: Pillow writes an Adobe APP14 marker with inverted values, as Photoshop does.
save("cmyk-adobe", rgb.convert("CMYK"), "/DeviceCMYK", "/Decode [1 0 1 0 1 0 1 0]", quality=85)
save("cmyk-adobe-nodecode", rgb.convert("CMYK"), "/DeviceCMYK", quality=85)
# An embedded ICC profile (PDF ignores it: the colour space is the image's /ColorSpace).
lab = ImageCms.ImageCmsProfile(ImageCms.createProfile("LAB"))
save("rgb-icc-lab", rgb, "/DeviceRGB", quality=85, icc_profile=lab.tobytes())


def wide_gamut_icc():
    """A minimal ICC v2 RGB matrix/TRC profile with Adobe RGB (1998)
    primaries, gamma 2.2: a browser that applies it shifts saturated colours."""
    def s15(v):
        return struct.pack(">i", round(v * 65536))

    def xyz(x, y, z):
        return b"XYZ " + b"\0" * 4 + s15(x) + s15(y) + s15(z)
    curv = b"curv" + b"\0" * 4 + struct.pack(">I", 1) + struct.pack(">H", round(2.2 * 256)) + b"\0\0"
    text = b"desc" + b"\0" * 4 + struct.pack(">I", 11) + b"wide gamut\0" + b"\0" * 4 + b"\0" * 4 + b"\0" * 3 + b"\0" * 67
    tags = [
        (b"desc", text),
        (b"wtpt", xyz(0.9642, 1.0, 0.8249)),
        (b"rXYZ", xyz(0.6097, 0.3111, 0.0195)),
        (b"gXYZ", xyz(0.2053, 0.6257, 0.0609)),
        (b"bXYZ", xyz(0.1492, 0.0632, 0.7446)),
        (b"rTRC", curv), (b"gTRC", curv), (b"bTRC", curv),
        (b"cprt", b"text" + b"\0" * 4 + b"CC0\0"),
    ]
    off = 128 + 4 + 12 * len(tags)
    table, data = b"", b""
    for sig, body in tags:
        while len(body) % 4:
            body += b"\0"
        table += sig + struct.pack(">II", off + len(data), len(body))
        data += body
    size = off + len(data)
    header = struct.pack(">I", size) + b"none" + bytes([2, 0x10, 0, 0]) + b"mntr" + b"RGB " + b"XYZ " + b"\0" * 12 + b"acsp" + b"\0" * 28 + s15(0.9642) + s15(1.0) + s15(0.8249) + b"\0" * 48
    return header + struct.pack(">I", len(tags)) + table + data


save("rgb-icc-wide-gamut", rgb, "/DeviceRGB", quality=85, icc_profile=wide_gamut_icc())
srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
save("rgb-icc-srgb", rgb, "/DeviceRGB", quality=85, icc_profile=srgb.tobytes())
# EXIF orientation 6 (rotate 90°): PDF ignores EXIF, the browser may not.
exif = Image.Exif()
exif[0x0112] = 6
save("rgb-exif-rotate", rgb, "/DeviceRGB", quality=85, exif=exif.tobytes())
# Soft mask and colour-key mask: masks are applied by pdf.js after decoding.
save("rgb-smask", rgb, "/DeviceRGB", "SMASK", quality=85)
save("rgb-colorkey", rgb, "/DeviceRGB", "/Mask [0 40 0 40 0 40]", quality=85)
# A larger, scan-like page (gray, 150 dpi A4) and an odd size (MCU padding).
scan = Image.new("L", (1240, 1754), 245)
d = ImageDraw.Draw(scan)
for y in range(120, 1650, 26):
    x = 110
    while x < 1100:
        w = 20 + (x * 7 + y * 3) % 80
        d.rectangle([x, y, x + w, y + 13], fill=30)
        x += w + 12
save("scan-gray-a4", scan, "/DeviceGray", quality=80)
save("rgb-odd-size", rgb.resize((637, 479)), "/DeviceRGB", quality=85)

with open(os.path.join(out, "variants.json"), "w") as f:
    json.dump(variants, f, indent=1)
print("\n".join(f"{v['name']:22} {v['width']}x{v['height']} {v['colorSpace']} {v['extra']}" for v in variants))
