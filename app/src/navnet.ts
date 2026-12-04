// Port of C_NavNet / C_NavNode (ReadNavigationNetwork, bin space, player starts, special nodes, and the editing part
// C_Editor uses: AddNode .. SaveNavNodes, CalcNavNodes with ReachTest) and M_AStar.FindPath. No rendering in here, so it also runs in Node (test/bots.test.mjs). Lists are 1-based like Lingo.
import { Vector3 } from 'three';
import { Collision, CFG, type TriWorld } from './physics.ts';

export type NavType = 'PATHNODE' | 'PLAYERSTART' | 'JUMPSPOT' | 'LIFTCENTER' | 'TELEPORTER' | 'AMBUSHPOINT' | 'NAVTARGET' | 'BLOCKEDPATH' | 'INVENTORYSPOT';
export interface NavNode {
  /** pTypeComp: the type as AddNode got it ("PS", "IS_HL_AR", "IS_01_02", ..., without "#") */
  typeComp: string;
  type: NavType;
  /** pSubType: #HEALTH / #AMMO / #WEAPON for inventory spots, #jumppad for jump spots on a pad (InitSpecialNodes) */
  subType: string; subSubType: string;
  position: Vector3; connect: number[]; distance: number[]; target: number[];
  inUse: boolean;
}

/** Lingo integer(): rounds half away from zero */
export const lingoInt = (v: number) => Math.sign(v) * Math.round(Math.abs(v));

const TYPES: Record<string, NavType> = {
  PN: 'PATHNODE', PS: 'PLAYERSTART', JS: 'JUMPSPOT', LC: 'LIFTCENTER', TP: 'TELEPORTER',
  AP: 'AMBUSHPOINT', NT: 'NAVTARGET', BP: 'BLOCKEDPATH', IS: 'INVENTORYSPOT',
};
const SUB: Record<string, string> = { HL: 'HEALTH', AM: 'AMMO', WP: 'WEAPON' };
const SUBSUB: Record<string, Record<string, string>> = {
  HEALTH: { HL: 'HEALTH', AR: 'ARMOR' },
  AMMO: { NO: 'none', PR: 'PULSERIFLE', MG: 'MACHINEGUN', RL: 'ROCKETLAUNCHER', SR: 'SNIPERRIFLE' },
  WEAPON: { NO: 'none', PR: 'PULSERIFLE', MG: 'MACHINEGUN', RL: 'ROCKETLAUNCHER', SR: 'SNIPERRIFLE' },
};

const TYPE_NUM: Record<string, string> = { '01': 'PN', '02': 'PS', '03': 'JS', '04': 'LC', '05': 'TP', '06': 'AP', '07': 'NT', '08': 'BP', '09': 'IS' };
const SUB_NUM: Record<string, string> = { '01': 'HL', '02': 'AM', '03': 'WP' };
const SUBSUB_NUM: Record<string, Record<string, string>> = { HL: { '01': 'HL', '02': 'AR' }, AM: { '01': 'NO', '02': 'PR', '03': 'MG', '04': 'RL', '05': 'SR' } };
SUBSUB_NUM.WP = SUBSUB_NUM.AM;
/** the letter codes of a type ("IS_01_02" -> IS, HL, AR); Lingo compares case-insensitively */
function typeCodes(typeComp: string) {
  const t = typeComp.toUpperCase(), c1 = t.slice(0, 2), type = TYPE_NUM[c1] ?? c1;
  let sub = '', subSub = '';
  if (type === 'IS') {
    const s4 = t.slice(3, 5); sub = SUB_NUM[s4] ?? (['HL', 'AM', 'WP'].includes(s4) ? s4 : '');
    if (sub) { const s7 = t.slice(6, 8), m = SUBSUB_NUM[sub]; subSub = m[s7] ?? (Object.values(m).includes(s7) ? s7 : ''); }
  }
  return { type, sub, subSub };
}
/** ParseNavNodeType: [[nType, nSubType, nSubSubType], [nTypeIdx, ..]] (unknown -> #PATHNODE with an error message) */
export function parseNavNodeType(typeComp: string) {
  const { type, sub, subSub } = typeCodes(typeComp);
  let t = TYPES[type];
  if (!t) { console.log('ERROR: C_NavNet.ParseNavNodeType(), unknown nav node type'); t = 'PATHNODE'; }
  const subType = t === 'INVENTORYSPOT' && sub ? SUB[sub] : 'none';
  const subSubType = subType !== 'none' && subSub ? SUBSUB[subType][subSub] : 'none';
  return { type: t, subType, subSubType, typeIdx: Object.values(TYPES).indexOf(t) + 1 };
}
/** ConvertNavNodeType: the letter form for SaveNavNodes ("IS_01_02" -> "IS_HL_AR") */
export function convertNavNodeType(typeComp: string) {
  const { type, sub, subSub } = typeCodes(typeComp);
  return typeComp.slice(0, 2) + (typeComp.slice(0, 2).toUpperCase() === 'IS' && sub ? '_' + sub + (subSub ? '_' + subSub : '') : '');
}
/** Lingo string(float) with the floatPrecision */
const lf = (v: number, prec: number) => v.toFixed(prec);
const lvec = (v: Vector3, prec: number) => `vector( ${lf(v.x, prec)}, ${lf(v.y, prec)}, ${lf(v.z, prec)} )`;
/** Lingo string(list) of integers / floats */
export const llist = (l: number[], prec?: number) => '[' + l.map(x => prec === undefined ? String(x) : lf(x, prec)).join(', ') + ']';

