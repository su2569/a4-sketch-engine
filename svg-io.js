// svg-io.js — 纯 JS SVG 解析器（零第三方依赖）
// 把 SVG 字符串解析成引擎可直接 addShape 的形状定义列表：
//   parseSVG(svgText, opts) → { shapes, warnings, viewBox, width, height, naturalWidth, naturalHeight }
// 支持：path/rect/circle/ellipse/line/polyline/polygon、<g> 继承、transform、线性/径向渐变、
//       <use>、<clipPath>、内联 style / <style> 简单选择器、viewBox 映射。
// 不支持（给出 warnings 并跳过）：<text>/<image>/<foreignObject>/<mask>/<pattern>/<filter>/脚本/动画/外部 href。
// 设计目标：与引擎 render() 语义对齐 —— 每个 SVG 图元变成一个 shape（d 为绝对坐标路径字符串），
// 渐变与裁剪坐标都换算到目标画布像素，不引入任何第三方依赖。

const SVG_DEFAULTS = {
  fill: '#000000',
  fillOpacity: 1,
  fillRule: 'nonzero',
  stroke: 'none',
  strokeWidth: 1,
  strokeOpacity: 1,
  strokeDasharray: null,
  opacity: 1,
  color: '#000000',
  display: 'inline',
  visibility: 'visible',
  clipPath: null,
};

const GEOM_TAGS = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const SKIP_TAGS = new Set([
  'defs', 'style', 'title', 'desc', 'metadata', 'lineargradient', 'radialgradient', 'clippath',
  'mask', 'pattern', 'filter', 'symbol', 'marker', 'script', 'animate', 'animatetransform',
  'animatemotion', 'set', 'stop', 'font', 'glyph', 'missing-glyph', 'view',
]);
const UNSUPPORTED_TAGS = new Set([
  'text', 'tspan', 'textpath', 'image', 'foreignobject', 'video', 'audio', 'iframe', 'canvas',
]);
const PRESENTATION_PROPS = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-dasharray', 'opacity', 'color', 'display', 'visibility', 'clip-path', 'font-size',
];

/* ==================== 小工具 ==================== */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const num = (v, def = 0) => {
  if (v == null) return def;
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : def;
};

/** SVG 长度转 px（支持 px/pt/pc/mm/cm/in/em，百分比返回 NaN 由调用方兜底） */
function parseLength(v) {
  if (v == null) return NaN;
  const s = String(v).trim();
  if (!s) return NaN;
  const m = /^([+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?)\s*([a-z%]*)$/i.exec(s);
  if (!m) return NaN;
  const n = parseFloat(m[1]);
  switch ((m[2] || '').toLowerCase()) {
    case '': case 'px': return n;
    case 'pt': return (n * 96) / 72;
    case 'pc': return n * 16;
    case 'mm': return (n * 96) / 25.4;
    case 'cm': return (n * 96) / 2.54;
    case 'in': return n * 96;
    case 'em': return n * 16;
    case '%': return NaN;
    default: return n;
  }
}

/* ==================== 2D 仿射矩阵 [a,b,c,d,e,f] ==================== */

const IDENTITY = [1, 0, 0, 1, 0, 0];
const isIdentity = (m) => m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;

/** m1 ∘ m2：先应用 m2 再应用 m1 */
function mul(m1, m2) {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

/** 解析 transform="translate(..) rotate(..) matrix(..) ..." */
function parseTransform(str) {
  let m = IDENTITY;
  if (!str) return m;
  const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let match;
  while ((match = re.exec(String(str)))) {
    const name = match[1].toLowerCase();
    const nums = match[2].trim().split(/[\s,]+/).filter(Boolean).map(Number);
    let t = IDENTITY;
    if (name === 'translate') {
      t = [1, 0, 0, 1, nums[0] || 0, nums[1] || 0];
    } else if (name === 'scale') {
      const sx = nums[0] != null && Number.isFinite(nums[0]) ? nums[0] : 1;
      const sy = nums[1] != null && Number.isFinite(nums[1]) ? nums[1] : sx;
      t = [sx, 0, 0, sy, 0, 0];
    } else if (name === 'rotate') {
      const a = ((nums[0] || 0) * Math.PI) / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const r = [cos, sin, -sin, cos, 0, 0];
      if (nums.length >= 3) {
        const cx = nums[1], cy = nums[2];
        t = mul(mul([1, 0, 0, 1, cx, cy], r), [1, 0, 0, 1, -cx, -cy]);
      } else t = r;
    } else if (name === 'matrix') {
      if (nums.length >= 6) t = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (name === 'skewx') {
      t = [1, 0, Math.tan(((nums[0] || 0) * Math.PI) / 180), 1, 0, 0];
    } else if (name === 'skewy') {
      t = [1, Math.tan(((nums[0] || 0) * Math.PI) / 180), 0, 1, 0, 0];
    }
    m = mul(m, t);
  }
  return m;
}

/* ==================== XML 解析（极简、容错） ==================== */

function decodeEntities(s) {
  if (s == null) return '';
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (all, ent) => {
    switch (ent) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      default: {
        if (ent[1] === 'x' || ent[1] === 'X') return String.fromCodePoint(parseInt(ent.slice(2), 16));
        return String.fromCodePoint(parseInt(ent.slice(1), 10));
      }
    }
  });
}

/** 解析属性串：属性名统一小写并去掉命名空间前缀（xlink:href → href） */
function parseAttrs(body) {
  const attrs = {};
  const re = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(body))) {
    let key = m[1].toLowerCase();
    const colon = key.indexOf(':');
    if (colon > 0 && key !== 'xmlns') key = key.slice(colon + 1);
    const val = m[2] != null ? m[2] : m[3] != null ? m[3] : m[4];
    attrs[key] = decodeEntities(val);
  }
  return attrs;
}

