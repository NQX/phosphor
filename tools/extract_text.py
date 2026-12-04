#!/usr/bin/env python3
"""Extract the plain text of text members (Xtra 'FFFF0000...' XMED). Usage: extract_text.py OUT FILE...
Text runs are '\\x03' '0002' <record len:8 hex> <text offset:8 hex> '\\0' <hex len> ',' <bytes>."""
import os, re, struct, sys
src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'extract_3d.py')).read()
ns = {}; exec(src.replace('main(sys.argv[1], sys.argv[2:])', ''), ns)
def text(b):
    runs = {}                                           # text offset -> bytes
    for m in re.finditer(rb'\x030002([0-9A-F]{8})([0-9A-F]{8})\x00([0-9A-F]+),', b):
        runs[int(m[2], 16)] = b[m.end():m.end() + int(m[3], 16)]
    out = b''
    for o in sorted(runs):
        if o != len(out): print('  warning: text gap at', o, len(out))
        out += runs[o]
    return out.decode('mac_roman').replace('\r', '\n')
if __name__ == '__main__':
    for f in sys.argv[2:]:
        e, tag, ch = ns['chunks'](open(f, 'rb').read()); own = {}
        for t, b in ch.values():
            if t == 'KEY*':
                esz, _, _, u = struct.unpack_from(e + 'HHII', b, 0)
                for i in range(u):
                    s, c = struct.unpack_from(e + 'II', b, 12 + i * esz); own[s] = c
        dst = os.path.join(sys.argv[1], os.path.splitext(os.path.basename(f))[0]); os.makedirs(dst, exist_ok=True); n = 0
        for i, (t, b) in sorted(ch.items()):
            if t != 'XMED' or b[:8] != b'FFFF0000': continue
            c = ch.get(own.get(i)); name = ns['cast_name'](c[1])[1] if c and c[0] == 'CASt' else ''
            open(os.path.join(dst, (re.sub(r'[^A-Za-z0-9_.-]+', '_', name) or 'member_%d' % i) + '.txt'), 'w').write(text(b)); n += 1
        print(os.path.basename(f), n, 'text members')
