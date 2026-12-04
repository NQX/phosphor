#!/usr/bin/env python3
"""Do stored normals agree with face winding, and with the sun side in the lightmaps? (needs ffmpeg)"""
import json, math, os, struct, subprocess
P = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); L = P + '/assets/glb/lightmaps/'
d = open(P + '/assets/glb/map_dm_acheron_bluffs/1212_map_dm_cliffs_150_wrl.glb', 'rb').read()
n = struct.unpack_from('<I', d, 12)[0]; g = json.loads(d[20:20+n]); b = d[28+n:]; uv = json.load(open(L + 'uv.json'))
def acc(i):
    a = g['accessors'][i]; v = g['bufferViews'][a['bufferView']]; k = {'SCALAR': 1, 'VEC3': 3}[a['type']]; c, s = {5126: ('f', 4), 5125: ('I', 4), 5123: ('H', 2)}[a['componentType']]
    o = v.get('byteOffset', 0) + a.get('byteOffset', 0); q = v.get('byteStride', k*s); return [struct.unpack_from('<%d%s' % (k, c), b, o+i*q) for i in range(a['count'])]
nrm = lambda v: [x/(math.sqrt(sum(y*y for y in v)) or 1) for x in v]
dot = lambda a, c: sum(x*y for x, y in zip(a, c))
def q(r, v):
    x, y, z, w = r; t = [2*(y*v[2]-z*v[1]), 2*(z*v[0]-x*v[2]), 2*(x*v[1]-y*v[0])]
    return [v[0]+w*t[0]+y*t[2]-z*t[1], v[1]+w*t[1]+z*t[0]-x*t[2], v[2]+w*t[2]+x*t[1]-y*t[0]]
root = g['nodes'][g['scenes'][0]['nodes'][0]]['rotation']; SUN = nrm((-100, 125, -55)); KEY = nrm((100, -25, 75))
light = lambda N: min(1, 40/255 + 160/255*(72/255 + .92*max(0, dot(N, SUN)) + .43*max(0, dot(N, KEY))))
for nd in g['nodes']:
    if nd.get('name') not in uv or not nd['name'].startswith('w_'): continue
    p = g['meshes'][nd['mesh']]['primitives'][0]; pos = acc(p['attributes']['POSITION']); no = acc(p['attributes']['NORMAL']); a = uv[nd['name']]
    ix = [x[0] for x in acc(p['indices'])] if 'indices' in p else range(len(pos)); f = L + nd['name'] + 'LightingMap.jpg'
    w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).decode().strip().split(',')[:2])
    px = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    R = lambda v: nrm(q(root, q(nd.get('rotation', (0, 0, 0, 1)), v))); agree = T = 0; bk = {}; ls = []; un = 0; ab = []; up = [0, 0]; bw = {}; lw = []
    for t in range(0, len(ix), 3):
        i, j, k = ix[t:t+3]; e = [pos[j][m]-pos[i][m] for m in range(3)]; c = [pos[k][m]-pos[i][m] for m in range(3)]
        fn = (e[1]*c[2]-e[2]*c[1], e[2]*c[0]-e[0]*c[2], e[0]*c[1]-e[1]*c[0]); s = [sum(no[z][m] for z in (i, j, k)) for m in range(3)]
        un += abs(math.sqrt(dot(no[i], no[i]))-1) > .05; agree += dot(nrm(fn), nrm(s)) > .5; T += 1; N = R(s); W = R(fn); ab.append(abs(dot(nrm(fn), nrm(s)))); up[0] += N[1] > 0; up[1] += W[1] > 0; lw.append(light(W)); ls.append(light(N))
        u = (a[2*i]+a[2*j]+a[2*k])/3; v = 1-(a[2*i+1]+a[2*j+1]+a[2*k+1])/3; y = px[min(h-1, int(v*h))*w+min(w-1, int(u*w))]
        bw.setdefault('sun' if dot(W, SUN) > .3 else 'away' if dot(W, SUN) < -.3 else 'side', []).append(y)
        bk.setdefault('sun' if dot(N, SUN) > .3 else 'away' if dot(N, SUN) < -.3 else 'side', []).append(y)
    print('   |dot| stored/face: min %.2f mean %.2f   facing up: stored %d%%, winding %d%%   light with winding normals %.2f   by winding: %s' % (min(ab), sum(ab)/T, 100*up[0]/T, 100*up[1]/T, sum(lw)/T, {k: '%d (n=%d)' % (sum(v)/len(v), len(v)) for k, v in sorted(bw.items())}))
    print('%-26s normals~winding %3d%%  non-unit %d  mean vertex light %.2f  lightmap by normal: %s' % (nd['name'], 100*agree/T, un, sum(ls)/T, {k: '%d (n=%d)' % (sum(v)/len(v), len(v)) for k, v in sorted(bk.items())}))