/** 极简 XML 解析：返回 { name, attrs, children, text } 树（跳过注释/PI/DOCTYPE，保留 style 文本） */
function parseXML(text) {
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt < 0) break;
    if (lt > i) stack[stack.length - 1].text += text.slice(i, lt);
    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt);
      const endIdx = end < 0 ? n : end;
      stack[stack.length - 1].text += text.slice(lt + 9, endIdx);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt);
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      // DOCTYPE 等：跳到配对的 '>'（跳过内部子集方括号）
      let depth = 0;
      let j = lt + 2;
      while (j < n) {
        const ch = text[j];
        if (ch === '[') depth++;
        else if (ch === ']') depth = Math.max(0, depth - 1);
        else if (ch === '>' && depth === 0) break;
        j++;
      }
      i = j + 1;
      continue;
    }
    // 普通标签：找到配对的 '>'（跳过引号内的 '>'）
    let j = lt + 1;
    let quote = null;
    while (j < n) {
      const ch = text[j];
      if (quote) { if (ch === quote) quote = null; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j++;
    }
    const tagContent = text.slice(lt + 1, j);
    i = j + 1;
    if (tagContent.startsWith('/')) {
      const closeName = tagContent.slice(1).trim().toLowerCase().replace(/^[^:]+:/, '');
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].name === closeName) { stack.length = k; break; }
      }
      continue;
    }
    const selfClose = /\/\s*$/.test(tagContent);
    const body = selfClose ? tagContent.replace(/\/\s*$/, '') : tagContent;
    const nm = /^\s*([^\s/>]+)([\s\S]*)$/.exec(body);
    if (!nm) continue;
    const rawName = nm[1].toLowerCase();
    const name = rawName.replace(/^[^:]+:/, '');
    const node = { name, attrs: parseAttrs(nm[2]), children: [], text: '' };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

function findSvgNode(node) {
  if (node.name === 'svg') return node;
  for (const c of node.children) {
    const found = findSvgNode(c);
    if (found) return found;
  }
  return null;
}

/* ==================== 样式：style 属性 / <style> 简单选择器 ==================== */

function parseStyleDecls(text) {
  const out = {};
  if (!text) return out;
  for (const part of String(text).split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    let v = part.slice(idx + 1).trim();
    v = v.replace(/\s*!important\s*$/i, '');
    if (k && v) out[k] = v;
  }
  return out;
}

function parseCss(text) {
  const rules = [];
  const cleaned = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const decls = parseStyleDecls(m[2]);
    if (!Object.keys(decls).length) continue;
    for (const rawSel of m[1].split(',')) {
      const selector = rawSel.trim();
      if (selector && !selector.startsWith('@')) rules.push({ selector, decls });
    }
  }
  return rules;
}

function matchesSelector(node, selector) {
  let sel = String(selector || '').trim();
  if (!sel) return false;
  if (sel === '*') return true;
  // 只取最后一个复合选择器（忽略后代/子代组合符的祖先部分）
  sel = sel.split(/[\s>+~]+/).filter(Boolean).pop() || '';
  if (!sel) return false;
  const attrs = node.attrs || {};
  const classes = attrs.class ? String(attrs.class).split(/\s+/).filter(Boolean) : [];
  let rest = sel;
  const idMatch = /#([\w-]+)/.exec(rest);
  if (idMatch) {
    if (attrs.id !== idMatch[1]) return false;
    rest = rest.replace(idMatch[0], '');
  }
  for (const m of rest.matchAll(/\.([\w-]+)/g)) {
    if (!classes.includes(m[1])) return false;
  }
  rest = rest.replace(/\.([\w-]+)/g, '').replace(/\[[^\]]*\]/g, '');
  if (rest && rest !== '*' && node.name !== rest.toLowerCase()) return false;
  return true;
}

function mergeDecls(node, defs) {
  const decls = {};
  const attrs = node.attrs || {};
  for (const p of PRESENTATION_PROPS) {
    if (attrs[p] != null && attrs[p] !== 'inherit') decls[p] = attrs[p];
  }
  for (const rule of defs.rules) {
    if (matchesSelector(node, rule.selector)) Object.assign(decls, rule.decls);
  }
  if (attrs.style) Object.assign(decls, parseStyleDecls(attrs.style));
  return decls;
}

function parseDasharray(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s || s === 'none') return null;
  const arr = s.split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0);
  return arr.length ? arr : null;
}

function nextState(parent, decls) {
  const s = { ...parent };
  if (decls.fill != null) s.fill = decls.fill;
  if (decls['fill-opacity'] != null) s.fillOpacity = clamp01(num(decls['fill-opacity'], 1));
  if (decls['fill-rule'] != null) s.fillRule = String(decls['fill-rule']).trim() === 'evenodd' ? 'evenodd' : 'nonzero';
  if (decls.stroke != null) s.stroke = decls.stroke;
  if (decls['stroke-width'] != null) s.strokeWidth = num(decls['stroke-width'], s.strokeWidth);
  if (decls['stroke-opacity'] != null) s.strokeOpacity = clamp01(num(decls['stroke-opacity'], 1));
  if (decls['stroke-dasharray'] != null) s.strokeDasharray = parseDasharray(decls['stroke-dasharray']);
  if (decls.opacity != null) s.opacity = parent.opacity * clamp01(num(decls.opacity, 1));
  if (decls.color != null) s.color = decls.color;
  if (decls.display != null) s.display = decls.display;
  if (decls.visibility != null) s.visibility = decls.visibility;
  if (decls['clip-path'] != null) s.clipPath = decls['clip-path'];
  return s;
}

