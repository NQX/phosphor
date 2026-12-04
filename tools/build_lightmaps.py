#!/usr/bin/env python3
"""LMDnnn.txt (second UV set per map mesh) -> assets/glb/lightmaps/uv.json, plus an order sanity check."""
import json, math, os, re, shutil, statistics as st, struct, random
P = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); T = P + '/assets/text/map_dm_acheron_bluffs'; out = P + '/assets/glb/lightmaps'
os.makedirs(out, exist_ok=True)
d = open(P + '/assets/glb/map_dm_acheron_bluffs/1212_map_dm_cliffs_150_wrl.glb', 'rb').read()
n = struct.unpack_from('<I', d, 12)[0]; g = json.loads(d[20:20+n]); b = d[28+n:]
def acc(i):
    a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; k = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
    c, s = {5126: ('f', 4), 5125: ('I', 4), 5123: ('H', 2)}[a['componentType']]; o = v.get('byteOffset', 0) + a.get('byteOffset', 0); q = v.get('byteStride', k*s)
    return [struct.unpack_from('<%d%s' % (k, c), b, o+i*q) for i in range(a['count'])]
res = {}; nodes = [x for x in g['nodes'] if 'mesh' in x]
for i in range(1, 26):
    uv = [tuple(map(float, m)) for m in re.findall(r'\[([-\d.]+), ([-\d.]+)\]', open(T + '/LMD%03d.txt' % i).read())]
    nd = nodes[i-1]; pr = g['meshes'][nd['mesh']]['primitives']; pos = acc(pr[0]['attributes']['POSITION'])
    ix = [x[0] for x in acc(pr[0]['indices'])] if 'indices' in pr[0] else list(range(len(pos)))
    def spread(u):
        r = []
        for t in range(0, len(ix), 3):
            A, B, C = (pos[j] for j in ix[t:t+3]); a, e, c = (u[j] for j in ix[t:t+3])
            p = [B[k]-A[k] for k in range(3)]; q = [C[k]-A[k] for k in range(3)]
            x = math.sqrt((p[1]*q[2]-p[2]*q[1])**2+(p[2]*q[0]-p[0]*q[2])**2+(p[0]*q[1]-p[1]*q[0])**2); y = abs((e[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(e[1]-a[1]))
            if x > 1 and y > 1e-6: r.append(math.log(y/x))
        return st.pstdev(r) if len(r) > 2 else 0
    ok = len(uv) == len(pos) and len(pr) == 1
    if ok:
        sh = uv[:]; random.Random(1).shuffle(sh); res[nd['name']] = [round(x, 4) for q in uv for x in q]
        print('%2d %-32s %4d uv  area-ratio spread %.2f (shuffled %.2f)' % (i, nd['name'], len(uv), spread(uv), spread(sh)))
    else: print(i, nd['name'], 'MISMATCH', len(uv), len(pos), len(pr))
    src = P + '/assets/textures/map_dm_acheron_bluffs/%sLightingMap.jpg' % nd['name']
    if os.path.exists(src): shutil.copy(src, out)
    else: print('   no lightmap image', src)
for s in 'UNESW': shutil.copy(P + '/assets/textures/map_dm_acheron_bluffs/atmSunset_v_12c_%s.jpg' % s, out)
json.dump(res, open(out + '/uv.json', 'w'))
