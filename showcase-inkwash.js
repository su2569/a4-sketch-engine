// showcase-inkwash.js — 水墨竹子
//
// 本版修正上一版看到的三个硬伤：
//   ① 竹叶直接长在主竿上、横向放射 → 像尖刺。真实结构是：竿 → 节 → 细枝 → 枝头叶组
//   ② 竹竿等宽 → 像杆子。真实竹子下粗上细，且略弯。
//   ③ 坡石是淡灰椭圆 → 像盘子。改成不规则形 + 浓墨勾轮廓 + 内部皴。
//
// 引擎能力利用：
//   stroke.pressures —— 沿一条笔迹的宽度倍数数组，用来做毛笔提按。
//     竹节 = 一节一笔，pressures「重-提-顿」；竹叶 = 中段最宽、叶尖收成 0.05。
import { SketchEngine } from './sketch-engine.js';

const W = 800, H = 1200;
const e = new SketchEngine({ width: W, height: H, background: '#faf5ea' });
e.setPaperTexture({ alpha: 0.035, seed: 149 });

const P = (x, y) => ({ x, y });
const INK = [22, 26, 34];
const PAPER = [250, 245, 234];
const ink = (a) => `rgba(${INK[0]},${INK[1]},${INK[2]},${a.toFixed(3)})`;
const pap = (a) => `rgba(${PAPER[0]},${PAPER[1]},${PAPER[2]},${a.toFixed(3)})`;

let seed = 20261221;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const rr = (a, b) => a + rnd() * (b - a);

/* ============================================================
   竹叶：细长、挺直、叶尖略垂 —— 竹子叶不是爪子
   ============================================================ */
function bambooLeaf(id, x, y, len, ang, wBase, a, blur = 0.3) {
  const n = 12;
  const pts = [];
  const droop = rr(0.04, 0.14);          // 只叶尖轻微下垂
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const ca = ang + droop * t * t;
    pts.push(P(x + Math.cos(ca) * len * t, y + Math.sin(ca) * len * t));
  }
  // 细长柳叶：叶根细 → 前 25% 最宽 → 长段渐收 → 叶尖成针
  const pc = [rr(0.30, 0.42), rr(0.86, 0.98), rr(1.0, 1.08), rr(0.98, 1.06),
              rr(0.88, 0.96), rr(0.74, 0.84), rr(0.56, 0.68), rr(0.38, 0.5),
              rr(0.22, 0.32), rr(0.1, 0.18), rr(0.04, 0.09)];
  e.addStroke({
    id, shape: 'free', points: pts, fit: { smooth: 1, simplify: 0 },
    color: ink(a), width: [wBase, wBase * 0.9],
    alpha: [rr(0.9, 1), rr(0.8, 0.95)],
    mode: 'ribbon', blur, segments: 32, pressures: pc,
  });
}

/**
 * 枝头叶组：真竹叶是「两三片为主、长短相近、互相交叉」，
 * 不是五六片同点放射 —— 放射是爪子的成因。
 */
function leafCluster(id, x, y, n, centerAng, spread, lenMin, lenMax, wBase, a) {
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0 : i / (n - 1) - 0.5;      // -0.5 ~ 0.5
    const ang = centerAng + f * spread * rr(0.9, 1.1);
    const len = rr(lenMin, lenMax);
    // 起点沿垂直方向错开，避免所有叶共用一个点
    const ox = Math.cos(centerAng + Math.PI / 2) * f * wBase * 1.8;
    const oy = Math.sin(centerAng + Math.PI / 2) * f * wBase * 1.8;
    bambooLeaf(`${id}-l${i}`, x + ox + rr(-1, 1), y + oy + rr(-1, 1), len, ang,
      wBase * rr(0.85, 1.1), a * rr(0.72, 1.0), rr(0.25, 0.45));
  }
}

/* ============================================================
   竹竿 + 竹枝
   ============================================================ */
/**
 * @param nodesOut 收集节点坐标，供长枝用
 * @param branch   是否长枝
 */