/* ==================== 路径：解析 / 变换 / 序列化 ==================== */

/** 椭圆弧 → 三次贝塞尔段（标准 endpoint→center 参数化） */
function ellipsePoint(cx, cy, rx, ry, cosPhi, sinPhi, t) {
  const ct = Math.cos(t), st = Math.sin(t);
  const x = rx * ct, y = ry * st;
  return { x: cx + cosPhi * x - sinPhi * y, y: cy + sinPhi * x + cosPhi * y };
}

function ellipseDeriv(rx, ry, cosPhi, sinPhi, t) {
  const ct = Math.cos(t), st = Math.sin(t);
  const x = -rx * st, y = ry * ct;
  return { x: cosPhi * x - sinPhi * y, y: sinPhi * x + cosPhi * y };
}

function arcToCubics(x1, y1, rx, ry, phiDeg, largeArc, sweep, x2, y2) {
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0 || (x1 === x2 && y1 === y2)) {
    return [{ x1, y1, x2, y2, x: x2, y: y2 }];
  }
  const phi = (phiDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cosPhi * dx + sinPhi * dy;
  const y1p = -sinPhi * dx + cosPhi * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) { const s = Math.sqrt(lambda); rx *= s; ry *= s; }
  const num0 = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  const sign = largeArc === sweep ? -1 : 1;
  const coef = sign * Math.sqrt(Math.max(0, num0 / (den || 1)));
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
  const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
  const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
  const theta1 = Math.atan2(uy, ux);
  let dtheta = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!sweep && dtheta > 0) dtheta -= 2 * Math.PI;
  else if (sweep && dtheta < 0) dtheta += 2 * Math.PI;
  const segCount = Math.max(1, Math.ceil(Math.abs(dtheta) / (Math.PI / 2) - 1e-9));
  const delta = dtheta / segCount;
  const alpha = (4 / 3) * Math.tan(delta / 4);
  const segs = [];
  for (let k = 0; k < segCount; k++) {
    const t1 = theta1 + k * delta;
    const t2 = t1 + delta;
    const p1 = ellipsePoint(cx, cy, rx, ry, cosPhi, sinPhi, t1);
    const p2 = ellipsePoint(cx, cy, rx, ry, cosPhi, sinPhi, t2);
    const d1 = ellipseDeriv(rx, ry, cosPhi, sinPhi, t1);
    const d2 = ellipseDeriv(rx, ry, cosPhi, sinPhi, t2);
    segs.push({
      x1: p1.x + alpha * d1.x, y1: p1.y + alpha * d1.y,
      x2: p2.x - alpha * d2.x, y2: p2.y - alpha * d2.y,
      x: p2.x, y: p2.y,
    });
  }
  return segs;
}

