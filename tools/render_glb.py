#!/usr/bin/env python3
"""Flat-shaded software render of GLBs (no textures, skins in bind pose).
Usage: render_glb.py OUT.png yaw pitch FILE... (several files = side by side; prefix '+' = same scene as previous)"""
import json, math, struct, sys, zlib
def tris(f):
    d = open(f, 'rb').read(); n = struct.unpack_from('<I', d, 12)[0]; g = json.loads(d[20:20+n]); b = d[28+n:]
    def acc(i):
        a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; k = {'SCALAR': 1, 'VEC3': 3}[a['type']]
        c, s = {5126: ('f', 4), 5125: ('I', 4), 5123: ('H', 2), 5121: ('B', 1)}[a['componentType']]
        o = v.get('byteOffset', 0) + a.get('byteOffset', 0); st = v.get('byteStride', k*s)
        return [struct.unpack_from('<%d%s' % (k, c), b, o + i*st) for i in range(a['count'])]
    def mat(nd):
        if 'matrix' in nd: m = nd['matrix']; return [[m[c*4+r] for c in range(4)] for r in range(4)]
        x, y, z, w = nd.get('rotation', (0, 0, 0, 1)); S = nd.get('scale', (1, 1, 1)); T = nd.get('translation', (0, 0, 0))
        R = [[1-2*(y*y+z*z), 2*(x*y-z*w), 2*(x*z+y*w)], [2*(x*y+z*w), 1-2*(x*x+z*z), 2*(y*z-x*w)], [2*(x*z-y*w), 2*(y*z+x*w), 1-2*(x*x+y*y)]]
        return [[R[r][c]*S[c] for c in range(3)] + [T[r]] for r in range(3)] + [[0, 0, 0, 1]]
    mul = lambda a, b: [[sum(a[r][k]*b[k][c] for k in range(4)) for c in range(4)] for r in range(4)]
    I = [[float(r == c) for c in range(4)] for r in range(4)]; out = []
    def walk(i, m):
        nd = g['nodes'][i]; m = mul(m, mat(nd))
        if 'mesh' in nd:
            w = I if 'skin' in nd else m
            for p in g['meshes'][nd['mesh']]['primitives']:
                v = [tuple(sum(w[r][c]*q[c] for c in range(3)) + w[r][3] for r in range(3)) for q in acc(p['attributes']['POSITION'])]
                ix = [x[0] for x in acc(p['indices'])] if 'indices' in p else range(len(v))
                out.extend((v[ix[j]], v[ix[j+1]], v[ix[j+2]]) for j in range(0, len(ix)-2, 3))
        for c in nd.get('children', []): walk(c, m)
    for r in g['scenes'][g.get('scene', 0)]['nodes']: walk(r, I)
    return out
def main(out, yaw, pitch, files):
    groups = []
    for f in files:
        if f[0] == '+': groups[-1] += tris(f[1:])
        else: groups.append(tris(f))
    S = 1100 if len(groups) == 1 else 420; W = S*len(groups); px = bytearray(b'\x22\x26\x33'*(W*S)); zb = [-1e30]*(W*S)
    cy, sy, cp, sp = math.cos(yaw), math.sin(yaw), math.cos(pitch), math.sin(pitch)
    def rot(v): x, y, z = v; x, z = x*cy+z*sy, -x*sy+z*cy; return x, y*cp-z*sp, y*sp+z*cp
    for gi, T in enumerate(groups):
        T = [tuple(map(rot, t)) for t in T]; xs = [v[0] for t in T for v in t]; ys = [v[1] for t in T for v in t]
        k = S*.94/max(max(xs)-min(xs), max(ys)-min(ys)); mx, my = (max(xs)+min(xs))/2, (max(ys)+min(ys))/2
        for a, b, c in T:
            u = [b[i]-a[i] for i in range(3)]; w = [c[i]-a[i] for i in range(3)]
            n = (u[1]*w[2]-u[2]*w[1], u[2]*w[0]-u[0]*w[2], u[0]*w[1]-u[1]*w[0]); L = math.sqrt(sum(q*q for q in n)) or 1
            s = int(50+200*abs(n[0]*.35+n[1]*.55+n[2]*.75)/L); s = min(s, 255)
            P = [((v[0]-mx)*k+S/2, S/2-(v[1]-my)*k, v[2]) for v in (a, b, c)]
            (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = P; D = (y1-y2)*(x0-x2)+(x2-x1)*(y0-y2)
            if abs(D) < 1e-9: continue
            for y in range(max(0, int(min(y0, y1, y2))), min(S, int(max(y0, y1, y2))+2)):
                for x in range(max(0, int(min(x0, x1, x2))), min(S, int(max(x0, x1, x2))+2)):
                    l = ((y1-y2)*(x-x2)+(x2-x1)*(y-y2))/D; m = ((y2-y0)*(x-x2)+(x0-x2)*(y-y2))/D; q = 1-l-m
                    if l < 0 or m < 0 or q < 0: continue
                    z = l*z0+m*z1+q*z2; i = y*W+x+gi*S
                    if z > zb[i]: zb[i] = z; px[i*3:i*3+3] = bytes((s, s, int(s*.9)))
    ch = lambda t, b: struct.pack('>I', len(b))+t+b+struct.pack('>I', zlib.crc32(t+b))
    raw = b''.join(b'\0'+bytes(px[y*W*3:(y+1)*W*3]) for y in range(S))
    open(out, 'wb').write(b'\x89PNG\r\n\x1a\n'+ch(b'IHDR', struct.pack('>IIBBBBB', W, S, 8, 2, 0, 0, 0))+ch(b'IDAT', zlib.compress(raw))+ch(b'IEND', b''))
main(sys.argv[1], math.radians(float(sys.argv[2])), math.radians(float(sys.argv[3])), sys.argv[4:])