function bambooStalk(id, x0, y0, topY, wBase, a, opt = {}) {
  const lean = opt.lean ?? 0;
  const bend = opt.bend ?? 0;
  const total = y0 - topY;
  const segCount = opt.segs ?? Math.max(4, Math.round(total / rr(80, 110)));
  const nodes = [];

  // 整根竿一笔画完：粗细连续递减，节处靠提按收细。
  // 分节各画一笔会让每节起点重新设定宽度 → 竿身出现一道道宽度台阶。
  const n = Math.max(48, segCount * 12);
  const pts = [];
  const shaftH = total - (opt.tipLen ?? wBase * 0.9);
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const y = y0 - shaftH * t;
    const xx = x0 + lean * (y0 - y) * 0.01
      + Math.sin((y0 - y) * 0.006 + bend) * (opt.wave ?? 10)
      + Math.sin((y0 - y) * 0.021 + bend * 1.7) * (opt.wave2 ?? 2.2);
    pts.push(P(xx, y));
  }
  // 提按曲线：每节中间饱满，节线处收细（0.62），形成竹节
  const pc = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const inSeg = (t * segCount) % 1;           // 0..1 在节内
    const notch = 1 - 0.10 * Math.exp(-((inSeg) ** 2) / 0.0016)
                    - 0.10 * Math.exp(-((inSeg - 1) ** 2) / 0.0016);
    pc.push(notch);
  }
  // 竹梢：同一笔继续往上收，末端几乎收到 0 → 圆钝梢头（不要另起一笔，会接出缺口）
  const tipLen = opt.tipLen ?? wBase * 0.9;
  const tipSteps = 10;
  for (let i = 1; i <= tipSteps; i++) {
    const t = i / tipSteps;
    pts.push(P(x0 + lean * shaftH * 0.01
      + Math.sin(shaftH * 0.006 + bend) * (opt.wave ?? 10)
      + Math.sin(shaftH * 0.021 + bend * 1.7) * (opt.wave2 ?? 2.2) + t * t * 2.4,
      y0 - shaftH - t * tipLen));
    pc.push(1 - 0.94 * Math.pow(t, 1.5));        // 平滑收到 0.06
  }
  // 竿身宽度：底 wBase → 梢头前 wBase*0.55（收得太猛会成柳叶）
  const wTop = wBase * 0.55;
  e.addStroke({
    id: `${id}-stalk`, shape: 'free', points: pts, fit: { smooth: 1, simplify: 0 },
    color: ink(a), width: [wBase, wTop], alpha: [1, 1],
    mode: 'ribbon', blur: 0.25, segments: Math.max(64, segCount * 16), pressures: pc,
  });

  // 节环：极淡的一道细弧（只是提示，不是黑条）
  for (let s = 1; s < segCount; s++) {
    const t0 = s / segCount;
    const yr = y0 - total * t0;
    const xr = x0 + lean * (y0 - yr) * 0.01
      + Math.sin((y0 - yr) * 0.006 + bend) * (opt.wave ?? 10)
      + Math.sin((y0 - yr) * 0.021 + bend * 1.7) * (opt.wave2 ?? 2.2);
    const w = wBase * (1 - 0.45 * t0);
    const hw = w * 0.46;
    e.addStroke({
      id: `${id}-ring${s}`, shape: 'line',
      points: [P(xr - hw, yr + 0.6), P(xr + hw, yr - 0.6)],
      color: ink(a * 0.55), width: [hw * 0.3, hw * 0.2],
      alpha: [0.42, 0.24], mode: 'ribbon', blur: 0.6,
      pressures: [0.3, 1.0, 0.3],
    });
    nodes.push({ x: xr, y: yr, t: t0, w });
  }

  // 飞白：竿身上的几道干笔白丝（纸色细线压在墨上，破掉「塑料片」感）
  const fbCount = Math.max(2, Math.round(segCount * 0.45));
  for (let f = 0; f < fbCount; f++) {
    const ta = rr(0.06, 0.55), tb = ta + rr(0.12, 0.34);
    const off = rr(-0.32, 0.32) * wBase;          // 偏离中轴
    const fpts = [];
    const fn = 14;
    for (let i = 0; i <= fn; i++) {
      const t = ta + (tb - ta) * (i / fn);
      const y = y0 - total * t;
      const cx0 = x0 + lean * (y0 - y) * 0.01
        + Math.sin((y0 - y) * 0.006 + bend) * (opt.wave ?? 10)
        + Math.sin((y0 - y) * 0.021 + bend * 1.7) * (opt.wave2 ?? 2.2);
      fpts.push(P(cx0 + off + rr(-0.5, 0.5), y));
    }
    e.addStroke({
      id: `${id}-fb${f}`, shape: 'free', points: fpts, fit: { smooth: 1, simplify: 0 },
      color: pap(0.92), width: [rr(0.8, 1.8), rr(0.5, 1.2)],
      alpha: [rr(0.18, 0.4), 0], mode: 'ribbon', blur: 0.55, segments: 24,
      pressures: [0.2, 0.8, 1.0, 0.6, 0.1],
    });
  }

  // 竹梢已并入竿身那一笔（末端 pressures 收细 → 圆钝梢头）

  // 竹枝：从部分节点长出细枝，枝头挂叶组
  if (opt.branch !== false) {
    const branchCount = opt.branches ?? Math.max(2, Math.round(segCount * 0.55));
    for (let b = 0; b < branchCount; b++) {
      const nd = nodes[Math.floor(rr(0.12, 0.92) * nodes.length)];
      if (!nd) continue;
      const dir = rnd() < 0.5 ? -1 : 1;
      // 竹枝要短：太长会像鱼竿。真实竹子的小枝只有 20~60px
      const blen = rr(26, 62) * (1 - nd.t * 0.25);
      // 枝：向外略上伸，末端微垂
      const bang = dir > 0 ? rr(-0.5, -0.1) : rr(Math.PI + 0.1, Math.PI + 0.5);
      const bpts = [];
      const bn = 5;
      for (let i = 0; i <= bn; i++) {
        const t = i / bn;
        const ca = bang + dir * 0.28 * t * t;
        bpts.push(P(nd.x + Math.cos(ca) * blen * t, nd.y + Math.sin(ca) * blen * t + t * t * 5));
      }
      e.addStroke({
        id: `${id}-br${b}`, shape: 'free', points: bpts, fit: { smooth: 1, simplify: 0 },
        color: ink(a * 0.82), width: [nd.w * 0.34, nd.w * 0.16],
        alpha: [rr(0.9, 1), rr(0.6, 0.85)], mode: 'ribbon', blur: 0.3,
        segments: 20, pressures: [0.85, 1.0, 0.9, 0.6],
      });
      // 枝头叶组：真竹叶是「同向两三片、互相交叉、长短不一」，不是扇形放射
      const tip = bpts[bpts.length - 1];
      const centerAng = dir > 0 ? rr(1.05, 1.55) : rr(1.6, 2.1);
      const nn = 2 + Math.floor(rnd() * 2);
      leafCluster(`${id}-lc${b}`, tip.x, tip.y, nn, centerAng, rr(0.5, 0.8),
        opt.leafMin ?? 46, opt.leafMax ?? 92, opt.leafW ?? 12, a * rr(0.85, 1.05));
      // 少量叶片直接挂在节上（竹子的叶也长在小枝近端）
      if (rnd() < 0.55) {
        leafCluster(`${id}-nl${b}`, nd.x + dir * rr(6, 20), nd.y - rr(2, 12), 2,
          dir > 0 ? rr(0.7, 1.3) : rr(1.7, 2.4), rr(0.4, 0.62),
          opt.leafMin ?? 40, (opt.leafMax ?? 92) * 0.8, (opt.leafW ?? 12) * 0.9, a * 0.85);
      }
    }
  }
  return nodes;
}