/** 解析 d 字符串为绝对命令数组：{c:'M'|'L'|'C'|'Q'|'Z', ...} */
export function parsePathD(d) {
  const cmds = [];
  if (typeof d !== 'string') return cmds;
  const n = d.length;
  let i = 0;
  const isSep = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === ',';
  const skipSep = () => { while (i < n && isSep(d[i])) i++; };
  const numRe = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
  const readNum = () => {
    skipSep();
    numRe.lastIndex = i;
    const m = numRe.exec(d);
    if (!m) return null;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const readFlag = () => {
    skipSep();
    if (i < n && (d[i] === '0' || d[i] === '1')) { const v = d[i] === '1'; i++; return v; }
    const v = readNum();
    return v != null && v !== 0;
  };
  const readPair = () => { const x = readNum(); const y = readNum(); return x == null || y == null ? null : { x, y }; };
  let cur = { x: 0, y: 0 };
  let start = { x: 0, y: 0 };
  let prevCtrl = null;
  let prevCmd = '';
  let cmd = '';
  let guard = 0;
  while (guard++ < 5e6) {
    skipSep();
    if (i >= n) break;
    const ch = d[i];
    if (/[A-Za-z]/.test(ch)) { cmd = ch; i++; }
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      cmds.push({ c: 'Z' });
      cur = { x: start.x, y: start.y };
      prevCtrl = null; prevCmd = 'Z'; cmd = '';
      continue;
    }
    if (C === 'M') {
      const p = readPair(); if (!p) break;
      cur = rel ? { x: cur.x + p.x, y: cur.y + p.y } : p;
      start = { x: cur.x, y: cur.y };
      cmds.push({ c: 'M', x: cur.x, y: cur.y });
      prevCtrl = null; prevCmd = 'M';
      cmd = rel ? 'l' : 'L';
      continue;
    }
    if (C === 'L') {
      const p = readPair(); if (!p) break;
      cur = rel ? { x: cur.x + p.x, y: cur.y + p.y } : p;
      cmds.push({ c: 'L', x: cur.x, y: cur.y });
      prevCtrl = null; prevCmd = 'L';
      continue;
    }
    if (C === 'H') {
      const x = readNum(); if (x == null) break;
      cur = { x: rel ? cur.x + x : x, y: cur.y };
      cmds.push({ c: 'L', x: cur.x, y: cur.y });
      prevCtrl = null; prevCmd = 'H';
      continue;
    }
    if (C === 'V') {
      const y = readNum(); if (y == null) break;
      cur = { x: cur.x, y: rel ? cur.y + y : y };
      cmds.push({ c: 'L', x: cur.x, y: cur.y });
      prevCtrl = null; prevCmd = 'V';
      continue;
    }
    if (C === 'C') {
      const x1 = readNum(), y1 = readNum(), x2 = readNum(), y2 = readNum(), x = readNum(), y = readNum();
      if ([x1, y1, x2, y2, x, y].some((v) => v == null)) break;
      const c1 = rel ? { x: cur.x + x1, y: cur.y + y1 } : { x: x1, y: y1 };
      const c2 = rel ? { x: cur.x + x2, y: cur.y + y2 } : { x: x2, y: y2 };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cmds.push({ c: 'C', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: p.x, y: p.y });
      cur = p; prevCtrl = c2; prevCmd = 'C';
      continue;
    }
    if (C === 'S') {
      const x2 = readNum(), y2 = readNum(), x = readNum(), y = readNum();
      if ([x2, y2, x, y].some((v) => v == null)) break;
      const c1 = prevCtrl && (prevCmd === 'C' || prevCmd === 'S')
        ? { x: 2 * cur.x - prevCtrl.x, y: 2 * cur.y - prevCtrl.y }
        : { x: cur.x, y: cur.y };
      const c2 = rel ? { x: cur.x + x2, y: cur.y + y2 } : { x: x2, y: y2 };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cmds.push({ c: 'C', x1: c1.x, y1: c1.y, x2: c2.x, y2: c2.y, x: p.x, y: p.y });
      cur = p; prevCtrl = c2; prevCmd = 'S';
      continue;
    }
    if (C === 'Q') {
      const x1 = readNum(), y1 = readNum(), x = readNum(), y = readNum();
      if ([x1, y1, x, y].some((v) => v == null)) break;
      const c = rel ? { x: cur.x + x1, y: cur.y + y1 } : { x: x1, y: y1 };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cmds.push({ c: 'Q', x1: c.x, y1: c.y, x: p.x, y: p.y });
      cur = p; prevCtrl = c; prevCmd = 'Q';
      continue;
    }
    if (C === 'T') {
      const x = readNum(), y = readNum();
      if ([x, y].some((v) => v == null)) break;
      const c = prevCtrl && (prevCmd === 'Q' || prevCmd === 'T')
        ? { x: 2 * cur.x - prevCtrl.x, y: 2 * cur.y - prevCtrl.y }
        : { x: cur.x, y: cur.y };
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      cmds.push({ c: 'Q', x1: c.x, y1: c.y, x: p.x, y: p.y });
      cur = p; prevCtrl = c; prevCmd = 'T';
      continue;
    }
    if (C === 'A') {
      const rx = readNum(), ry = readNum(), rot = readNum();
      const large = readFlag(), sweep = readFlag();
      const x = readNum(), y = readNum();
      if ([rx, ry, rot, x, y].some((v) => v == null)) break;
      const p = rel ? { x: cur.x + x, y: cur.y + y } : { x, y };
      const segs = arcToCubics(cur.x, cur.y, rx, ry, rot, large, sweep, p.x, p.y);
      for (const s of segs) cmds.push({ c: 'C', x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, x: s.x, y: s.y });
      cur = p; prevCtrl = null; prevCmd = 'A';
      continue;
    }
    break;
  }
  return cmds;
}

function transformCmds(cmds, m) {
  if (isIdentity(m)) return cmds;
  const p = (x, y) => applyPoint(m, x, y);
  return cmds.map((c) => {
    if (c.c === 'M' || c.c === 'L') { const q = p(c.x, c.y); return { c: c.c, x: q.x, y: q.y }; }
    if (c.c === 'C') {
      const a = p(c.x1, c.y1), b = p(c.x2, c.y2), e = p(c.x, c.y);
      return { c: 'C', x1: a.x, y1: a.y, x2: b.x, y2: b.y, x: e.x, y: e.y };
    }
    if (c.c === 'Q') {
      const a = p(c.x1, c.y1), e = p(c.x, c.y);
      return { c: 'Q', x1: a.x, y1: a.y, x: e.x, y: e.y };
    }
    return c;
  });
}

function cmdsToD(cmds, precision) {
  const f = (v) => {
    const r = Number(v.toFixed(precision));
    return String(Object.is(r, -0) ? 0 : r);
  };
  const parts = [];
  for (const c of cmds) {
    if (c.c === 'Z') parts.push('Z');
    else if (c.c === 'M' || c.c === 'L') parts.push(`${c.c}${f(c.x)} ${f(c.y)}`);
    else if (c.c === 'C') parts.push(`C${f(c.x1)} ${f(c.y1)} ${f(c.x2)} ${f(c.y2)} ${f(c.x)} ${f(c.y)}`);
    else if (c.c === 'Q') parts.push(`Q${f(c.x1)} ${f(c.y1)} ${f(c.x)} ${f(c.y)}`);
  }
  return parts.join(' ');
}

