#!/usr/bin/env python3
"""Menu data for F_Start / F_Settings / the pause panel -> assets/glb/menu/menu.json (served by vite).
Reads the score (VWSC, delta-encoded frames of 48-byte sprite records), the frame labels (VWLB), the cast list (MCsL)
and the member names (CAS* / CASt), and exports for the frames Start and SET1..SET6 every sprite with its member,
rect and colour, the plain text of the text members (XMED), the fields datSetPos1..6 and HSR.PausePanel (STXT),
and DEF.ConfigDefault. The bitmaps come from build_weapons.py.
Usage: python3 -I tools/build_menu.py"""
import json, os, re, struct

P = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIR = P + '/decompiled/phosphor_beta2_043/phosphor_beta2_043.dir'
OUT = P + '/assets/glb/menu'
FRAMES = ['Load', 'Build', 'HWCheck', 'EditorLayout', 'Start', 'SET1', 'SET2', 'SET3', 'SET4', 'SET5', 'SET6']
FIELDS = ['datSetPos%d' % i for i in range(1, 7)] + ['HSR.PausePanel', 'HSR.Speaker', 'HSR.MP3Player', 'HSR.EditorPanel', 'DEF.ConfigDefault', 'DOC.KeyCodes', 'txtVersion', 'txtAppName', 'txtBuildLifeSpan', 'txtURL', 'DEF.Base']

TEXTS = ['txtHWCheckMsg02']  # text members of a frame that only scripts put on the stage (F_HWCheck)

ns = {}
exec(open(P + '/tools/extract_3d.py').read().replace('main(sys.argv[1], sys.argv[2:])', ''), ns)


def xmed_text(b):
    """plain text of an XMED (text) member: the runs '\\x03' '0002' <len> <offset> '\\0' <hex len> ',' <bytes>"""
    runs = {}
    for m in re.finditer(rb'\x030002([0-9A-F]{8})([0-9A-F]{8})\x00([0-9A-F]+),', b):
        runs[int(m[2], 16)] = b[m.end():m.end() + int(m[3], 16)]
    raw = b''.join(runs[o] for o in sorted(runs))
    try: s = raw.decode('utf-8')  # the newer text members are UTF-8 (the copyright sign)
    except UnicodeDecodeError: s = raw.decode('mac_roman')
    return s.replace('\r', '\n')


def main():
    os.makedirs(OUT, exist_ok=True)
    e, tag, ch = ns['chunks'](open(DIR, 'rb').read())
    first = lambda t: next(b for tt, b in ch.values() if tt == t)
    # frame labels
    lb = first('VWLB'); n = struct.unpack_from('>H', lb, 0)[0]
    pairs = [struct.unpack_from('>HH', lb, 2 + 4 * i) for i in range(n)]; total = struct.unpack_from('>I', lb, 2 + 4 * n)[0]
    base = 2 + 4 * n + 4; ends = [q[1] for q in pairs[1:]] + [total]
    labels = {lb[base + pairs[i][1]:base + ends[i]].decode('latin1'): pairs[i][0] for i in range(n)}
    # score frames
    sc = first('VWSC'); cnt1 = struct.unpack_from('>i', sc, 16)[0]
    offs = struct.unpack_from('>%di' % cnt1, sc, 24); dbase = 24 + 4 * cnt1
    fr = sc[dbase + offs[0]:dbase + offs[1]]
    fsize, f1off, nframes, _, srs, nch, _ = struct.unpack_from('>IIIHHHH', fr, 0)
    buf = bytearray(nch * srs); frames = []; p = f1off
    while p < fsize and len(frames) < nframes:
        ln = struct.unpack_from('>H', fr, p)[0]; q = p + 2
        while q < p + ln:
            cs, co = struct.unpack_from('>HH', fr, q); q += 4; buf[co:co + cs] = fr[q:q + cs]; q += cs
        frames.append(bytes(buf)); p += ln
    # cast libraries and member names ("castLib:member" -> (name, type, CASt chunk))
    mc = first('MCsL'); off, _, ccount, per, _ = struct.unpack_from('>IHHHH', mc, 0)
    nofs = struct.unpack_from('>H', mc, off)[0]; ofs = struct.unpack_from('>%dI' % nofs, mc, off + 2)
    ilen = struct.unpack_from('>I', mc, off + 2 + 4 * nofs)[0]; ib = off + 2 + 4 * nofs + 4
    items = [mc[ib + ofs[i]:ib + (ofs[i + 1] if i + 1 < nofs else ilen)] for i in range(nofs)]
    key = first('KEY*'); cas, kids = {}, {}
    for o in range(12, len(key) - 11, 12):  # KEY* is little-endian, fourCCs reversed
        s, par, t = struct.unpack_from('<II4s', key, o); t = t[::-1].decode('latin1')
        if t == 'CAS*': cas[par] = s
        kids.setdefault(par, {})[t] = s
    members = {}
    for c in range(ccount):
        mn, _, cid = struct.unpack_from('>HHi', items[1 + c * per + 3], 0)
        if cid not in cas: continue
        b = ch[cas[cid]][1]
        for j, m in enumerate(struct.unpack_from('>%dI' % (len(b) // 4), b, 0)):
            if m and m in ch and ch[m][0] == 'CASt':
                typ, nm = ns['cast_name'](ch[m][1]); members[f'{c + 1}:{mn + j}'] = (nm, typ, m)
    byname = {v[0].lower(): v for v in members.values()}

    def member_text(name):
        k = kids.get(byname[name.lower()][2], {})
        if 'XMED' in k: return xmed_text(ch[k['XMED']][1])
        if 'STXT' in k:
            b = ch[k['STXT']][1]; o, tl = struct.unpack_from('>II', b, 0)
            return b[o:o + tl].decode('mac_roman').replace('\r', '\n')
        return None

    out = {'labels': labels, 'frames': {}, 'texts': {}, 'fields': {}}
    for label in FRAMES:
        f = frames[labels[label] - 1]; spr = []
        for k in range(6, nch):
            r = f[k * srs:(k + 1) * srs]
            if not any(r[:24]): continue
            typ, ink, fc, bc, cl, cm, scr, top, left, h, w, cc, blend, thick, flags = struct.unpack_from('>BBBBHHIhhhhBBBB', r, 0)
            if not cl: continue
            name, mtyp, _ = members.get(f'{cl}:{cm}', ('?', 0, 0))
            rest = r[24:32]
            color = '#%02x%02x%02x' % (fc, rest[0], rest[2]) if cc & 16 else 'p%d' % fc  # RGB fore colour, else a palette index
            spr.append({'ch': k - 5, 'member': name, 'type': mtyp, 'x': left, 'y': top, 'w': w, 'h': h, 'color': color, 'ink': ink & 0x3f, 'blend': blend,
                        'rot': struct.unpack_from('>h', rest, 6)[0] / 100})  # rotation in 1/100 degrees (the corner markers)
            if mtyp == 15 and name not in out['texts']: out['texts'][name] = member_text(name)
        out['frames'][label] = spr
    for name in FIELDS: out['fields'][name] = member_text(name)
    for name in TEXTS: out['texts'][name] = member_text(name)
    json.dump(out, open(OUT + '/menu.json', 'w'), indent=None, separators=(',', ':'), ensure_ascii=False)
    print({k: len(v) for k, v in out['frames'].items()}, len(out['texts']), 'texts')


main()
