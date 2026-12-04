#!/usr/bin/env python3
"""Textures for C_Weapon / C_MissileSys / C_Overlay (crosshair, scope) -> assets/glb/weapons/ (served by vite).
JPEG members are copied; ALFA chunks (PackBits, 1 byte per pixel) become <name>_alpha.png; members without a JPEG
(raw BITD, e.g. Exp2_b17) become <name>.png with RGBA. manifest.json maps member name -> {img, alpha}.
Usage: python3 -I tools/build_weapons.py"""
import json, os, re, shutil, struct, zlib

P = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = P + '/decompiled/phosphor_beta2_043/phosphor_beta2_043.dir'
MAPCAST = P + '/decompiled/map_dm_acheron_bluffs/map_dm_acheron_bluffs.cst'  # the corona and lens flare bitmaps (C_Overlay)
TEX = P + '/assets/textures/phosphor_beta2_043'
OUT = P + '/assets/glb/weapons'
NAMES = ['Flarel~6', 'CH_FX_Grzeb7_00_s50', 'flare2', 'mf_de_fpv00_00', 'clear_8x8',
         'crosshair_none', 'crosshair_pulse', 'crosshair_machine', 'crosshair_rocket', 'crosshair_rifle', 'crosshair_rifle_zoom',
         'rcw_reticle_256_002_512x256', 'rcw_reticle_2x2',
         'burnmark3', 'bullethole1', 'burnmark1', 'ceramic_mrk_a80', 'triparticle', 'smokepuff', 'us1_a05', 'stone_gib2', 'rock_concert2_b120_s2_s25', 'rock_concert2_b100_s3_s50', 'armorpanel_003_50', 'weaponpanel_003_50', 'weaponpanel_002_numerals_14pt', 'msgboxpanel_003', 'Shadow_64_feather4', 'CH_FX_Grzeb4_00_sat50',
         'menu_composite_02_normal', 'menu_composite_02_multiplayer', 'btn_128x32_002_hi', 'bmpCorner', 'Settings_Controls_InputBoxBorder4',
         'speaker_icon_level0', 'speaker_icon_level1', 'speaker_icon_level2', 'speaker_icon_level3', 'speaker_icon_hi', 'speaker_mute', 'scoreboardpanel_001', 'msgstatus_001', 'blooddecalA_tw128_00', 'blooddecalB_tw128_00', 'blooddecalC_tw128_00', 'bloodD_tw128_00', 'bloodA_tw256_00', 'bloodF_tw128_00', 'blooddecalC_tw128_PS03', 'Corona.3', 'sun02', 'sun03', 'sun04', 'sun05', 'sun06', 'sun_haze01_00000', 'chat_icon_04', 'mp3player_002_bg', 'mp3player_001_hi', 'mp3player_001_indicator',
         'editor_bg_016', 'editor_bg_016_hi', 'bmp8x8_YELLOW', 'NP_PathNode', 'NP_PlayerStart', 'NP_JumpSpot', 'NP_LiftCenter', 'NP_Teleporter', 'NP_AmbushPoint', 'NP_NavTarget', 'NP_BlockedPath', 'NP_InventorySpot'] + ['weaponpanel_002_names_%02d' % i for i in range(1, 6)] + \
        ['Impact_a_s50_%02d' % i for i in range(5)] + ['we_b%02d' % i for i in range(18)] + \
        ['Exp2_b%02d' % i for i in range(18)] + ['Exp3_c%02d' % i for i in range(9)]

ns = {}
exec(open(P + '/tools/extract_3d.py').read().replace('main(sys.argv[1], sys.argv[2:])', ''), ns)
safe = lambda n: re.sub(r'[^A-Za-z0-9_.-]+', '_', n)


def packbits(b, size):
    out, i = bytearray(), 0
    while i < len(b) and len(out) < size:
        n = b[i]; i += 1
        if n < 128: out += b[i:i + n + 1]; i += n + 1
        elif n > 128: out += bytes([b[i]]) * (257 - n); i += 1
    return bytes(out[:size])


def png(path, w, h, px, ch):
    raw = b''.join(b'\0' + px[y * w * ch:(y + 1) * w * ch] for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, {1: 0, 4: 6}[ch], 0, 0, 0))
                            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def main():
    os.makedirs(OUT, exist_ok=True)
    man = {}
    for src in (DIR, MAPCAST): extract(src, man)
    missing = [n for n in NAMES if n not in man]
    if missing: print('MISSING', missing)
    json.dump(man, open(f'{OUT}/manifest.json', 'w'), indent=1, sort_keys=True)


def extract(src, man):
    e, tag, ch = ns['chunks'](open(src, 'rb').read()); own = {}
    for t, b in ch.values():
        if t == 'KEY*':
            esz, _, _, u = struct.unpack_from(e + 'HHII', b, 0)
            for i in range(u):
                s, c = struct.unpack_from(e + 'II', b, 12 + i * esz); own.setdefault(c, []).append(s)
    for cid, (t, b) in ch.items():
        if t != 'CASt': continue
        name = ns['cast_name'](b)[1]
        if name not in NAMES or name in man: continue
        _, ilen, _ = struct.unpack_from('>III', b, 0)
        top, left, bottom, right = struct.unpack_from('>hhhh', b, 12 + ilen + 2)
        w, h = right - left, bottom - top
        kids = {ch[s][0]: ch[s][1] for s in own.get(cid, []) if s in ch}
        a = (kids['ALFA'] if len(kids['ALFA']) == w * h else packbits(kids['ALFA'], w * h)) if 'ALFA' in kids else None  # (8 x 8: stored raw)
        opaque = a is None or min(a) == 255
        entry = {}
        if 'ediM' in kids:
            entry['img'] = safe(name) + '.jpg'
            open(f'{OUT}/{entry["img"]}', 'wb').write(kids['ediM'])
            if not opaque:
                entry['alpha'] = safe(name) + '_alpha.png'; png(f'{OUT}/{entry["alpha"]}', w, h, a, 1)
        elif 'BITD' in kids:
            raw = kids['BITD']
            if len(raw) == w * h * 4:  # uncompressed 32 bit (rcw_reticle_2x2): interleaved A, R, G, B
                rgba = bytearray(b''.join(bytes([raw[i + 1], raw[i + 2], raw[i + 3], a[i // 4] if a else raw[i]]) for i in range(0, len(raw), 4)))
                px = b''
            else:
                px = packbits(raw, w * h * 4)
            if not px: pass
            elif len(px) == w * h * 4:  # PackBits 32 bit: per row the planes A, R, G, B
                rgba = bytearray(w * h * 4)
                for y in range(h):
                    r = px[y * w * 4:(y + 1) * w * 4]
                    for x in range(w):
                        rgba[(y * w + x) * 4:(y * w + x) * 4 + 4] = bytes([r[w + x], r[2 * w + x], r[3 * w + x], a[y * w + x] if a else r[x]])
            else:  # 8 bit (clear_8x8): only the alpha matters
                rgba = bytearray(b''.join(bytes([255, 255, 255, a[i] if a else 255]) for i in range(w * h)))
            entry['img'] = safe(name) + '.png'; png(f'{OUT}/{entry["img"]}', w, h, bytes(rgba), 4)
        else:
            continue
        man[name] = entry
        print(f'{name:32s} {w}x{h} {"/".join(kids)}' + ('' if opaque else f' alpha {min(a)}..{max(a)}'))


main()