function bboxOfCmds(cmds) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const add = (x, y) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  for (const c of cmds) {
    if (c.c === 'M' || c.c === 'L') add(c.x, c.y);
    else if (c.c === 'C') { add(c.x1, c.y1); add(c.x2, c.y2); add(c.x, c.y); }
    else if (c.c === 'Q') { add(c.x1, c.y1); add(c.x, c.y); }
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

/* ==================== 几何图元 → 命令数组 ==================== */

function ellipseCmds(cx, cy, rx, ry) {
  const k = 0.5522847498307936;
  const kx = rx * k, ky = ry * k;
  return [
    { c: 'M', x: cx + rx, y: cy },
    { c: 'C', x1: cx + rx, y1: cy + ky, x2: cx + kx, y2: cy + ry, x: cx, y: cy + ry },
    { c: 'C', x1: cx - kx, y1: cy + ry, x2: cx - rx, y2: cy + ky, x: cx - rx, y: cy },
    { c: 'C', x1: cx - rx, y1: cy - ky, x2: cx - kx, y2: cy - ry, x: cx, y: cy - ry },
    { c: 'C', x1: cx + kx, y1: cy - ry, x2: cx + rx, y2: cy - ky, x: cx + rx, y: cy },
    { c: 'Z' },
  ];
}

function parsePoints(str) {
  const nums = String(str || '').trim().split(/[\s,]+/).filter(Boolean).map(Number).filter(Number.isFinite);
  const pts = [];
  for (let i = 0; i + 1 < nums.length; i += 2) pts.push({ x: nums[i], y: nums[i + 1] });
  return pts;
}

function geometryToCmds(node) {
  const a = node.attrs || {};
  switch (node.name) {
    case 'path':
      return parsePathD(a.d || '');
    case 'rect': {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      if (w <= 0 || h <= 0) return [];
      let rx = a.rx != null ? num(a.rx, NaN) : NaN;
      let ry = a.ry != null ? num(a.ry, NaN) : NaN;
      if (Number.isNaN(rx) && Number.isNaN(ry)) { rx = 0; ry = 0; }
      else if (Number.isNaN(rx)) rx = ry;
      else if (Number.isNaN(ry)) ry = rx;
      rx = Math.min(Math.max(rx, 0), w / 2);
      ry = Math.min(Math.max(ry, 0), h / 2);
      if (rx === 0 || ry === 0) {
        return [
          { c: 'M', x, y },
          { c: 'L', x: x + w, y },
          { c: 'L', x: x + w, y: y + h },
          { c: 'L', x, y: y + h },
          { c: 'Z' },
        ];
      }
      const kx = rx * 0.5522847498307936, ky = ry * 0.5522847498307936;
      return [
        { c: 'M', x: x + rx, y },
        { c: 'L', x: x + w - rx, y },
        { c: 'C', x1: x + w - rx + kx, y1: y, x2: x + w, y2: y + ry - ky, x: x + w, y: y + ry },
        { c: 'L', x: x + w, y: y + h - ry },
        { c: 'C', x1: x + w, y1: y + h - ry + ky, x2: x + w - rx + kx, y2: y + h, x: x + w - rx, y: y + h },
        { c: 'L', x: x + rx, y: y + h },
        { c: 'C', x1: x + rx - kx, y1: y + h, x2: x, y2: y + h - ry + ky, x, y: y + h - ry },
        { c: 'L', x, y: y + ry },
        { c: 'C', x1: x, y1: y + ry - ky, x2: x + rx - kx, y2: y, x: x + rx, y },
        { c: 'Z' },
      ];
    }
    case 'circle': {
      const cx = num(a.cx), cy = num(a.cy), r = num(a.r);
      if (r <= 0) return [];
      return ellipseCmds(cx, cy, r, r);
    }
    case 'ellipse': {
      const cx = num(a.cx), cy = num(a.cy), rx = num(a.rx), ry = num(a.ry);
      if (rx <= 0 || ry <= 0) return [];
      return ellipseCmds(cx, cy, rx, ry);
    }
    case 'line':
      return [{ c: 'M', x: num(a.x1), y: num(a.y1) }, { c: 'L', x: num(a.x2), y: num(a.y2) }];
    case 'polyline':
    case 'polygon': {
      const pts = parsePoints(a.points);
      if (pts.length < 2) return [];
      const cmds = [{ c: 'M', x: pts[0].x, y: pts[0].y }];
      for (let i = 1; i < pts.length; i++) cmds.push({ c: 'L', x: pts[i].x, y: pts[i].y });
      if (node.name === 'polygon') cmds.push({ c: 'Z' });
      return cmds;
    }
    default:
      return null;
  }
}

/* ==================== 渐变 ==================== */

function withAlpha(color, alpha) {
  if (alpha >= 1) return color;
  const c = String(color).trim();
  let m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (m) {
    let h = m[1];
    if (h.length === 3) h = h.split('').map((x) => x + x).join('');
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${Math.round(alpha * 1000) / 1000})`;
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(c);
  if (m) {
    const parts = m[1].split(',').map((x) => parseFloat(x));
    if (parts.length >= 3) {
      const a = (parts.length >= 4 ? parts[3] : 1) * alpha;
      return `rgba(${parts[0]},${parts[1]},${parts[2]},${Math.round(a * 1000) / 1000})`;
    }
  }
  return c;
}

function stopOf(node, state) {
  const decls = {};
  for (const k of ['offset', 'stop-color', 'stop-opacity']) {
    if (node.attrs[k] != null) decls[k] = node.attrs[k];
  }
  if (node.attrs.style) Object.assign(decls, parseStyleDecls(node.attrs.style));
  let offset = decls.offset != null ? String(decls.offset).trim() : '0';
  offset = offset.endsWith('%') ? parseFloat(offset) / 100 : parseFloat(offset);
  if (!Number.isFinite(offset)) offset = 0;
  let color = decls['stop-color'] || '#000000';
  if (String(color).trim() === 'currentColor') color = state.color;
  const opacity = decls['stop-opacity'] != null ? clamp01(num(decls['stop-opacity'], 1)) : 1;
  if (opacity < 1) color = withAlpha(color, opacity);
  return [clamp01(offset), color];
}

function gradCoord(raw, defFrac) {
  if (raw == null) return { value: defFrac, pct: false };
  const s = String(raw).trim();
  if (!s) return { value: defFrac, pct: false };
  if (s.endsWith('%')) return { value: parseFloat(s) / 100, pct: true };
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return { value: defFrac, pct: false };
  return { value: n, pct: false };
}

function buildGradient(id, state, bbox, matrix, ctx) {
  const node = ctx.defs.gradients.get(id);
  if (!node) {
    warnOnce(ctx, `grad:${id}`, `未找到渐变定义 #${id}，已按无填充处理`);
    return null;
  }
  const chain = [];
  const seen = new Set();
  let cur = node;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    chain.push(cur);
    const href = cur.attrs.href;
    cur = href && String(href).trim().startsWith('#') ? ctx.defs.byId.get(String(href).trim().slice(1)) : null;
  }
  const attr = (name) => {
    for (const n of chain) if (n.attrs[name] != null) return n.attrs[name];
    return undefined;
  };
  const stopsNode = chain.find((n) => n.children.some((c) => c.name === 'stop'));
  if (!stopsNode) return null;
  const stops = [];
  for (const c of stopsNode.children) {
    if (c.name !== 'stop') continue;
    const st = stopOf(c, state);
    if (st) stops.push(st);
  }
  if (!stops.length) return null;

  const isLinear = node.name === 'lineargradient';
  const units = String(attr('gradientunits') || 'objectBoundingBox');
  const gt = parseTransform(attr('gradienttransform') || '');
  const objectBB = units !== 'userSpaceOnUse';

  if (isLinear) {
    const x1v = gradCoord(attr('x1'), 0);
    const y1v = gradCoord(attr('y1'), 0);
    const x2v = gradCoord(attr('x2'), 1);
    const y2v = gradCoord(attr('y2'), 0);
    let from, to;
    if (objectBB) {
      const w = bbox.maxX - bbox.minX, h = bbox.maxY - bbox.minY;
      const p1 = applyPoint(gt, x1v.value, y1v.value);
      const p2 = applyPoint(gt, x2v.value, y2v.value);
      from = { x: bbox.minX + p1.x * w, y: bbox.minY + p1.y * h };
      to = { x: bbox.minX + p2.x * w, y: bbox.minY + p2.y * h };
    } else {
      const m = mul(matrix, gt);
      const px = (v, dim) => (v.pct ? v.value * dim : v.value);
      from = applyPoint(m, px(x1v, ctx.viewport.width), px(y1v, ctx.viewport.height));
      to = applyPoint(m, px(x2v, ctx.viewport.width), px(y2v, ctx.viewport.height));
    }
    return { type: 'linear', from, to, stops, absolute: true };
  }

  const diag = Math.hypot(ctx.viewport.width, ctx.viewport.height) / Math.SQRT2;
  const cxv = gradCoord(attr('cx'), 0.5);
  const cyv = gradCoord(attr('cy'), 0.5);
  const rv = gradCoord(attr('r'), 0.5);
  const fxv = attr('fx') != null ? gradCoord(attr('fx'), 0.5) : cxv;
  const fyv = attr('fy') != null ? gradCoord(attr('fy'), 0.5) : cyv;
  let from, to, rAbs;
  if (objectBB) {
    const w = bbox.maxX - bbox.minX, h = bbox.maxY - bbox.minY;
    const cU = applyPoint(gt, cxv.value, cyv.value);
    const fU = applyPoint(gt, fxv.value, fyv.value);
    const eU = applyPoint(gt, cxv.value + rv.value, cyv.value);
    to = { x: bbox.minX + cU.x * w, y: bbox.minY + cU.y * h };
    from = { x: bbox.minX + fU.x * w, y: bbox.minY + fU.y * h };
    const eAbs = { x: bbox.minX + eU.x * w, y: bbox.minY + eU.y * h };
    rAbs = Math.hypot(eAbs.x - to.x, eAbs.y - to.y);
  } else {
    const m = mul(matrix, gt);
    const px = (v, dim) => (v.pct ? v.value * dim : v.value);
    to = applyPoint(m, px(cxv, ctx.viewport.width), px(cyv, ctx.viewport.height));
    from = applyPoint(m, px(fxv, ctx.viewport.width), px(fyv, ctx.viewport.height));
    const scale = (Math.hypot(m[0], m[1]) + Math.hypot(m[2], m[3])) / 2 || 1;
    const rUnits = rv.pct ? rv.value * diag : rv.value;
    rAbs = rUnits * scale;
  }
  return { type: 'radial', from, to, r0: 0, r1: rAbs, stops, absolute: true };
}

