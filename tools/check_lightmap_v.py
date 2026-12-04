#!/usr/bin/env python3
"""Which V direction makes triangles hit lightmap islands instead of the black background? (needs ffmpeg)"""
import json, os, subprocess
L = os.path.dirname(os.path.dirname(os.path.abspath(__file__))) + '/assets/glb/lightmaps/'
uv = json.load(open(L + 'uv.json')); tot = [[0, 0.0], [0, 0.0]]; N = 0
for name, a in uv.items():
    f = L + name + 'LightingMap.jpg'
    w, h = map(int, subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).decode().strip().split(',')[:2])
    px = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'])
    r = [[0, 0.0], [0, 0.0]]; n = 0
    for t in range(0, len(a) - 5, 6):
        for wts in ((1/3, 1/3, 1/3), (.6, .2, .2), (.2, .6, .2), (.2, .2, .6)):
            u = sum(wts[k]*a[t+2*k] for k in range(3)); v = sum(wts[k]*a[t+2*k+1] for k in range(3)); n += 1
            for m, y in enumerate((1 - v, v)):      # 0: v up (three.js flipY=true)  1: v down
                p = px[min(h-1, max(0, int(y*h)))*w + min(w-1, max(0, int(u*w)))]; r[m][0] += p < 12; r[m][1] += p
    N += n
    for m in (0, 1): tot[m][0] += r[m][0]; tot[m][1] += r[m][1]
    print('%-32s %4dx%-4d  v-up: black %3d%% mean %3d   v-down: black %3d%% mean %3d' % (name, w, h, 100*r[0][0]/n, r[0][1]/n, 100*r[1][0]/n, r[1][1]/n))
print('TOTAL  v-up black %.1f%% mean %.0f   v-down black %.1f%% mean %.0f' % (100*tot[0][0]/N, tot[0][1]/N, 100*tot[1][0]/N, tot[1][1]/N))
