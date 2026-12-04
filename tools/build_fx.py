#!/usr/bin/env python3
"""Textures for the C_MapScript / C_World effects -> assets/glb/fx/ (served by vite).
Copies the JPEG members and decodes ALFA chunks (PackBits, one byte per pixel, rows top to bottom)
into grayscale PNGs <name>_alpha.png, but only where the alpha is not fully opaque.
Usage: python3 -I tools/build_fx.py"""
import os, shutil, struct, zlib

P = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CST = P + '/decompiled/map_dm_acheron_bluffs/map_dm_acheron_bluffs.cst'
TEX = P + '/assets/textures/map_dm_acheron_bluffs'
OUT = P + '/assets/glb/fx'
NAMES = ['water%02d' % i for i in range(32)] + ['fan_room_wall_R-FACES01LightingMap%02d' % i for i in range(12)] + \
        ['waterfall_mask2', 'si_fi_36C_redglow', 'si_fi_13C']

ns = {}
exec(open(P + '/tools/extract_3d.py').read().replace('main(sys.argv[1], sys.argv[2:])', ''), ns)


def packbits(b, size):
    out, i = bytearray(), 0
    while i < len(b) and len(out) < size:
        n = b[i]; i += 1
        if n < 128: out += b[i:i + n + 1]; i += n + 1
        elif n > 128: out += bytes([b[i]]) * (257 - n); i += 1
    return bytes(out[:size])


def png_gray(path, w, h, px):
    raw = b''.join(b'\0' + px[y * w:(y + 1) * w] for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 0, 0, 0, 0))
                            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def main():
    os.makedirs(OUT, exist_ok=True)
    for n in NAMES: shutil.copy(f'{TEX}/{n}.jpg', f'{OUT}/{n}.jpg')
    e, tag, ch = ns['chunks'](open(CST, 'rb').read()); own = {}
    for t, b in ch.values():
        if t == 'KEY*':
            esz, _, _, u = struct.unpack_from(e + 'HHII', b, 0)
            for i in range(u):
                s, c = struct.unpack_from(e + 'II', b, 12 + i * esz); own[s] = c
    for i, (t, b) in sorted(ch.items()):
        if t != 'ALFA': continue
        c = ch.get(own.get(i))
        if not c or c[0] != 'CASt': continue
        name = ns['cast_name'](c[1])[1]
        if name not in NAMES: continue
        _, ilen, slen = struct.unpack_from('>III', c[1], 0)
        top, left, bottom, right = struct.unpack_from('>hhhh', c[1], 12 + ilen + 2)  # bitmap spec: rowBytes, rect
        w, h = right - left, bottom - top
        a = packbits(b, w * h)
        opaque = len(a) == w * h and min(a) == 255
        print(f'{name:40s} {w}x{h} alpha ' + ('opaque' if opaque else f'min {min(a)} max {max(a)}'))
        if not opaque: png_gray(f'{OUT}/{name}_alpha.png', w, h, a)


main()