/* ==================== 颜色 / 裁剪 / 形状输出 ==================== */

function warnOnce(ctx, key, message) {
  if (ctx.warnedTags.has(key)) return;
  ctx.warnedTags.add(key);
  ctx.warnings.push(message || `不支持的元素 <${key}>，已跳过`);
}

function resolvePaint(value, state, bbox, matrix, ctx) {
  if (value == null) return null;
  const v = String(value).trim();
  if (!v || v === 'none' || v === 'transparent') return null;
  if (v === 'currentColor') return state.color;
  const m = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)/.exec(v);
  if (m) return buildGradient(m[1], state, bbox, matrix, ctx);
  return v;
}

function resolveClipPath(value, bbox, matrix, ctx) {
  const m = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)/.exec(String(value || '').trim());
  if (!m) return null;
  const node = ctx.defs.clipPaths.get(m[1]);
  if (!node) { warnOnce(ctx, `clip:${m[1]}`, `未找到 clipPath 定义 #${m[1]}，已忽略裁剪`); return null; }
  const units = String(node.attrs.clippathunits || 'userSpaceOnUse');
  if (units === 'objectBoundingBox') { warnOnce(ctx, `clip-units:${m[1]}`, 'clipPathUnits="objectBoundingBox" 暂不支持，已忽略裁剪'); return null; }
  const clipT = parseTransform(node.attrs.transform || '');
  const cm = mul(matrix, clipT);
  const all = [];
  for (const child of node.children) {
    if (!GEOM_TAGS.has(child.name)) continue;
    const local = geometryToCmds(child);
    if (!local || !local.length) continue;
    const t = parseTransform(child.attrs.transform || '');
    const tr = transformCmds(local, mul(cm, t));
    for (const c of tr) all.push(c);
  }
  if (!all.length) return null;
  return { d: cmdsToD(all, ctx.precision) };
}