export interface BinSpaceDef { nw: Vector3; se: Vector3; res: [number, number, number] }
/** MAP.* [NAV] BinSpacePosNW / BinSpacePosSE / BinSpaceRes* */
export function binSpaceDef(nav: Record<string, string>): BinSpaceDef {
  const vec = (t: string) => new Vector3(...t.match(/vector\(([^)]*)\)/)![1].split(',').map(Number) as [number, number, number]);
  return { nw: vec(nav.BinSpacePosNW), se: vec(nav.BinSpacePosSE), res: [Number(nav.BinSpaceResX), Number(nav.BinSpaceResY), Number(nav.BinSpaceResZ)] };
}

export class NavNet {
  /** plNavNode, 1-based ([0] is unused) */
  nodes: NavNode[] = [null as unknown as NavNode];
  plPlayerStartNode: number[] = [];
  /** plJumpPad2NavNode: pad index (1-based) -> nav node */
  jumpPad2NavNode: number[] = [];
  private bin: BinSpaceDef; private binSize: [number, number, number]; private binSpace: number[][][] = [];

  /** ReadNavigationNetwork + UpdateBinSpace. text = the NAV.* member */
  /** pvDefaultNavNodePos */
  static readonly DEFAULT_POS = new Vector3(0, 600, 0);
  /** the text of the NAV member, as SaveNavNodes writes it (member(pNavNodeDefName).text) */
  text: string;
  constructor(text: string, bin: BinSpaceDef) {
    this.text = text;
    const lines = text.split(/\r?\n/), n = Number(lines[0]) || 0;
    const list = (t: string) => { const m = t.trim().match(/^\[(.*)\]$/); return m && m[1].trim() ? m[1].split(',').map(Number) : []; };
    if (!text.trim() || n === 0) { // an empty network: two player starts that connect to each other
      this.addNode('PS', NavNet.DEFAULT_POS.clone(), [2]);
      this.addNode('PS', NavNet.DEFAULT_POS.clone().add(new Vector3(0, 0, -240)), [1]);
    }
    for (let i = 1; i <= n; i++) {
      const it = lines[i].split('\\').map(x => x.trim());
      const p = it[2].match(/vector\(([^)]*)\)/)![1].split(',').map(Number);
      this.addNode(it[1].replace('#', ''), new Vector3(p[0], p[1], p[2]), list(it[4]), list(it[5]), list(it[3]));
    }
    for (let i = 1; i < this.nodes.length; i++) if (this.nodes[i].type === 'PLAYERSTART') this.plPlayerStartNode.push(i);
    if (!this.plPlayerStartNode.length) this.plPlayerStartNode.push(1);
    this.bin = bin; this.binSize = [1, 1, 1];
    this.updateBinSpace();
  }
  /** UpdateBinSpace / CalcBinSpace: the nodes into the bins of BinSpacePosNW .. BinSpacePosSE */
  updateBinSpace() {
    const bin = this.bin;
    const tot = [Math.abs(bin.se.x - bin.nw.x), Math.abs(bin.se.y - bin.nw.y), Math.abs(bin.se.z - bin.nw.z)];
    this.binSize = [lingoInt(tot[0] / bin.res[0]), lingoInt(tot[1] / bin.res[1]), lingoInt(tot[2] / bin.res[2])];
    this.binSpace = [];
    for (let z = 1; z <= bin.res[2] + 1; z++) { this.binSpace[z] = []; for (let x = 1; x <= bin.res[0] + 1; x++) this.binSpace[z][x] = []; }
    for (let i = 1; i < this.nodes.length; i++) {
      const p = this.nodes[i].position;
      const x = Math.min(bin.res[0] + 1, Math.max(1, lingoInt((p.x - bin.nw.x) / this.binSize[0] - 0.5) + 1));
      const z = Math.min(bin.res[2] + 1, Math.max(1, lingoInt((p.z - bin.nw.z) / this.binSize[2] - 0.5) + 1));
      this.binSpace[z][x].push(i);
    }
  }
  /** the bin space for the editor's cuts: pBinPosNW / SE, pBinDimX / Z, pBinX / Z, pBinTotalX / Z */
  get binInfo() {
    const b = this.bin;
    return { nw: b.nw, se: b.se, dimX: b.res[0], dimZ: b.res[2], x: this.binSize[0], z: this.binSize[2],
      totalX: Math.abs(b.se.x - b.nw.x), totalZ: Math.abs(b.se.z - b.nw.z) };
  }

  /** AddNode(aTypeComp, aPlacementPos, aConnect, aDistance, aTarget); returns the new index */
  addNode(typeComp: string, pos: Vector3, connect?: number[], distance?: number[], target?: number[]) {
    const t = parseNavNodeType(typeComp);
    this.nodes.push({ typeComp, type: t.type, subType: t.subType, subSubType: t.subSubType, position: pos.clone(),
      connect: connect ?? [], distance: distance ?? [], target: target ?? [], inUse: false });
    return this.nodes.length - 1;
  }
  /** FindNode: the first node at the model's position (0: none) */
  findNode(pos: Vector3) {
    for (let i = 1; i < this.nodes.length; i++) if (this.nodes[i].position.equals(pos)) return i;
    return 0;
  }
  /** DeleteNode (the list part): the node goes, the connections and targets of the others are renumbered */
  deleteNode(idx: number) {
    const backup = this.nodes.map(n => n && { c: [...n.connect], d: [...n.distance], t: [...n.target] });
    this.nodes.splice(idx, 1);
    for (let i = 1; i < this.nodes.length; i++) { // RebuildAllNodeModels clears the lists
      const nd = this.nodes[i], b = backup[i < idx ? i : i + 1];
      nd.connect = []; nd.distance = []; nd.target = [];
      b.c.forEach((c, j) => { if (c < idx) { nd.connect.push(c); nd.distance.push(b.d[j]); } else if (c > idx) { nd.connect.push(c - 1); nd.distance.push(b.d[j]); } });
      for (const t of b.t) { if (t < idx) nd.target.push(t); else if (t > idx) nd.target.push(t - 1); }
    }
  }
  /** SetConnect / RemoveConnect / SetTarget / RemoveTarget (after SelectionCheck): true when the list changed */
  setConnect(prev: number, cur: number) {
    const nd = this.nodes[prev]; if (nd.connect.includes(cur)) return false;
    nd.connect.push(cur); nd.distance.push(nd.position.distanceTo(this.nodes[cur].position)); return true;
  }
  removeConnect(prev: number, cur: number) {
    const nd = this.nodes[prev], i = nd.connect.indexOf(cur); if (i < 0) return false;
    nd.connect.splice(i, 1); nd.distance.splice(i, 1); return true;
  }
  setTarget(prev: number, cur: number) { const nd = this.nodes[prev]; if (nd.target.includes(cur)) return false; nd.target.push(cur); return true; }
  removeTarget(prev: number, cur: number) { const nd = this.nodes[prev], i = nd.target.indexOf(cur); if (i < 0) return false; nd.target.splice(i, 1); return true; }
  /** SaveNavNodes: the network as the NAV member text (floats with the given floatPrecision) */
  saveNavNodes(prec = 4) {
    let t = this.nodes.length - 1 + '\r';
    for (let i = 1; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      t += `${String(i).padStart(3, '0')} \\ #${convertNavNodeType(n.typeComp).toUpperCase()} \\ ${lvec(n.position, prec)} \\ ${llist(n.target)} \\ ${llist(n.connect)} \\ ${llist(n.distance, prec)}\r`;
    }
    t += '\rFORMAT:\ridx \\ type \\ pos \\ target \\ connect \\ distance\r';
    this.text = t.replace(/\r/g, '\n');
    return this.text;
  }

  // CalcNavNodes / CalcNavNodesLoop (one node per frame) / CalcNavNodesEnd: every node connects to the nodes it can
  // reach (ReachTest: line of sight within pMaxReach, then a walk); targets are kept, jump spots and nav targets get none
  private calc: { start: number; warnings: string; maxReach: number; count: number; hash: number; copy: { type: NavType; position: Vector3; target: number[] }[] } | null = null;
  private walk: { main: Collision; vert: Collision; vertOffset: Vector3; radius: number; height: number; world: TriWorld } | null = null;
  /** CalcNavNodes; print: cEditor.print(text, echo, #CAT) */
  calcNavNodes(world: TriWorld, maxReach: number, deleteNode: (idx: number) => void) {
    if (this.nodes[1].position.equals(NavNet.DEFAULT_POS)) { deleteNode(1); deleteNode(1); }
    this.calc = { start: performance.now(), warnings: '', maxReach, count: 0, hash: 0,
      copy: this.nodes.slice(1).map(n => ({ type: n.type, position: n.position, target: n.target })) };
    for (let i = 1; i < this.nodes.length; i++) this.nodes[i].target = []; // pbPreserveTargets
    const r = CFG.collisionRadius, n = 2, main = new Collision(world, r, r + 12), vert = new Collision(world, r - n, r + 12);
    main.optSlide = false; vert.optSCP = false;
    this.walk = { main, vert, vertOffset: new Vector3(0, CFG.collisionHeight - (r - n), 0), radius: r, height: CFG.collisionHeight, world };
  }
  /** CalcNavNodesLoop: -1 when all nodes are done */
  calcNavNodesLoop(print: (t: string, echo: boolean, cat?: boolean) => void): number {
    const c = this.calc!;
    if (++c.count > this.nodes.length - 1) return -1;
    const i = c.count, noAuto: NavType[] = ['JUMPSPOT', 'NAVTARGET'];
    c.hash = 0;
    const lConnect: number[] = [], lDistance: number[] = [], src = this.nodes[i].position;
    for (let j = 1; j < this.nodes.length; j++) {
      if (j === i || noAuto.includes(this.nodes[j].type)) continue;
      const dst = this.nodes[j].position;
      if (this.reachTest(src, dst, print)) { lConnect.push(j); lDistance.push(src.distanceTo(dst)); }
      print(this.hashString(), false, true);
    }
    const nd = this.nodes[i];
    nd.connect = noAuto.includes(nd.type) ? [] : lConnect; nd.distance = noAuto.includes(nd.type) ? [] : lDistance;
    for (const cp of c.copy) if (nd.position.equals(cp.position) && nd.type === cp.type) nd.target = [...cp.target];
    print(`C_NavNet.CalcNavNodes: plNavNode[${i}] (${this.nodes.length - 1})`, true);
    print('  plConnect  = ' + llist(lConnect), true);
    print('  plDistance = ' + llist(lDistance, 4), true);
    return c.count;
  }
  /** CalcNavNodesEnd (without the culling and the bots' InitNav, which the editor does) */
  calcNavNodesEnd(print: (t: string, echo: boolean) => void) {
    const c = this.calc!, secs = (performance.now() - c.start) / 1000, n = this.nodes.length - 1;
    this.updateBinSpace();
    print('--------------------------', true);
    print('C_NavNet.CalcNavNodes:', true);
    print('  total nodes = ' + n, true);
    print('  total time  = ' + secs.toFixed(4) + ' secs', true);
    print('  time/node   = ' + (secs / n).toFixed(4) + ' secs', true);
    for (const l of c.warnings.split('\n').filter(Boolean)) print(l, true);
    this.calc = null;
  }
  /** ReachTest: LineOfSightTest (radius, pMaxReach), then WalkTest */
  private reachTest(a: Vector3, b: Vector3, print: (t: string, echo: boolean, cat?: boolean) => void) {
    return this.lineOfSightTest(a, b, this.calc!.maxReach) && this.walkTest(a, b, print);
  }
  /** LineOfSightTest: the original computes four rays offset by the radius but casts the centre ray four times */
  private lineOfSightTest(a: Vector3, b: Vector3, range: number) {
    const dir = b.clone().sub(a), len = dir.length();
    if (len > range) return false;
    const h = this.walk!.world.ray(a, dir);
    return !(h && h.distance < len);
  }
  /** WalkTest: steps of 8 units toward the end with the player's collision and gravity; stopped, fallen or ending at
   *  another height than the end node fails */
  private walkTest(a: Vector3, b: Vector3, print: (t: string, echo: boolean, cat?: boolean) => void) {
    const w = this.walk!, spd = 8, grav = new Vector3(-0.0001, -w.height * 2, -0.0001);
    const dir = b.clone().sub(a), dirN = dir.clone().normalize();
    let pos = a.clone(), prev = a.clone(), result: 'REACHED' | 'STOPPED' | 'FALLEN' | 'TOOHIGH' = 'REACHED';
    const steps = lingoInt((dir.length() - w.radius) / spd);
    for (let i = 1; i <= steps; i++) {
      prev.copy(pos);
      pos = w.main.test(0, pos, dirN.clone().multiplyScalar(spd));
      pos = w.vert.test(0, pos.clone().sub(w.vertOffset), grav).add(w.vertOffset);
      const d = pos.distanceTo(prev);
      if (d < 0.01) { result = 'STOPPED'; break; }
      if (d > w.radius) { result = 'FALLEN'; break; }
    }
    if (result === 'REACHED' && Math.abs(pos.y - b.y) > w.radius) result = 'TOOHIGH';
    print(this.hashString(), false, true);
    return result === 'REACHED';
  }
  /** GetHashString: 1..60 dots */
  private hashString() { if (++this.calc!.hash > 60) this.calc!.hash = 1; return '.'.repeat(this.calc!.hash); }

  /** InitSpecialNodes: a jump spot above a jump pad plane gets pSubType #jumppad. padModels: cWorld.plJumpPad[j][1] names */
  initSpecialNodes(world: TriWorld, padModels: string[]) {
    for (let i = 1; i < this.nodes.length; i++) {
      const nd = this.nodes[i]; if (nd.type !== 'JUMPSPOT') continue;
      const h = world.ray(nd.position, new Vector3(0, -1, 0)); if (!h) continue;
      const j = padModels.indexOf(h.model);
      if (j >= 0) { nd.subType = 'jumppad'; this.jumpPad2NavNode[j + 1] = i; }
    }
  }

  /** SetBinSpaceXYZ: [x, y, z], each clamped to 1..res */
  binSpaceXYZ(p: Vector3): [number, number, number] {
    const { nw, se, res } = this.bin, s = this.binSize;
    const c = (v: number, d: number) => Math.min(d, Math.max(1, lingoInt(v - 0.5) + 1));
    return [c((p.x - nw.x) / s[0], res[0]), c((p.y - se.y) / s[1], res[1]), c((p.z - nw.z) / s[2], res[2])];
  }

  /** GetNearByNavNodes(aX, aZ): the bin and its eight neighbours (south / east wrap to 0 past res, as in Lingo) */
  nearBy(x: number, z: number): number[] {
    const res = this.bin.res, north = z - 1, south = z + 1 > res[2] ? 0 : z + 1, west = x - 1, east = x + 1 > res[0] ? 0 : x + 1;
    const nn: number[] = [], add = (zz: number, xx: number) => nn.push(...this.binSpace[zz][xx]);
    add(z, x);
    if (north) { add(north, x); if (west) add(north, west); if (east) add(north, east); }
    if (south) { add(south, x); if (west) add(south, west); if (east) add(south, east); }
    if (west) add(z, west);
    if (east) add(z, east);
    return nn;
  }

  /** GetPlayerStart: a random start; if in use (pInUse or an entity within 2 collision radii), the next free one */
  getPlayerStart(entities: { position: Vector3; collisionRadius: number }[]): number {
    const inUse = (i: number) => {
      const nd = this.nodes[this.plPlayerStartNode[i - 1]];
      if (nd.inUse) return true;
      return entities.some(e => e.position.distanceTo(nd.position) < e.collisionRadius * 2);
    };
    const count = this.plPlayerStartNode.length, r = 1 + Math.floor(Math.random() * count);
    let ret = r;
    if (inUse(r)) {
      for (let i = r; ;) {
        if (++i > count) i = 1;
        if (i === r) { console.log('C_NavNet.GetPlayerStart(): all plPlayerStartNode in use!'); ret = 1; break; }
        if (!inUse(i)) { ret = i; break; }
      }
    }
    const start = this.plPlayerStartNode[ret - 1];
    this.nodes[start].inUse = true;
    return start;
  }
  /** ReleasePlayerStart (all, or one node) */
  releasePlayerStart(node?: number) {
    if (node === undefined) for (const i of this.plPlayerStartNode) this.nodes[i].inUse = false;
    else this.nodes[node].inUse = false;
  }

  /** M_AStar.FindPath(aStartIdx, aEndIdx, aOption): [] when there is no path within 100 iterations */
  findPath(startIdx: number, endIdx: number, option?: 'LOOPBACK', debugOption?: number | 'Dump' | 'DUMPFORMAT', callerIdx?: number): number[] {
    const timeStamp = performance.now(); let maxOpenSize = 0;
    const nn = this.nodes, endPos = nn[endIdx].position;
    type Rec = { f: number; g: number; h: number; p: number };
    // property lists keyed by node index, in insertion order
    const open: [number, Rec][] = [], closed = new Map<number, Rec>();
    const openGet = (k: number) => open.find(e => e[0] === k)?.[1];
    let h = lingoInt(nn[startIdx].position.distanceTo(endPos));
    open.push([startIdx, { f: h, g: 0, h, p: 0 }]);
    let cnt = 0, reached = false, fail = false;
    for (;;) {
      let minF = 1000000, cur = -1;
      for (let i = 0; i < open.length; i++) if (open[i][1].f < minF) { minF = open[i][1].f; cur = i; }
      const [nodeIdx, curRec] = open[cur], node = nn[nodeIdx];
      if (nodeIdx === endIdx) { reached = true; }
      else {
        const child = [...node.connect], childDist = [...node.distance];
        for (const t of node.target) {
          let d = node.position.distanceTo(nn[t].position);
          if (node.type === 'JUMPSPOT') d *= 0.8;
          else if (node.type === 'LIFTCENTER') d *= 3.0;
          else continue;
          child.push(t); childDist.push(d);
        }
        for (let j = 0; j < child.length; j++) {
          const c = child[j]; if (closed.has(c)) continue;
          const g = lingoInt(curRec.g + childDist[j]), o = openGet(c);
          if (!o) { h = lingoInt(nn[c].position.distanceTo(endPos)); open.push([c, { f: g + h, g, h, p: nodeIdx }]); continue; }
          if (g < o.g) { o.p = nodeIdx; o.g = g; o.f = g + o.h; }
        }
      }
      if (!closed.has(nodeIdx)) closed.set(nodeIdx, curRec);
      open.splice(cur, 1);
      if (open.length > maxOpenSize) maxOpenSize = open.length;
      if (++cnt > 100) fail = true;
      if (!reached && open.length === 0) fail = true;
      if (fail || reached) break;
    }
    switch (debugOption) {
      case 1: console.log(`clBot[${callerIdx}].pAI: FindPath() time = ${(performance.now() - timeStamp) / 1000} sec, iterations = ${cnt}, maxOpenSize=${maxOpenSize}`); break;
      case 'Dump': case 'DUMPFORMAT': {
        const rec = (k: number, v: { f: number; g: number; h: number; p: number }) => `${k}:[#f: ${v.f}, #g: ${v.g}, #h: ${v.h}, #p: ${v.p}]`;
        console.log('Open -------------------------'); for (const [k, v] of open) console.log(rec(k, v));
        console.log('Closed -------------------------'); for (const [k, v] of closed) console.log(rec(k, v));
      }
    }
    const path: number[] = [];
    if (!fail) {
      for (let k = endIdx; k !== 0; k = closed.get(k)!.p) path.unshift(k);
    }
    if (option === 'LOOPBACK') for (let i = path.length - 2; i >= 1; i--) path.push(path[i]);
    return path;
  }
}
