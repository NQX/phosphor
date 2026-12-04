#!/usr/bin/env python3
"""Sound members of snd_core -> assets/glb/sounds/<name>.wav (served by vite at /sounds/) + manifest.json.
The 'snd ' chunks are Mac 'snd ' format 2 resources: one bufferCmd pointing at an extended sound header
(encode 0xFF/0xFD, big-endian PCM). member.loop is the cast member's info flag (bit 0x10 clear = loop), not the
sample's loop points (some non-looping members carry them too). Usage: python3 -I tools/build_sounds.py"""
import json, os, shutil, struct
P = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CSTS = [P + '/decompiled/snd_core/snd_core.cst', P + '/decompiled/map_dm_acheron_bluffs/map_dm_acheron_bluffs.cst']  # core + map ambients
OUT = P + '/assets/glb/sounds'
ns = {}
exec(open(P + '/tools/extract_3d.py').read().replace('main(sys.argv[1], sys.argv[2:])', ''), ns)


def wav(path, ch, rate, bits, pcm_le):
    blk = ch * bits // 8
    open(path, 'wb').write(b'RIFF' + struct.pack('<I', 36 + len(pcm_le)) + b'WAVEfmt ' +
                           struct.pack('<IHHIIHH', 16, 1, ch, rate, rate * blk, blk, bits) + b'data' + struct.pack('<I', len(pcm_le)) + pcm_le)


def main():
    os.makedirs(OUT, exist_ok=True)
    man = {}
    for cst in CSTS: extract(cst, man)
    finish(man)


def extract(cst, man):
    e, tag, ch = ns['chunks'](open(cst, 'rb').read()); own = {}
    for t, b in ch.values():
        if t == 'KEY*':
            esz, _, _, u = struct.unpack_from(e + 'HHII', b, 0)
            for i in range(u):
                s, c = struct.unpack_from(e + 'II', b, 12 + i * esz); own[s] = c
    for i, (t, b) in sorted(ch.items()):
        if t != 'snd ': continue
        cast = ch[own[i]][1]; name = ns['cast_name'](cast)[1]
        ilen, = struct.unpack_from('>I', cast, 4)
        loop = ilen >= 16 and not struct.unpack_from('>I', cast, 12 + 12)[0] & 16
        fmt, = struct.unpack_from('>H', b, 0)
        assert fmt == 2, name
        ncmd, = struct.unpack_from('>H', b, 4)
        cmd, p1, off = struct.unpack_from('>HHI', b, 6)
        assert cmd & 0x7fff == 0x51, (name, hex(cmd))
        _, nch, rate, loop_s, loop_e, enc, base = struct.unpack_from('>IIIIIBB', b, off)
        rate >>= 16
        if enc in (0xFF, 0xFD):  # extended header (Director writes 0xFD)
            frames, = struct.unpack_from('>I', b, off + 22)
            bits, = struct.unpack_from('>H', b, off + 48)
            data = b[off + 64:]
        elif enc == 0:  # standard header: nch is the byte count, 8-bit unsigned mono
            frames, nch, bits, data = nch, 1, 8, b[off + 22:off + 22 + nch]
        else: raise SystemExit(f'{name}: encoding {enc:#x}')
        n = frames * nch * bits // 8
        data = data[:n]
        if bits == 16: pcm = b''.join(data[j + 1:j + 2] + data[j:j + 1] for j in range(0, len(data) - 1, 2))
        else: pcm = data
        wav(f'{OUT}/{name}.wav', nch, rate, bits, pcm)
        man[name] = {'loop': bool(loop), 'duration': round(frames / rate, 4)}
        if loop and loop_e: man[name].update(loopStart=round(loop_s / rate, 5), loopEnd=round(loop_e / rate, 5))
        if loop: print(f'{name:45s} loop {loop_s}..{loop_e} of {frames}')


def finish(man):
    json.dump(man, open(f'{OUT}/manifest.json', 'w'), indent=1, sort_keys=True)
    shutil.copy(P + '/assets/text/snd_core/DEF.Sound.txt', OUT + '/DEF.Sound.txt')  # from tools/extract_text.py
    for f in ['MAP.dm_acheron_bluffs.txt', 'ZON.dm_acheron_bluffs.txt']:  # map ambients and camera zones
        shutil.copy(P + '/assets/text/map_dm_acheron_bluffs/' + f, OUT + '/' + f)
    print(len(man), 'sounds')


main()