function emitGeometry(node, state, matrix, ctx) {
  if (state.visibility === 'hidden' || state.visibility === 'collapse') return;
  const local = geometryToCmds(node);
  if (!local || !local.length) return;
  const cmds = transformCmds(local, matrix);
  const bbox = bboxOfCmds(cmds);
  const fill = resolvePaint(state.fill, state, bbox, matrix, ctx);
  const stroke = resolvePaint(state.stroke, state, bbox, matrix, ctx);
  const sw = state.strokeWidth;
  const hasFill = fill != null;
  const hasStroke = stroke != null && sw > 0;
  if (!hasFill && !hasStroke) return;
  const d = cmdsToD(cmds, ctx.precision);
  if (!d) return;
  const def = {
    d,
    fill: hasFill ? fill : null,
    fillAlpha: state.fillOpacity,
    fillRule: state.fillRule,
    stroke: hasStroke ? stroke : null,
    strokeWidth: hasStroke ? sw : 0,
    strokeAlpha: state.strokeOpacity,
    dash: state.strokeDasharray,
    alpha: state.opacity,
    close: true,
  };
  if (state.clipPath) {
    const clip = resolveClipPath(state.clipPath, bbox, matrix, ctx);
    if (clip) def.clipTo = clip;
  }
  ctx.shapes.push(def);
}

/* ==================== 遍历 ==================== */

function walkUse(node, state, matrix, ctx) {
  const href = node.attrs.href;
  if (!href || !String(href).trim().startsWith('#')) {
    warnOnce(ctx, 'use-external', '<use> 引用了外部或非本地 href，已跳过');
    return;
  }
  if (ctx.useDepth >= 8) { warnOnce(ctx, 'use-depth', '<use> 嵌套过深，已跳过'); return; }
  const ref = ctx.defs.byId.get(String(href).trim().slice(1));
  if (!ref) { warnOnce(ctx, `use-missing:${href}`, `<use> 引用的元素不存在: ${href}`); return; }
  const x = parseLength(node.attrs.x), y = parseLength(node.attrs.y);
  const m = mul(matrix, [1, 0, 0, 1, Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0]);
  ctx.useDepth++;
  try {
    const refState = nextState(state, mergeDecls(ref, ctx.defs));
    if (refState.display === 'none') return;
    const refT = parseTransform(ref.attrs.transform || '');
    const mm = mul(m, refT);
    if (ref.name === 'symbol' || ref.name === 'g' || ref.name === 'a' || ref.name === 'svg') {
      for (const c of ref.children) walk(c, refState, mm, ctx);
    } else if (GEOM_TAGS.has(ref.name)) {
      emitGeometry(ref, refState, mm, ctx);
    } else {
      walk(ref, refState, mm, ctx);
    }
  } finally {
    ctx.useDepth--;
  }
}

function walk(node, parentState, parentMatrix, ctx) {
  const name = node.name;
  if (!name || SKIP_TAGS.has(name)) return;
  const state = nextState(parentState, mergeDecls(node, ctx.defs));
  if (state.display === 'none') return;
  const ownT = parseTransform(node.attrs.transform || '');
  let matrix = mul(parentMatrix, ownT);
  if (name === 'svg') {
    const x = parseLength(node.attrs.x), y = parseLength(node.attrs.y);
    if (Number.isFinite(x) || Number.isFinite(y)) {
      matrix = mul(matrix, [1, 0, 0, 1, Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0]);
    }
    for (const c of node.children) walk(c, state, matrix, ctx);
    return;
  }
  if (name === 'g' || name === 'a' || name === 'switch') {
    for (const c of node.children) walk(c, state, matrix, ctx);
    return;
  }
  if (name === 'use') { walkUse(node, state, matrix, ctx); return; }
  if (GEOM_TAGS.has(name)) { emitGeometry(node, state, matrix, ctx); return; }
  if (UNSUPPORTED_TAGS.has(name)) { warnOnce(ctx, name); return; }
  for (const c of node.children) walk(c, state, matrix, ctx);
}