/* ============================================================
   坡石：低矮的石块，贴着地面 —— 不是水洼
   ============================================================ */
function rock(id, cx, cy, rx, ry, a, z) {
  // 石块轮廓：上缘有 2~3 个棱角，下缘几乎水平（落地）
  const pts = [];
  const n = 7;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    // 从左到右沿上缘走，起伏成石棱
    const x = cx - rx + rx * 2 * t;
    const h = (Math.sin(t * Math.PI) ** 0.55) * ry *
      (0.75 + 0.25 * Math.sin(t * 9 + cx * 0.05));
    pts.push(P(x, cy - h));
  }
  // 轮廓只画上缘（开口），两端向下收到地面 —— 闭合底边会连成「水池边」
  const endL = P(cx - rx, cy + ry * 0.3);
  const endR = P(cx + rx, cy + ry * 0.3);
  const open = [endL, ...pts, endR];
  const pc = [];
  for (let i = 0; i < open.length; i++) pc.push(rr(0.24, 1.15));
  e.addStroke({ id: `${id}-line`, shape: 'free', points: open, fit: { smooth: 0.35, simplify: 0 },
    color: ink(a), width: [3.2, 2.6], alpha: [0.97, 0.9],
    mode: 'ribbon', blur: 0.2, segments: 48, pressures: pc });
  // 石面：几道短皴（斧劈），不填色
  for (let i = 0; i < 3; i++) {
    const px = cx + rr(-rx * 0.7, rx * 0.7);
    const py = cy - ry * rr(0.1, 0.6);
    const len = rr(9, 20);
    const ang = Math.PI / 2 + rr(-0.55, 0.2);
    e.addStroke({ id: `${id}-cun${i}`, shape: 'line',
      points: [P(px, py), P(px + Math.cos(ang) * len, py + Math.sin(ang) * len)],
      color: ink(a * rr(0.35, 0.7)), width: [rr(1.6, 2.6), rr(0.15, 0.4)],
      alpha: [0.9, 0.1], mode: 'ribbon', blur: 0.35,
      pressures: [rr(0.45, 0.8), rr(0.9, 1.2), rr(0.1, 0.28)] });
  }
}

/* ============================================================
   构图：左侧三竿（后淡前浓），右侧大留白
   ============================================================ */
