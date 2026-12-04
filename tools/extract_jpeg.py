#!/usr/bin/env python3
"""Extract JPEG bitmap members (ediM), named by cast member. Alpha planes (ALFA) are not handled yet.
Usage: extract_jpeg.py OUT FILE..."""
import os, re, struct, sys
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'extract_3d.py')).read()
ns = {}; exec(src.replace('main(sys.argv[1], sys.argv[2:])', ''), ns)
for f in sys.argv[2:]:
    e, tag, ch = ns['chunks'](open(f, 'rb').read()); own = {}
    for t, b in ch.values():
        if t == 'KEY*':
            esz, _, _, u = struct.unpack_from(e + 'HHII', b, 0)
            for i in range(u):
                s, c = struct.unpack_from(e + 'II', b, 12 + i * esz); own[s] = c
    dst = os.path.join(sys.argv[1], os.path.splitext(os.path.basename(f))[0]); os.makedirs(dst, exist_ok=True); n = 0; seen = set()
    for i, (t, b) in sorted(ch.items()):
        if t != 'ediM' or b[:3] != b'\xff\xd8\xff': continue
        c = ch.get(own.get(i)); name = ns['cast_name'](c[1])[1] if c and c[0] == 'CASt' else ''
        name = re.sub(r'[^A-Za-z0-9_.-]+', '_', name) or 'member_%d' % i
        if name in seen: name += '_%d' % i
        seen.add(name); open(os.path.join(dst, name + '.jpg'), 'wb').write(b); n += 1
    print(os.path.basename(f), n, 'jpegs')
