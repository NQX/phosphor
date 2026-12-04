#!/usr/bin/env python3
"""Extract Shockwave 3D (3DEM/IFX) members, named by cast member, from the
uncompressed .dir/.cst files ProjectorRays writes. Usage: extract_3d.py OUT FILE..."""
import os, re, struct, sys

def chunks(d):
    e = '<' if d[:4] == b'XFIR' else '>'
    tag = (lambda b: b[::-1].decode('latin1')) if e == '<' else (lambda b: b.decode('latin1'))
    u32 = lambda o: struct.unpack_from(e + 'I', d, o)[0]
    assert tag(d[12:16]) == 'imap'
    m = u32(24)                                   # mmap offset
    assert tag(d[m:m+4]) == 'mmap'
    hlen, elen = struct.unpack_from(e + 'HH', d, m + 8)
    used = u32(m + 16)
    out = {}
    for i in range(used):
        o = m + 8 + hlen + i * elen
        t, n, off = tag(d[o:o+4]), u32(o + 4), u32(o + 8)
        if t not in ('free', 'junk'):
            out[i] = (t, d[off + 8:off + 8 + n])
    return e, tag, out

def cast_name(c):
    typ, ilen, _ = struct.unpack_from('>III', c, 0)
    info = c[12:12 + ilen]
    if len(info) < 20: return typ, ''
    off = struct.unpack_from('>I', info, 0)[0]
    n = struct.unpack_from('>H', info, off)[0]
    if n < 2: return typ, ''
    o = struct.unpack_from('>%dI' % n, info, off + 2)
    base = off + 2 + 4 * n + 4                     # offset table, then items length
    s = info[base + o[1]:base + (o[2] if n > 2 else len(info))]
    return typ, s[1:1 + s[0]].decode('latin1') if s else ''

def main(out, files):
    for f in files:
        d = open(f, 'rb').read()
        e, tag, ch = chunks(d)
        owner = {}
        for t, b in ch.values():
            if t == 'KEY*':
                esz, _, _, used = struct.unpack_from(e + 'HHII', b, 0)
                for i in range(used):
                    o = 12 + i * esz
                    owner[struct.unpack_from(e + 'I', b, o)[0]] = struct.unpack_from(e + 'I', b, o + 4)[0]
        dst = os.path.join(out, os.path.splitext(os.path.basename(f))[0])
        os.makedirs(dst, exist_ok=True)
        n = unnamed = 0
        for i, (t, b) in sorted(ch.items()):
            if t != 'XMED' or b[:4] != b'3DEM': continue
            c = ch.get(owner.get(i))
            name = cast_name(c[1])[1] if c and c[0] == 'CASt' else ''
            unnamed += not name
            safe = re.sub(r'[^A-Za-z0-9_.-]+', '_', name) or 'member'
            p = os.path.join(dst, '%04d_%s.xmed' % (i, safe))
            open(p, 'wb').write(b); n += 1
            print('%8d  %s' % (len(b), os.path.relpath(p, out)))
        print('== %s: %d members, %d unnamed' % (os.path.basename(f), n, unnamed))

main(sys.argv[1], sys.argv[2:])