/* 最后面的细竿（最淡，向右倾） */
bambooStalk('st-b', 320, 1092, 300, 12, 0.20, {
  lean: 14, bend: 2.2, wave: 12, wave2: 3, segs: 7, branches: 3,
  leafMin: 34, leafMax: 62, leafW: 8.5 });

/* 中间竿（淡，向左倾） */
bambooStalk('st-c', 150, 1104, 250, 15, 0.26, {
  lean: -12, bend: 3.6, wave: 11, wave2: 3.4, segs: 8, branches: 4,
  leafMin: 38, leafMax: 70, leafW: 9.5 });

/* 主竿（浓、粗，略右倾） */
bambooStalk('st-a', 208, 1120, 168, 30, 0.90, {
  lean: 9, bend: 0.9, wave: 12, wave2: 2.6, segs: 9, branches: 5,
  leafMin: 48, leafMax: 96, leafW: 14 });

/* 主竿上的几组垂叶（让画面有重心） */
leafCluster('fg-lc1', 236, 386, 3, 1.15, 0.5, 62, 108, 15, 0.84);
leafCluster('fg-lc2', 200, 508, 3, 0.95, 0.55, 58, 100, 14.5, 0.88);
leafCluster('fg-lc3', 240, 640, 3, 1.3, 0.46, 54, 92, 14, 0.80);
leafCluster('fg-lc4', 196, 770, 2, 1.05, 0.4, 50, 86, 13.5, 0.74);

/* ============================================================
   坡石与草
   ============================================================ */
rock('rock-1', 92, 1128, 74, 26, 0.55, 40);
rock('rock-2', 214, 1140, 58, 20, 0.46, 40);
rock('rock-3', 322, 1148, 44, 15, 0.36, 40);

/* 苔点（石上浓墨点） */
for (let i = 0; i < 16; i++) {
  const x = rr(50, 380), y = rr(1096, 1144);
  const r = rr(1.4, 3.6);
  e.addShape({ id: `moss-${i}`, layer: 'ink', z: 41, smooth: 'catmull', blur: rr(0.5, 1.4),
    points: Array.from({ length: 9 }, (_, j) => {
      const ang = (j / 9) * Math.PI * 2;
      const k = 1 + Math.sin(ang * 2.5 + i) * 0.32;
      return P(x + Math.cos(ang) * r * k, y + Math.sin(ang) * r * k * 0.72);
    }), fill: ink(rr(0.3, 0.72)) });
}

/* 草：成簇，向上，收尖 */
let gk = 0;
for (let c = 0; c < 18; c++) {
  const gx = rr(40, 420), gy = rr(1108, 1150);
  const n = 3 + Math.floor(rnd() * 3);
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + rr(-0.55, 0.55);
    const len = rr(9, 22);
    e.addStroke({ id: `grass-${gk++}`, shape: 'line',
      points: [P(gx + rr(-5, 5), gy), P(gx + rr(-5, 5) + Math.cos(a) * len, gy + Math.sin(a) * len)],
      color: ink(rr(0.28, 0.62)), width: [rr(1.3, 2.3), rr(0.2, 0.4)],
      alpha: [0.9, 0.12], mode: 'ribbon', blur: 0.35,
      pressures: [0.9, 1.25, 0.12] });
  }
}

/* ============================================================
   印章（右下，朱文方印）
   ============================================================ */
e.addShape({ id: 'seal', layer: 'top', z: 70, smooth: false,
  points: [P(672, 1036), P(726, 1036), P(726, 1090), P(672, 1090)], fill: 'rgba(170,44,40,0.85)' });
e.addShape({ id: 'seal-in', layer: 'top', z: 71, smooth: false,
  points: [P(682, 1046), P(716, 1046), P(716, 1080), P(682, 1080)], fill: pap(0.95) });
[[684, 1052, 12, 1], [700, 1050, 14, 0], [688, 1064, 10, 1], [704, 1066, 12, 0],
 [686, 1074, 8, 1], [702, 1072, 10, 1]].forEach(([x, y, w, h], i) => {
  e.addShape({ id: `seal-k${i}`, layer: 'top', z: 72, smooth: false,
    points: h ? [P(x, y), P(x + w, y), P(x + w, y + 3.0), P(x, y + 3.0)]
              : [P(x, y), P(x + 3.0, y), P(x + 3.0, y + w), P(x, y + w)],
    fill: 'rgba(170,44,40,0.9)' });
});

const out = 'out/水墨-竹.png';
await e.renderPNG(out, { antialias: 'ssaa', ssaaFactor: 2 });
console.log('已输出', out, '形状', e.doc.shapes.length, '笔迹', e.doc.strokes.length);