/* ==================== 顶层入口 ==================== */

function parseViewBox(str) {
  if (!str) return null;
  const nums = String(str).trim().split(/[\s,]+/).filter(Boolean).map(Number);
  if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) return null;
  if (nums[2] <= 0 || nums[3] <= 0) return null;
  return { x: nums[0], y: nums[1], width: nums[2], height: nums[3] };
}

function collectDefs(node, defs) {
  if (node.name === 'lineargradient' || node.name === 'radialgradient') {
    if (node.attrs.id) defs.gradients.set(node.attrs.id, node);
  } else if (node.name === 'clippath') {
    if (node.attrs.id) defs.clipPaths.set(node.attrs.id, node);
  } else if (node.name === 'style') {
    defs.rules.push(...parseCss(node.text || ''));
  }
  if (node.attrs && node.attrs.id && !defs.byId.has(node.attrs.id)) defs.byId.set(node.attrs.id, node);
  for (const c of node.children) collectDefs(c, defs);
}

/**
 * 解析 SVG 字符串为引擎形状定义列表。
 * @param {string} svgText SVG 文本
 * @param {object} [opts] { width, height, fit:'resize'|'none', scale, offset:{x,y}, precision }
 * @returns {{shapes:object[], warnings:string[], viewBox:object, width:number, height:number, naturalWidth:number, naturalHeight:number}}
 */
export function parseSVG(svgText, opts = {}) {
  if (typeof svgText !== 'string' || !svgText.trim()) throw new Error('SVG 解析失败：内容为空');
  // 坐标允许双精度：小数位上限放宽到 17（double 可表示的十进制有效位数），不再截到 6 位
  const precision = opts.precision != null ? Math.max(0, Math.min(17, Math.round(Number(opts.precision) || 0))) : 2;
  const warnings = [];
  const xmlRoot = parseXML(svgText);
  const svgNode = findSvgNode(xmlRoot);
  if (!svgNode) throw new Error('SVG 解析失败：找不到 <svg> 根元素');

  const defs = { gradients: new Map(), clipPaths: new Map(), byId: new Map(), rules: [] };
  collectDefs(svgNode, defs);

  const vb = parseViewBox(svgNode.attrs.viewbox);
  const wAttr = parseLength(svgNode.attrs.width);
  const hAttr = parseLength(svgNode.attrs.height);
  const naturalWidth = Number.isFinite(wAttr) && wAttr > 0 ? wAttr : (vb ? vb.width : 300);
  const naturalHeight = Number.isFinite(hAttr) && hAttr > 0 ? hAttr : (vb ? vb.height : 150);
  const viewBox = vb || { x: 0, y: 0, width: naturalWidth, height: naturalHeight };

  const fit = opts.fit === 'none' ? 'none' : 'resize';
  let width, height, baseMatrix;
  if (fit === 'resize') {
    const tw = Number.isFinite(opts.width) && opts.width > 0 ? opts.width : naturalWidth;
    const th = Number.isFinite(opts.height) && opts.height > 0 ? opts.height : naturalHeight;
    width = Math.max(1, Math.round(tw));
    height = Math.max(1, Math.round(th));
    const par = String(svgNode.attrs.preserveaspectratio || 'xMidYMid meet').trim();
    if (/^none$/i.test(par)) {
      const sx = width / viewBox.width, sy = height / viewBox.height;
      baseMatrix = [sx, 0, 0, sy, -viewBox.x * sx, -viewBox.y * sy];
    } else {
      const s = Math.min(width / viewBox.width, height / viewBox.height);
      const tx = (width - viewBox.width * s) / 2 - viewBox.x * s;
      const ty = (height - viewBox.height * s) / 2 - viewBox.y * s;
      baseMatrix = [s, 0, 0, s, tx, ty];
    }
  } else {
    width = Number.isFinite(opts.width) && opts.width > 0 ? Math.round(opts.width) : naturalWidth;
    height = Number.isFinite(opts.height) && opts.height > 0 ? Math.round(opts.height) : naturalHeight;
    const scale = opts.scale != null && Number.isFinite(Number(opts.scale)) ? Number(opts.scale) : 1;
    const ox = opts.offset && Number.isFinite(Number(opts.offset.x)) ? Number(opts.offset.x) : 0;
    const oy = opts.offset && Number.isFinite(Number(opts.offset.y)) ? Number(opts.offset.y) : 0;
    baseMatrix = [scale, 0, 0, scale, ox - viewBox.x * scale, oy - viewBox.y * scale];
  }

  const ctx = {
    precision, warnings, defs, shapes: [], baseMatrix, useDepth: 0,
    warnedTags: new Set(),
    viewport: { width: naturalWidth, height: naturalHeight },
  };

  const rootState = nextState({ ...SVG_DEFAULTS }, mergeDecls(svgNode, defs));
  const rootMatrix = mul(baseMatrix, parseTransform(svgNode.attrs.transform || ''));
  if (rootState.display !== 'none') {
    for (const child of svgNode.children) walk(child, rootState, rootMatrix, ctx);
  }
  return {
    shapes: ctx.shapes, warnings, viewBox,
    width, height, naturalWidth, naturalHeight,
  };
}
