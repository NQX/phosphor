#!/usr/bin/env python3
"""Summarise GLBs. Usage: check_glb.py FILE..."""
import json, os, struct, sys
for f in sys.argv[1:]:
    d = open(f, 'rb').read(); n = struct.unpack_from('<I', d, 12)[0]; g = json.loads(d[20:20+n]); A = g.get('accessors', [])
    v = t = 0; lo = [1e30]*3; hi = [-1e30]*3
    for m in g.get('meshes', []):
        for p in m['primitives']:
            a = A[p['attributes']['POSITION']]; v += a['count']
            t += (A[p['indices']]['count'] if 'indices' in p else a['count'])//3
            lo = [min(x, y) for x, y in zip(lo, a.get('min', lo))]; hi = [max(x, y) for x, y in zip(hi, a.get('max', hi))]
    print('%-48s mesh %-3d vert %-6d tri %-6d tex %-3d skin %d anim %-3d local-bbox %s %s' % (os.path.basename(f), len(g.get('meshes', [])), v, t, len(g.get('images', [])), len(g.get('skins', [])), len(g.get('animations', [])), [round(x) for x in lo], [round(x) for x in hi]))
