// 程序化构建「裂隙古龙·烬渊」成年版与幼龙版，输出可被 Three.js GLTFLoader 直接加载的 GLB。
// 高精度版本：平滑法线、索引网格、分层鳞甲、分节腹甲、曲角与翼膜细分、肌肉体积与完整齿列。
// 全部几何体、材质、节点层级与动画由脚本生成，可重复构建。
//
// 用法：node tools/models/build-rift-dragon.mjs [输出目录]

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { KHRMeshQuantization } from '@gltf-transform/extensions';
import { dedup, quantize, prune } from '@gltf-transform/functions';

const io = new NodeIO().registerExtensions([KHRMeshQuantization]);

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? path.join(here, '../../packages/client/public/models'));

// ---------- 向量与四元数 ----------
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const qAxis = (axis, angle) => {
  const s = Math.sin(angle / 2), c = Math.cos(angle / 2);
  if (axis === 'x') return [s, 0, 0, c];
  if (axis === 'y') return [0, s, 0, c];
  return [0, 0, s, c];
};
const qMul = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const qNorm = q => { const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return q.map(v => v / l); };
const qEuler = (x = 0, y = 0, z = 0) => qNorm(qMul(qMul(qAxis('y', y), qAxis('x', x)), qAxis('z', z)));
const lerp = (a, b, t) => a + (b - a) * t;
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Catmull-Rom 采样平滑路径
function sampleCurve(points, samples) {
  if (points.length === 2) return Array.from({ length: samples }, (_, i) => lerp3(points[0], points[1], i / (samples - 1)));
  const out = [];
  for (let s = 0; s < samples; s++) {
    const t = s / (samples - 1) * (points.length - 1);
    const seg = Math.min(points.length - 2, Math.floor(t)), u = t - seg;
    const p0 = points[Math.max(0, seg - 1)], p1 = points[seg], p2 = points[seg + 1], p3 = points[Math.min(points.length - 1, seg + 2)];
    const cr = (a, b, c, d) => .5 * ((2 * b) + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u * u * u);
    out.push([cr(p0[0], p1[0], p2[0], p3[0]), cr(p0[1], p1[1], p2[1], p3[1]), cr(p0[2], p1[2], p2[2], p3[2])]);
  }
  return out;
}
function sampleScalar(values, t) {
  if (values.length === 2) return lerp(values[0], values[1], t);
  const f = clamp(t, 0, 1) * (values.length - 1);
  const seg = Math.min(values.length - 2, Math.floor(f)), u = f - seg;
  const p0 = values[Math.max(0, seg - 1)], p1 = values[seg], p2 = values[seg + 1], p3 = values[Math.min(values.length - 1, seg + 2)];
  return .5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (-p0 + 3 * p1 - 3 * p2 + p3) * u * u * u);
}

// ---------- 索引网格构建器（平滑法线与共享顶点） ----------
class MeshBuilder {
  constructor() { this.parts = new Map(); }
  part(mat) {
    if (!this.parts.has(mat)) this.parts.set(mat, { mat, pos: [], norm: [], uv: [], idx: [], count: 0 });
    return this.parts.get(mat);
  }
  /** 通用参数网格：grid[i][j] 为顶点坐标，行沿轴向、列绕一周或张成面。 */
  addSurfaceGrid(mat, grid, { wrapJ = true, capsStart = false, capsEnd = false, uvScale = [1, 1], uvOffset = [0, 0], uvFn = null } = {}) {
    const nx = grid.length, nj = grid[0].length;
    const normals = Array.from({ length: nx }, () => Array.from({ length: nj }, () => [0, 0, 0]));
    const accumulate = (i, j, n) => { const a = normals[i][j]; a[0] += n[0]; a[1] += n[1]; a[2] += n[2]; };
    const jMax = wrapJ ? nj : nj - 1;
    const wrapJCount = wrapJ ? nj : Math.max(1, nj - 1);
    const uvAt = (i, j) => uvFn ? uvFn(grid[i][j]) : [i / (nx - 1) * uvScale[0] + uvOffset[0], j / wrapJCount * uvScale[1] + uvOffset[1]];
    for (let i = 0; i < nx - 1; i++) for (let j = 0; j < jMax; j++) {
      const j2 = (j + 1) % nj;
      const a = grid[i][j], b = grid[i][j2], c = grid[i + 1][j2], d = grid[i + 1][j];
      const n = cross(sub(b, a), sub(c, a));
      if (len(n) < 1e-10) continue;
      const nn = norm(n);
      accumulate(i, j, nn); accumulate(i, j2, nn); accumulate(i + 1, j2, nn); accumulate(i + 1, j, nn);
    }
    const p = this.part(mat), base = p.count;
    for (let i = 0; i < nx; i++) for (let j = 0; j < nj; j++) {
      let n = normals[i][j];
      if (len(n) < 1e-7) n = [0, 1, 0];
      p.pos.push(grid[i][j][0], grid[i][j][1], grid[i][j][2]);
      p.norm.push(n[0], n[1], n[2]);
      const uv = uvAt(i, j);
      p.uv.push(uv[0], uv[1]);
      p.count++;
    }
    const index = (i, j) => base + i * nj + (wrapJ ? (j + nj) % nj : j);
    for (let i = 0; i < nx - 1; i++) for (let j = 0; j < jMax; j++) {
      const j2 = (j + 1) % nj;
      const a = index(i, j), b = index(i, j2), c = index(i + 1, j2), d = index(i + 1, j);
      p.idx.push(a, b, c, a, c, d);
    }
    const addCap = (ring, end) => {
      const center = ring.reduce((acc, q) => add(acc, q), [0, 0, 0]).map(v => v / ring.length);
      let n = cross(sub(ring[0], center), sub(ring[1], center));
      n = norm(n);
      if (!end) n = mul(n, -1);
      const cBase = p.count;
      p.pos.push(center[0], center[1], center[2]); p.norm.push(n[0], n[1], n[2]); p.uv.push(0, 0); p.count++;
      for (let j = 0; j < ring.length; j++) {
        p.pos.push(ring[j][0], ring[j][1], ring[j][2]); p.norm.push(n[0], n[1], n[2]); p.uv.push(0, 0); p.count++;
      }
      for (let j = 0; j < ring.length; j++) {
        const j2 = (j + 1) % ring.length;
        if (end) p.idx.push(cBase, cBase + 1 + j, cBase + 1 + j2);
        else p.idx.push(cBase, cBase + 1 + j2, cBase + 1 + j);
      }
    };
    if (capsStart && wrapJ) addCap(grid[0], false);
    if (capsEnd && wrapJ) addCap(grid[nx - 1], true);
  }
  addTriFlat(mat, a, b, c) {
    const n = norm(cross(sub(b, a), sub(c, a)));
    if (!Number.isFinite(n[0])) return;
    const p = this.part(mat), base = p.count;
    for (const q of [a, b, c]) { p.pos.push(q[0], q[1], q[2]); p.norm.push(n[0], n[1], n[2]); p.uv.push(0, 0); p.count++; }
    p.idx.push(base, base + 1, base + 2);
  }
}

// ---------- 平滑曲面生成 ----------
function tubeFrames(points) {
  const n = points.length;
  const tangents = points.map((_, i) => norm(sub(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)])));
  const frames = [];
  let right = null;
  for (let i = 0; i < n; i++) {
    const t = tangents[i];
    if (!right) {
      const ref = Math.abs(t[1]) > .92 ? [0, 0, 1] : [0, 1, 0];
      right = norm(cross(ref, t));
    } else {
      const projected = sub(right, mul(t, dot(right, t)));
      if (len(projected) > 1e-5) right = norm(projected);
    }
    frames.push({ right, up: cross(t, right), tangent: t });
  }
  return frames;
}

function makeTubeGrid(points, sides, radiiAt) {
  const frames = tubeFrames(points);
  return points.map((pt, i) => {
    const t = i / (points.length - 1);
    const r = radiiAt(t), rx = Array.isArray(r) ? r[0] : r, ry = Array.isArray(r) ? r[1] : r;
    const { right, up } = frames[i];
    return Array.from({ length: sides }, (_, j) => {
      const a = j / sides * Math.PI * 2;
      return add(pt, add(mul(right, Math.cos(a) * rx), mul(up, Math.sin(a) * ry)));
    });
  });
}

const TILE_DENSITY = .62;
function tube(b, mat, points, radiiAt, sides = 14, opts = {}) {
  const grid = makeTubeGrid(points, sides, radiiAt);
  let length = 0;
  for (let i = 1; i < points.length; i++) length += len(sub(points[i], points[i - 1]));
  const r = radiiAt(.5);
  const avgRadius = Array.isArray(r) ? (r[0] + r[1]) / 2 : r;
  b.addSurfaceGrid(mat, grid, {
    wrapJ: true, capsStart: opts.capsStart ?? true, capsEnd: opts.capsEnd ?? true,
    uvScale: opts.uvScale ?? [length * TILE_DENSITY, Math.PI * 2 * avgRadius * TILE_DENSITY],
    uvOffset: opts.uvOffset ?? [0, 0],
  });
}

// 平滑曲线管：points 为控制点，自动采样；radii 为标量数组或 [rx,ry] 数组
function curveTube(b, mat, controls, samples, radii, sides = 12, opts = {}) {
  const points = sampleCurve(controls, samples);
  tube(b, mat, points, t => {
    if (Array.isArray(radii[0])) {
      const pick = idx => radii[Math.min(radii.length - 1, Math.round(t * (radii.length - 1)))];
      void pick;
      const f = t * (radii.length - 1), i = Math.min(radii.length - 2, Math.floor(f)), u = f - i;
      return [lerp(radii[i][0], radii[i + 1][0], u), lerp(radii[i][1], radii[i + 1][1], u)];
    }
    return sampleScalar(radii, t);
  }, sides, opts);
}

function ellipsoid(b, mat, center, radii, sides = 16, rings = 9) {
  const [cx, cy, cz] = center, [rx, ry, rz] = radii;
  const grid = [];
  for (let i = 0; i <= rings; i++) {
    // 从顶部到底部，保证四边形绕序朝外
    const phi = Math.PI / 2 - .05 - (i / rings) * (Math.PI - .10);
    const cp = Math.cos(phi), sp = Math.sin(phi);
    grid.push(Array.from({ length: sides }, (_, j) => {
      const th = j / sides * Math.PI * 2;
      return [cx + rx * cp * Math.cos(th), cy + ry * sp, cz + rz * cp * Math.sin(th)];
    }));
  }
  const avgR = (rx + ry + rz) / 3;
  b.addSurfaceGrid(mat, grid, {
    wrapJ: true, capsStart: true, capsEnd: true,
    uvScale: [Math.PI * avgR * TILE_DENSITY, Math.PI * 2 * ((rx + rz) / 2) * TILE_DENSITY],
    uvOffset: [(cx + cz) * .31, cy * .27],
  });
}

function scalePlate(b, mat, center, normal, tangent, length, width, height = .05) {
  const n = norm(normal), t = norm(sub(tangent, mul(n, dot(tangent, n)))), bt = norm(cross(n, t));
  const c = add(center, mul(n, .015));
  const p0 = add(c, mul(t, length)), p1 = add(c, mul(bt, width));
  const p2 = add(c, mul(t, -length * .85)), p3 = add(c, mul(bt, -width));
  const apex = add(c, mul(n, height + length * .25));
  b.addTriFlat(mat, p0, p1, apex);
  b.addTriFlat(mat, p1, p2, apex);
  b.addTriFlat(mat, p2, p3, apex);
  b.addTriFlat(mat, p3, p0, apex);
}

function crystal(b, mat, center, size) {
  const [cx, cy, cz] = center, [sx, sy, sz] = size;
  const p = [[cx + sx, cy, cz], [cx - sx, cy, cz], [cx, cy + sy, cz], [cx, cy - sy, cz], [cx, cy, cz + sz], [cx, cy, cz - sz]];
  for (const [i, j, k] of [[0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2], [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]]) b.addTriFlat(mat, p[i], p[j], p[k]);
}

// ---------- 建模 ----------
function buildDragon(variant) {
  const nodes = [], meshes = new Map(), animations = [];
  const addNode = (name, parent, { t = [0, 0, 0], r = [0, 0, 0, 1], scale = null } = {}) => {
    const node = { name, translation: t, rotation: r };
    if (scale) node.scale = scale;
    const index = nodes.push(node) - 1;
    if (parent !== null) (nodes[nodes.findIndex(n => n.name === parent)].children ??= []).push(index);
    return index;
  };
  const setMesh = (nodeName, builder) => meshes.set(nodeName, builder);

  const rootScale = variant === 'young' ? .80 : .92;
  addNode('ModelRoot', null, { scale: [rootScale, rootScale, rootScale] });
  const bodyPivot = [0, 1.9, 0];
  addNode('Body', 'ModelRoot', { t: bodyPivot });
  const dy = -bodyPivot[1];

  // 躯干轮廓关键帧：z, 中心高度, 半宽, 半高 —— 参照概念图的宽厚胸肩与收紧腰胯
  const bodyKeys = [
    [-1.64, 1.66, .22, .24], [-1.40, 1.72, .44, .42], [-1.04, 1.83, .62, .56],
    [-.58, 1.99, .78, .70], [-.08, 2.14, .90, .82], [.38, 2.28, .95, .88],
    [.76, 2.37, .78, .75], [1.02, 2.44, .52, .52], [1.16, 2.47, .36, .36],
  ];
  const bodyProfile = z => {
    const t = clamp((z - bodyKeys[0][0]) / (bodyKeys[bodyKeys.length - 1][0] - bodyKeys[0][0]), 0, 1);
    return { y: sampleScalar(bodyKeys.map(k => k[1]), t), rx: sampleScalar(bodyKeys.map(k => k[2]), t), ry: sampleScalar(bodyKeys.map(k => k[3]), t) };
  };
  const bodyPoint = (z, theta, offset = 0) => {
    const p = bodyProfile(z), n = norm([Math.cos(theta) / p.rx, Math.sin(theta) / p.ry, 0]);
    const r = { ...p };
    return { point: [Math.sin(theta) * (r.rx + offset) * .1 + Math.cos(theta) * (r.rx + offset), r.y + dy + Math.sin(theta) * (r.ry + offset), z], normal: norm([Math.cos(theta) * r.ry, Math.sin(theta) * r.rx, 0]) };
  };

  // 躯干：高分段平滑放样 + 肩胸与后胯肌肉体块
  {
    const b = new MeshBuilder();
    const n = 25, points = [], radii = [];
    for (let i = 0; i < n; i++) {
      const z = lerp(-1.64, 1.16, i / (n - 1)), p = bodyProfile(z);
      points.push([0, p.y + dy, z]); radii.push([p.rx, p.ry]);
    }
    tube(b, 'Scale', points, t => radii[Math.round(t * (radii.length - 1))], 24, { capsStart: true, capsEnd: true });
    // 肩胸与后胯肌肉
    for (const s of [-1, 1]) {
      ellipsoid(b, 'Scale', [s * .50, 2.19 + dy, .56], [.40, .38, .48], 14, 8);
      ellipsoid(b, 'Scale', [s * .54, 1.95 + dy, -.46], [.39, .45, .52], 14, 8);
      ellipsoid(b, 'Scale', [s * .34, 2.33 + dy, .26], [.36, .29, .44], 12, 7);
    }
    // 分节腹甲：围绕躯干底部的弧形重叠甲片
    for (let k = 0; k < 14; k++) {
      const zc = lerp(-1.30, .96, k / 13), half = .075 + .012 * Math.abs(Math.sin(k * .8));
      const rows = [];
      for (let r = 0; r <= 2; r++) {
        const z = zc + (r - 1) * half;
        const p = bodyProfile(z);
        const row = [];
        for (let c = 0; c <= 8; c++) {
          const th = -Math.PI / 2 + (c / 8 - .5) * 1.55;
          const off = r === 1 ? .050 : .026;
          row.push([Math.cos(th) * (p.rx + off), p.y + dy + Math.sin(th) * (p.ry + off * .8), z]);
        }
        rows.push(row);
      }
      b.addSurfaceGrid('Plate', rows, { wrapJ: false });
    }
    // 背脊棘刺与基座
    const spineZ = [-1.36, -1.06, -.74, -.40, -.04, .32, .66, .94];
    spineZ.forEach((z, i) => {
      const p = bodyProfile(z), h = .30 + .24 * Math.sin((i + 1) / (spineZ.length + 1) * Math.PI);
      const base = [0, p.y + p.ry * .82 + dy, z];
      curveTube(b, 'Horn', [base, [0, base[1] + h * .55, z - h * .22], [0, base[1] + h, z - h * .68]], 7, [.11, .085, .05, .006], 9);
      ellipsoid(b, 'Plate', [0, base[1] - .02, z], [.16, .09, .17], 10, 5);
      crystal(b, 'EmberHot', [0, base[1] + h * .12, z + .06], [.028, .065, .04]);
    });
    // 躯干两侧的甲片（贴图负责鳞片，这里只保留稀疏的大块背甲）
    for (let row = 0; row < 4; row++) for (let col = 0; col < 7; col++) {
      const z = lerp(-1.15, .72, col / 6) + (row % 2) * .07;
      const p = bodyProfile(z);
      for (const s of [-1, 1]) {
        const th = (s > 0 ? .72 : Math.PI - .72) + (row - 1.5) * .28;
        const x = Math.cos(th) * (p.rx + .015), y = p.y + dy + Math.sin(th) * (p.ry + .015), zz = z + (row % 2) * .05;
        const normal = norm([Math.cos(th) * p.ry, Math.sin(th) * p.rx, 0]);
        const size = .105 + .03 * Math.sin((row + 1) * .9 + col * .3);
        scalePlate(b, row === 1 ? 'Plate' : 'ScaleLight', [x, y, zz], normal, [0, 0, 1], size, size * .72, .028);
      }
    }
    // 胸腹熔岩裂纹：沿胸腹表面分叉延伸，代替凸出的晶体
    const surf = (z, th, s, off = .028) => bodyPoint(z, s > 0 ? th : -Math.PI - th, off).point;
    const crack = (pts, radii, mat = 'Ember', samples = 12) => curveTube(b, mat, pts.map(([z, th]) => surf(z, th, 1)), samples, radii, 6, { capsStart: false, capsEnd: false });
    const crackBoth = (pts, radii, mat = 'Ember', samples = 12) => {
      for (const s of [-1, 1]) curveTube(b, mat, pts.map(([z, th]) => surf(z, th, s)), samples, radii, 6, { capsStart: false, capsEnd: false });
    };
    const crackY = (pts, radii, mat = 'Ember', samples = 11) => curveTube(b, mat, pts.map(([z, th, s]) => surf(z, th, s)), samples, radii, 6, { capsStart: false, capsEnd: false });
    // 胸腹中线
    crack([[-1.02, -1.54], [-.74, -1.58], [-.45, -1.52], [-.16, -1.56], [.14, -1.50], [.42, -1.55], [.70, -1.48], [.94, -1.52], [1.06, -1.60]], [.010, .032, .048, .058, .062, .054, .038, .020, .005], 'Ember', 16);
    // 左右主裂脉与分叉
    const main = [[-.62, -1.46], [-.34, -1.28], [-.04, -1.08], [.24, -.96], [.50, -.90], [.76, -1.00], [.98, -1.18], [1.08, -1.38]];
    crackBoth(main, [.008, .034, .056, .072, .064, .048, .028, .006], 'Ember', 16);
    crackBoth(main.slice(1, 7), [.004, .018, .030, .036, .026, .008], 'EmberHot', 12);
    crackBoth([[.24, -.96], [.12, -.62], [-.04, -.34], [-.24, -.12], [-.48, .02]], [.026, .020, .014, .009, .004], 'Ember', 10);
    crackBoth([[-.34, -1.28], [-.58, -1.18], [-.82, -1.02], [-1.04, -.96]], [.020, .014, .010, .004], 'Ember', 8);
    crackBoth([[.76, -1.00], [.72, -.64], [.62, -.34], [.46, -.10]], [.020, .016, .010, .004], 'Ember', 8);
    for (const s of [-1, 1]) {
      // 侧胁贯穿裂脉：在 3/4 与俯视镜头下也能看到熔岩纹路
      const flank = [[.78, -.28], [.48, -.24], [.16, -.30], [-.18, -.22], [-.52, -.30], [-.86, -.24], [-1.12, -.34]];
      curveTube(b, 'Ember', flank.map(([z, th]) => surf(z, th, s, .034)), 13, [.008, .026, .038, .034, .040, .026, .007], 6, { capsStart: false, capsEnd: false });
      curveTube(b, 'EmberHot', flank.slice(1, 6).map(([z, th]) => surf(z, th, s, .040)), 10, [.005, .013, .020, .017, .006], 6, { capsStart: false, capsEnd: false });
      curveTube(b, 'Ember', [[.16, -.30], [.04, -.62], [-.12, -.95]].map(([z, th]) => surf(z, th, s, .032)), 6, [.020, .015, .006], 6, { capsStart: false, capsEnd: false });
    }
    // 臀部与尾根的甲片护圈
    for (let j = 0; j < 10; j++) {
      const th = j / 10 * Math.PI * 2;
      const p = bodyProfile(-1.5);
      const x = Math.cos(th) * (p.rx + .02), y = p.y + dy + Math.sin(th) * (p.ry + .02);
      if (y < 1.50 + dy) continue;
      scalePlate(b, 'Plate', [x, y, -1.5], norm([Math.cos(th) * p.ry, Math.sin(th) * p.rx, -.3]), [0, 0, -1], .17, .13, .055);
    }
    setMesh('Body', b);
  }

  // 颈部四节：抬头形成 S 形弯颈，像概念图那样把头颅居高昂起
  let prev = 'Body';
  const necks = [
    { t: [0, .72, .74], rotX: -1.0, len: .38, r0: .52, r1: .42 },
    { t: [0, 0, .38], rotX: -.24, len: .31, r0: .43, r1: .365 },
    { t: [0, 0, .31], rotX: .22, len: .28, r0: .375, r1: .325 },
    { t: [0, 0, .28], rotX: .48, len: .26, r0: .34, r1: .295 },
  ];
  necks.forEach((n, i) => {
    addNode(`Neck${i}`, prev, { t: n.t, r: qAxis('x', n.rotX) });
    const b = new MeshBuilder();
    const pts = [], radii = [];
    for (let k = 0; k <= 10; k++) {
      const t = k / 10, z = lerp(-.05, n.len + .035, t);
      const r = lerp(n.r0, n.r1, t) * (1 + .07 * Math.sin(t * Math.PI));
      pts.push([0, .015 * Math.sin(t * Math.PI), z]); radii.push([r * .97, r]);
    }
    tube(b, 'Scale', pts, t => radii[Math.round(t * (radii.length - 1))], 18, { capsStart: true, capsEnd: true });
    // 颈背棘刺与颈侧鬃刺
    for (const zf of [.25, .58, .86]) {
      const z = n.len * zf, r = lerp(n.r0, n.r1, zf);
      curveTube(b, 'Horn', [[0, r * .80, z], [0, r * .80 + .18, z - .06], [0, r * .80 + .28, z - .20]], 6, [.068, .050, .026, .005], 8);
      ellipsoid(b, 'Plate', [0, r * .78, z], [.095, .06, .10], 10, 5);
      crystal(b, 'EmberHot', [0, r * .82, z + .04], [.022, .048, .03]);
      for (const s of [-1, 1]) {
        // 颈侧向后斜伸的棘刺，构成概念图的鬃刺轮廓
        curveTube(b, 'Horn', [
          [s * r * .76, r * .18, z], [s * (r + .15), r * .30, z - .08], [s * (r + .28), r * .42, z - .22],
        ], 6, [.052, .038, .020, .004], 8);
      }
    }
    for (const s of [-1, 1]) {
      for (let k = 0; k < 2; k++) {
        const t = .24 + k * .36, z = n.len * t, r = lerp(n.r0, n.r1, t);
        const ang = s > 0 ? .35 : Math.PI - .35;
        const x = Math.cos(ang) * r * .98, y = Math.sin(ang) * r;
        scalePlate(b, k % 2 ? 'Plate' : 'ScaleLight', [x, y, z], norm([Math.cos(ang), Math.sin(ang) * .8, 0]), [0, 0, 1], .085, .065, .024);
      }
      // 颈侧余烬脉
      curveTube(b, 'Ember', [[s * n.r0 * .74, -n.r0 * .5, .05], [s * (n.r0 + n.r1) * .42, -(n.r0 + n.r1) * .34, n.len * .5], [s * n.r1 * .74, -n.r1 * .48, n.len - .05]], 7, [.020, .016, .007], 6, { capsStart: false, capsEnd: false });
    }
    // 颈腹分节甲
    for (const zf of [.30, .68]) {
      const zc = n.len * zf, half = n.len * .15, rows = [];
      for (let r = 0; r <= 2; r++) {
        const z = zc + (r - 1) * half, t = clamp((z + .05) / (n.len + .085), 0, 1), rad = lerp(n.r0, n.r1, t);
        const row = [];
        for (let c = 0; c <= 6; c++) {
          const th = -Math.PI / 2 + (c / 6 - .5) * 1.25, off = r === 1 ? .036 : .014;
          row.push([Math.cos(th) * (rad * .97 + off), Math.sin(th) * (rad + off), z]);
        }
        rows.push(row);
      }
      b.addSurfaceGrid('Plate', rows, { wrapJ: false });
    }
    setMesh(`Neck${i}`, b);
    prev = `Neck${i}`;
  });

  // 头部
  addNode('Head', 'Neck3', { t: [0, 0, .28], r: qEuler(-.10, 0, 0), scale: [1.48, 1.48, 1.48] });
  {
    const b = new MeshBuilder();
    const skullKeys = [
      [-.06, 0, .23, .24], [.08, .012, .305, .285], [.22, .034, .345, .305],
      [.38, .045, .345, .285], [.52, .040, .312, .252], [.66, .018, .258, .205],
      [.80, -.004, .200, .162], [.92, -.020, .152, .126], [1.02, -.028, .108, .095], [1.09, -.032, .060, .056],
    ];
    const skullPoint = z => {
      const t = clamp((z - skullKeys[0][0]) / (skullKeys[skullKeys.length - 1][0] - skullKeys[0][0]), 0, 1);
      return { y: sampleScalar(skullKeys.map(k => k[1]), t), rx: sampleScalar(skullKeys.map(k => k[2]), t), ry: sampleScalar(skullKeys.map(k => k[3]), t) };
    };
    const pts = [], radii = [];
    for (let i = 0; i <= 18; i++) { const z = lerp(-.06, 1.09, i / 18), p = skullPoint(z); pts.push([0, p.y, z]); radii.push([p.rx, p.ry]); }
    tube(b, 'Scale', pts, t => radii[Math.round(t * (radii.length - 1))], 20, { capsStart: true, capsEnd: true });
    // 眉骨、颧骨、眼眶与鼻孔
    for (const s of [-1, 1]) {
      curveTube(b, 'Plate', [[s * .10, .222, .30], [s * .24, .222, .40], [s * .30, .160, .54], [s * .265, .095, .68]], 9, [[.048, .045], [.070, .060], [.065, .052], [.036, .030]], 9);
      ellipsoid(b, 'Plate', [s * .275, .012, .36], [.085, .11, .16], 12, 6);
      ellipsoid(b, 'Socket', [s * .255, .078, .50], [.078, .068, .082], 12, 6);
      ellipsoid(b, 'Eye', [s * .292, .082, .516], [.052, .031, .072], 10, 5);
      ellipsoid(b, 'Socket', [s * .322, .082, .524], [.009, .022, .018], 8, 4);
      // 眼睑环
      curveTube(b, 'Scale', [[s * .215, .132, .47], [s * .272, .126, .50], [s * .315, .082, .51], [s * .275, .034, .50], [s * .215, .038, .48]], 8, [.016, .020, .020, .016, .010], 6);
      // 鼻孔
      ellipsoid(b, 'Socket', [s * .082, .048, 1.015], [.034, .024, .038], 8, 4);
      // 面颊骨板与鳞片
      for (let k = 0; k < 3; k++) {
        const z = .3 + k * .13, p = skullPoint(z);
        scalePlate(b, k % 2 ? 'Plate' : 'ScaleLight', [s * (p.rx * .95), p.y - .03, z], norm([s * .85, .35, .2]), [0, 0, 1], .10, .075, .032);
      }
      // 上颌牙列：沿牙龈弧线排列，前段更长
      for (let k = 0; k < 6; k++) {
        const z = .58 + k * .086, p = skullPoint(z);
        const x = s * p.rx * (1 - Math.pow(clamp((z - .5) / .6, 0, 1), 2.2)) * .78;
        const base = [x, p.y - p.ry * .78, z], long = (.070 + .095 * Math.pow(clamp((z - .5) / .55, 0, 1.5), 1.5)) * (k % 2 === 0 ? 1.15 : .48);
        const tip = [x * 1.03, base[1] - long, z - .01];
        curveTube(b, 'Tooth', [base, [(base[0] + tip[0]) * .5, base[1] - long * .55, z + .022], tip], 3, [.014 + long * .04, .009 + long * .028, .0025], 5, { capsStart: false, capsEnd: false });
      }
      // 上颌大獠牙
      curveTube(b, 'Tooth', [[s * .082, -.045, .90], [s * .088, -.17, .95], [s * .080, -.34, .955]], 5, [.026, .018, .003], 5, { capsStart: false, capsEnd: false });
      // 上颌唇线
      const lipPts = [.58, .72, .86, 1.0].map(z => { const p = skullPoint(z), x = s * p.rx * .80; return [x, p.y - p.ry * .62, z]; });
      curveTube(b, 'Plate', lipPts, 6, [.022, .030, .026, .012], 5, { capsStart: false, capsEnd: false });
      // 主龙角：带环脊的粗壮后掠角
      const hornPath = sampleCurve([[s * .15, .20, .18], [s * .255, .50, .02], [s * .33, .86, -.30], [s * .34, 1.14, -.76], [s * .29, 1.30, -1.16]], 22);
      tube(b, 'Horn', hornPath, t => {
        const r = sampleScalar([.135, .118, .092, .064, .036, .006], t);
        return r * (1 + .075 * Math.sin(t * 42) * (1 - t * .4));
      }, 12, { capsStart: true, capsEnd: true });
      // 副角、颊角与扇形骨冠（多对后掠角形成王冠轮廓）
      curveTube(b, 'Horn', [[s * .255, .06, .30], [s * .38, .18, .15], [s * .50, .33, -.06], [s * .57, .42, -.32]], 10, [.075, .058, .036, .014, .004], 8);
      curveTube(b, 'Horn', [[s * .30, -.02, .18], [s * .45, .06, .02], [s * .60, .16, -.22], [s * .66, .22, -.48]], 9, [.060, .046, .028, .006], 7);
      curveTube(b, 'Horn', [[s * .21, -.02, .52], [s * .34, -.07, .39], [s * .45, -.14, .20], [s * .52, -.18, .02]], 8, [.058, .042, .022, .004], 7);
      curveTube(b, 'Horn', [[s * .13, .21, .10], [s * .22, .37, .02], [s * .29, .50, -.14]], 7, [.055, .040, .008], 7);
      curveTube(b, 'Horn', [[s * .17, .13, .30], [s * .27, .27, .22], [s * .35, .38, .10]], 7, [.042, .030, .006], 7);
    }
    // 头顶中脊棘冠
    for (const [z, h, r] of [[-.02, .30, .055], [.13, .25, .048], [.28, .19, .042]]) {
      const p = skullPoint(z);
      curveTube(b, 'Horn', [[0, p.y + p.ry * .82, z], [0, p.y + p.ry * .82 + h * .62, z - .06], [0, p.y + p.ry * .82 + h, z - .20]], 6, [r, r * .68, .005], 8);
    }
    // 鼻梁余烬裂纹（头顶保持深色鳞片，避免俯视时像多出一只眼睛）
    curveTube(b, 'Ember', [[0, .19, .60], [0, .17, .78], [0, .12, .95]], 6, [.010, .009, .004], 5, { capsStart: false, capsEnd: false });
    setMesh('Head', b);
  }

  // 下颌
  addNode('Jaw', 'Head', { t: [0, -.155, .22], r: qAxis('x', .12) });
  {
    const b = new MeshBuilder();
    const keys = [[0, .19, .10], [.16, .215, .10], [.34, .195, .09], [.52, .155, .074], [.68, .115, .056], [.80, .072, .040]];
    const pts = [], radii = [];
    for (let i = 0; i <= 10; i++) { const t = i / 10, z = t * .80; const r = sampleScalar(keys.map(k => k[2]), t), rx = sampleScalar(keys.map(k => k[1]), t); pts.push([0, lerp(-.025, -.03, t), z]); radii.push([rx, r]); }
    tube(b, 'Scale', pts, t => radii[Math.round(t * (radii.length - 1))], 14, { capsStart: true, capsEnd: true });
    // 口腔内部与舌
    ellipsoid(b, 'Mouth', [0, .010, .40], [.125, .040, .27], 12, 6);
    ellipsoid(b, 'Mouth', [0, .008, .58], [.075, .025, .15], 10, 5);
    // 下颌牙列
    for (const s of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const z = .36 + k * .06, t = clamp(z / .8, 0, 1);
        const x = s * sampleScalar(keys.map(q => q[1]), t) * .78;
        const base = [x, .02, z], height = (.06 + .10 * Math.pow(t, 1.4)) * (k % 2 === 0 ? 1.15 : .55);
        curveTube(b, 'Tooth', [base, [x, base[1] + height * .55, z + .01], [x, base[1] + height, z + .015]], 3, [.013 + height * .04, .009 + height * .025, .0025], 5, { capsStart: false, capsEnd: false });
      }
      curveTube(b, 'Tooth', [[s * .086, .01, .63], [s * .092, .12, .69], [s * .086, .24, .70]], 5, [.022, .015, .003], 5, { capsStart: false, capsEnd: false });
      // 下颌骨板与颏刺
      for (let k = 0; k < 3; k++) {
        const z = .18 + k * .16, t = z / .8;
        scalePlate(b, k % 2 ? 'Plate' : 'ScaleLight', [s * sampleScalar(keys.map(q => q[1]), t) * .92, -.06, z], [s * .8, -.35, -.2], [0, 0, 1], .085, .06, .026);
      }
    }
    curveTube(b, 'Horn', [[0, -.08, .63], [0, -.18, .80], [0, -.26, .97]], 6, [.055, .034, .004], 7);
    curveTube(b, 'Horn', [[0, -.09, .40], [0, -.17, .56], [0, -.22, .72]], 6, [.042, .026, .004], 6);
    setMesh('Jaw', b);
  }

  // 双翼：高耸展开的破旧大翼，暖棕琥珀翼膜带内嵌纹理与细脉
  for (const [name, side] of [['WingL', 1], ['WingR', -1]]) {
    addNode(name, 'Body', { t: [side * .62, .78, .38] });
    const b = new MeshBuilder();
    const P = (x, y, z) => [side * x, y, z];
    const S = P(.02, 0, 0), E = P(.92, .92, -.20), W = P(1.42, 1.58, -.38);
    const tips = [P(2.86, 1.84, -.95), P(2.66, 1.30, -1.18), P(2.34, .72, -1.24), P(1.88, .20, -1.12), P(1.24, -.24, -.80), P(.48, -.10, -.42)];
    const ribs = tips.map((tip, idx) => sampleCurve([W, add(lerp3(W, tip, .5), P(0, .07 - idx * .015, 0)), tip], 9));
    const membraneUv = p => [p[0] * .44 + p[2] * .24, p[1] * .42 - p[2] * .16];
    // 翼膜：相邻指骨之间的细分曲面，带下垂、扇形内凹与破边
    const sags = [.08, .11, .13, .12, .09], scal = [.07, .10, .12, .11, .07], rows = 9, cols = 8;
    for (let k = 0; k < ribs.length - 1; k++) {
      const grid = [];
      for (let ru = 0; ru < rows; ru++) {
        const u = lerp(.03, 1, ru / (rows - 1));
        const A = ribs[k][Math.min(ribs[k].length - 1, Math.round(u * (ribs[k].length - 1)))];
        const B = ribs[k + 1][Math.min(ribs[k + 1].length - 1, Math.round(u * (ribs[k + 1].length - 1)))];
        const row = [];
        for (let cv = 0; cv < cols; cv++) {
          const v = cv / (cols - 1);
          let p = lerp3(A, B, v);
          p = add(p, [0, -sags[k] * Math.sin(Math.PI * v) * Math.sin(Math.PI * u), 0]);
          p = add(p, mul(sub(W, p), scal[k] * Math.sin(Math.PI * v) * u * u));
          // 翼膜轻微褶皱与后缘破损
          p = add(p, [0, .024 * Math.sin(v * Math.PI * 3 + k) * u, 0]);
          if (ru === rows - 1) p = add(p, [0, -.10 * Math.abs(Math.sin(v * Math.PI * 2 + k * .9)) * Math.sin(Math.PI * v), 0]);
          row.push(p);
        }
        grid.push(row);
      }
      b.addSurfaceGrid('Membrane', grid, { wrapJ: false, uvFn: membraneUv });
    }
    // 前缘肩膜：填补肩臂与内侧翼膜之间
    {
      const arm = sampleCurve([S, E, W], 11), inner = sampleCurve([S, P(.48, -.10, -.42), P(1.24, -.24, -.80), W], 11);
      const grid = arm.map((a, i) => Array.from({ length: 5 }, (_, c) => {
        const v = c / 4, p = lerp3(a, inner[i], v);
        return add(p, [0, -.05 * Math.sin(Math.PI * v) * Math.sin(Math.PI * i / 10), 0]);
      }));
      b.addSurfaceGrid('Membrane', grid, { wrapJ: false, uvFn: membraneUv });
    }
    // 翼骨：上臂、前臂、腕部与指骨
    curveTube(b, 'Scale', [S, E, W], 12, [.125, .10, .072], 11);
    ellipsoid(b, 'Scale', E, [.115, .115, .12], 10, 5);
    ellipsoid(b, 'Scale', W, [.10, .10, .11], 10, 5);
    ellipsoid(b, 'Plate', S, [.18, .19, .20], 12, 6);
    for (let k = 0; k < 4; k++) {
      curveTube(b, 'Horn', ribs[k], 10, [.055, .044, .034, .022, .012], 8);
      const tip = tips[k];
      curveTube(b, 'Claw', [tip, add(tip, P(.02, .14, -.04)), add(tip, P(.03, .28, -.10))], 4, [.044, .028, .004], 6, { capsStart: false, capsEnd: false });
      ellipsoid(b, 'Plate', lerp3(W, tip, .38), [.062, .062, .068], 8, 4);
      ellipsoid(b, 'Plate', lerp3(W, tip, .70), [.046, .046, .052], 8, 4);
    }
    // 翼膜细脉（沿指骨向膜面伸出的细支）
    for (let k = 0; k < 4; k++) {
      for (const v of [.32, .68]) {
        const start = lerp3(W, tips[k], .35);
        const end = lerp3(ribs[k][6], ribs[k + 1][6], v);
        curveTube(b, 'Vein', [start, lerp3(start, end, .5), end], 5, [.020, .013, .004], 5, { capsStart: false, capsEnd: false });
      }
    }
    // 拇指翼爪
    curveTube(b, 'Horn', [W, P(1.54, 1.84, -.08), P(1.62, 2.06, -.14)], 6, [.06, .044, .005], 8);
    // 翼肩鳞甲
    for (let k = 0; k < 2; k++) scalePlate(b, 'Plate', P(.10 + k * .12, .08 + k * .09, .02), norm([side * .2, .6, .8]), norm([side * .5, .8, .2]), .14, .10, .04);
    setMesh(name, b);
  }

  // 四肢：粗壮肩臂与有力后胯，四趾利爪
  for (const [name, side, hind] of [['LegFL', 1, false], ['LegFR', -1, false], ['LegHL', 1, true], ['LegHR', -1, true]]) {
    addNode(name, 'Body', { t: [side * (hind ? .78 : .74), 1.58 - bodyPivot[1], hind ? -.56 : .56], scale: [hind ? 1.18 : 1.12, .88, hind ? 1.18 : 1.12] });
    const b = new MeshBuilder();
    const controls = hind
      ? [[0, .28, 0], [side * .02, .06, .16], [side * .04, -.24, .30], [side * .02, -.56, .24], [0, -.84, .02], [-side * .02, -1.10, -.14], [0, -1.38, .02], [0, -1.56, .15]]
      : [[0, .26, 0], [0, .06, -.02], [side * .01, -.24, .04], [0, -.56, .12], [0, -.88, .08], [0, -1.18, 0], [0, -1.46, .06], [0, -1.56, .15]];
    const radii = hind
      ? [[.42, .42], [.40, .40], [.33, .35], [.28, .30], [.21, .23], [.17, .19], [.15, .17], [.18, .14]]
      : [[.34, .34], [.31, .32], [.26, .28], [.22, .24], [.18, .20], [.16, .18], [.15, .16], [.17, .14]];
    const pts = sampleCurve(controls, 14);
    tube(b, 'Scale', pts, t => {
      const f = t * (radii.length - 1), i = Math.min(radii.length - 2, Math.floor(f)), u = f - i;
      return [lerp(radii[i][0], radii[i + 1][0], u), lerp(radii[i][1], radii[i + 1][1], u)];
    }, 15, { capsStart: true, capsEnd: true });
    // 肌肉体块
    ellipsoid(b, 'Scale', hind ? [0, .02, .14] : [0, .04, .04], hind ? [.41, .46, .50] : [.34, .36, .38], 14, 7);
    ellipsoid(b, 'Scale', [0, -.58, hind ? .22 : .13], [hind ? .23 : .20, hind ? .25 : .22, hind ? .25 : .23], 12, 6);
    // 肘/膝后棘与关节甲片
    curveTube(b, 'Horn', hind ? [[0, -.66, .05], [0, -.62, -.22], [0, -.48, -.42]] : [[0, -.58, -.02], [0, -.56, -.22], [0, -.42, -.36]], 6, [.085, .062, .006], 8);
    ellipsoid(b, 'Plate', [0, hind ? -.55 : -.58, hind ? .22 : .13], [.23, .11, .25], 12, 6);
    // 腿侧鳞甲
    for (let k = 0; k < 4; k++) {
      const t = .20 + k * .19, p = pts[Math.round(t * (pts.length - 1))];
      const r = lerp(radii[2][0], radii[6][0], k / 3);
      scalePlate(b, k % 2 ? 'Plate' : 'ScaleLight', add(p, [side * r * .94, 0, .02]), [side * .95, .15, .1], [0, 0, 1], .095, .072, .026);
    }
    // 腿部熔岩裂口
    curveTube(b, 'Ember', [[side * .08, hind ? -.18 : -.22, hind ? .50 : .28], [side * .15, -.52, hind ? .46 : .27], [side * .10, -.86, hind ? .24 : .18]], 7, [.028, .022, .010], 6, { capsStart: false, capsEnd: false });
    // 足掌与四趾
    ellipsoid(b, 'Scale', [0, -1.57, hind ? .27 : .25], [.21, .11, .28], 12, 6);
    const toeAngles = [-.46, -.16, .16, .46];
    for (const ta of toeAngles) {
      const bx = Math.sin(ta) * .18, bz = .32;
      const len = hind ? .38 : .33;
      const base = [bx, -1.58, bz], mid = [bx * 1.25, -1.67, bz + len * .55], tip = [bx * 1.38, -1.70, bz + len * .96];
      curveTube(b, 'Scale', [base, mid, tip], 6, [.082, .064, .046], 7);
      ellipsoid(b, 'Plate', mid, [.066, .048, .07], 8, 4);
      const clawTip = [bx * 1.5, -1.77, bz + len * 1.62];
      curveTube(b, 'Claw', [tip, [tip[0] * 1.06, -1.72, tip[2] + .13], clawTip], 4, [.052, .036, .004], 6, { capsStart: false, capsEnd: false });
    }
    // 后脚跟距
    if (hind) curveTube(b, 'Horn', [[0, -1.34, -.04], [0, -1.42, -.26], [0, -1.46, -.46]], 6, [.075, .052, .005], 7);
    setMesh(name, b);
  }

  // 尾部五节
  prev = 'Body';
  const tails = [
    { t: [0, -.10, -1.42], rotX: -.15, len: .68, r0: .38, r1: .31 },
    { t: [0, 0, -.68], rotX: .14, len: .62, r0: .305, r1: .25 },
    { t: [0, 0, -.62], rotX: .24, len: .58, r0: .245, r1: .195 },
    { t: [0, 0, -.58], rotX: .30, len: .52, r0: .19, r1: .14 },
    { t: [0, 0, -.52], rotX: .28, len: .46, r0: .135, r1: .045 },
  ];
  tails.forEach((n, i) => {
    addNode(`Tail${i}`, prev, { t: n.t, r: qAxis('x', n.rotX) });
    const b = new MeshBuilder();
    const pts = [], radii = [];
    for (let k = 0; k <= 11; k++) {
      const t = k / 11, z = lerp(.06, -(n.len + .02), t);
      const r = lerp(n.r0 * 1.04, n.r1, t) * (1 + .03 * Math.sin(t * Math.PI));
      pts.push([0, 0, z]); radii.push([r, r]);
    }
    tube(b, 'Scale', pts, t => radii[Math.round(t * (radii.length - 1))], 16, { capsStart: true, capsEnd: true });
    // 尾背棘刺、尾侧骨板与腹侧余烬脉
    for (const zf of [.25, .58, .86]) {
      const z = -n.len * zf, r = lerp(n.r0, n.r1, zf) * .78;
      curveTube(b, 'Horn', [[0, r, z], [0, r + .14 - zf * .04, z - .11], [0, r + .24 - zf * .06, z - .26]], 6, [.062, .046, .020, .004], 8);
      ellipsoid(b, 'Plate', [0, r - .02, z], [.085, .05, .09], 8, 4);
      crystal(b, 'EmberHot', [0, r + .02, z + .03], [.020, .04, .028]);
    }
    for (let k = 0; k < 3; k++) {
      const t = .24 + k * .25, z = -n.len * t, r = lerp(n.r0, n.r1, t);
      for (const s of [-1, 1]) scalePlate(b, k % 2 ? 'Plate' : 'ScaleLight', [s * r * .95, .05, z], [s, .25, .05], [0, 0, -1], .095, .075, .026);
    }
    curveTube(b, 'Ember', [[0, -n.r0 * .86, -.02], [0, -lerp(n.r0, n.r1, .5) * .86, -n.len * .5], [0, -n.r1 * .86, -n.len + .02]], 6, [.026, .020, .008], 5, { capsStart: false, capsEnd: false });
    // 尾尖刃簇
    if (i === 4) {
      for (const [dx, dyv, dz] of [[0, .10, -.30], [.11, 0, -.24], [-.11, 0, -.24], [0, -.08, -.20]]) {
        curveTube(b, 'Horn', [[0, 0, -n.len * .62], [dx * .5, dyv * .5, -n.len * .95], [dx, dyv * 1.3, -n.len - dz]], 6, [.05, .032, .004], 7);
      }
      crystal(b, 'EmberHot', [0, 0, -n.len * .78], [.036, .045, .10]);
    }
    setMesh(`Tail${i}`, b);
    prev = `Tail${i}`;
  });

  // ---------- 动画 ----------
  const TAU = Math.PI * 2;
  const addAnimation = (name, duration, frames, channels) => {
    animations.push({ name, times: Array.from({ length: frames + 1 }, (_, i) => +(duration * i / frames).toFixed(5)), channels });
  };
  {
    const d = 4.2, channels = [
      { node: 'Body', path: 'translation', fn: t => [0, Math.sin(t / d * TAU) * .03, 0] },
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU) * .012) },
      { node: 'Jaw', path: 'rotation', fn: t => qAxis('x', Math.sin(t / (d / 2) * TAU) * .035) },
      { node: 'Head', path: 'rotation', fn: t => qEuler(Math.sin(t / d * TAU + .5) * .025, Math.sin(t / d * TAU) * .04, 0) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', Math.sin(t / d * TAU) * .035) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', -Math.sin(t / d * TAU) * .035) },
    ];
    for (let i = 0; i < 4; i++) channels.push({ node: `Neck${i}`, path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU + i * .35) * .022) });
    for (let i = 0; i < 5; i++) channels.push({ node: `Tail${i}`, path: 'rotation', fn: t => qAxis('y', Math.sin(t / d * TAU + i * .55) * .065) });
    addAnimation('Idle', d, 12, channels);
  }
  {
    const d = 1.3, channels = [
      { node: 'Body', path: 'translation', fn: t => [0, Math.sin(t / d * TAU) * .12 + .08, 0] },
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU) * .03) },
      { node: 'WingL', path: 'rotation', fn: t => qMul(qAxis('z', Math.sin(t / d * TAU) * .42 - .04), qAxis('y', .04)) },
      { node: 'WingR', path: 'rotation', fn: t => qMul(qAxis('z', -Math.sin(t / d * TAU) * .42 + .04), qAxis('y', -.04)) },
      { node: 'Jaw', path: 'rotation', fn: t => qAxis('x', .10 + Math.sin(t / d * TAU) * .04) },
      { node: 'Head', path: 'rotation', fn: t => qAxis('x', -.06 + Math.sin(t / d * TAU + .5) * .02) },
      { node: 'LegFL', path: 'rotation', fn: t => qAxis('x', .42 + Math.sin(t / d * TAU) * .05) },
      { node: 'LegFR', path: 'rotation', fn: t => qAxis('x', .42 + Math.sin(t / d * TAU + .3) * .05) },
      { node: 'LegHL', path: 'rotation', fn: t => qAxis('x', .30 + Math.sin(t / d * TAU) * .04) },
      { node: 'LegHR', path: 'rotation', fn: t => qAxis('x', .30 + Math.sin(t / d * TAU + .3) * .04) },
    ];
    for (let i = 0; i < 4; i++) channels.push({ node: `Neck${i}`, path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU + .7 + i * .25) * .025) });
    for (let i = 0; i < 5; i++) channels.push({ node: `Tail${i}`, path: 'rotation', fn: t => qMul(qAxis('y', Math.sin(t / d * TAU + i * .5) * .12), qAxis('x', .04)) });
    addAnimation('Move', d, 8, channels);
  }
  {
    const d = 1.6, channels = [
      { node: 'Body', path: 'translation', fn: t => [0, Math.sin(t / d * TAU * 2) * .035, 0] },
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU) * .018) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', -.10 + Math.sin(t / d * TAU) * .035) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', .10 - Math.sin(t / d * TAU) * .035) },
      { node: 'LegFL', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU) * .17) },
      { node: 'LegFR', path: 'rotation', fn: t => qAxis('x', -Math.sin(t / d * TAU) * .17) },
      { node: 'LegHL', path: 'rotation', fn: t => qAxis('x', -Math.sin(t / d * TAU) * .15) },
      { node: 'LegHR', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU) * .15) },
      { node: 'Head', path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU * 2) * .02) },
    ];
    for (let i = 0; i < 4; i++) channels.push({ node: `Neck${i}`, path: 'rotation', fn: t => qAxis('x', Math.sin(t / d * TAU * 2 + i * .2) * .022) });
    for (let i = 0; i < 5; i++) channels.push({ node: `Tail${i}`, path: 'rotation', fn: t => qAxis('y', Math.sin(t / d * TAU + i * .5) * .09) });
    addAnimation('Walk', d, 10, channels);
  }
  {
    const d = .95, p = t => Math.sin(Math.PI * Math.min(1, t / d));
    addAnimation('Attack', d, 8, [
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', .10 * p(t)) },
      { node: 'Body', path: 'translation', fn: t => [0, 0, .16 * p(t)] },
      { node: 'Neck0', path: 'rotation', fn: t => qAxis('x', .16 * p(t)) },
      { node: 'Neck1', path: 'rotation', fn: t => qAxis('x', .12 * p(t)) },
      { node: 'Neck2', path: 'rotation', fn: t => qAxis('x', .08 * p(t)) },
      { node: 'Head', path: 'rotation', fn: t => qAxis('x', .20 * p(t)) },
      { node: 'Jaw', path: 'rotation', fn: t => qAxis('x', .42 * p(t)) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', .50 * p(t)) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', -.50 * p(t)) },
      ...Array.from({ length: 5 }, (_, i) => ({ node: `Tail${i}`, path: 'rotation', fn: t => qAxis('y', Math.sin(t * 8 + i) * .06 * p(t)) })),
    ]);
  }
  {
    const d = .46, p = t => Math.sin(Math.PI * Math.min(1, t / d));
    addAnimation('Hit', d, 6, [
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', -.08 * p(t)) },
      { node: 'Body', path: 'translation', fn: t => [0, 0, -.12 * p(t)] },
      { node: 'Head', path: 'rotation', fn: t => qEuler(-.14 * p(t), .16 * p(t), 0) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', -.30 * p(t)) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', .30 * p(t)) },
      { node: 'Tail0', path: 'rotation', fn: t => qAxis('x', -.08 * p(t)) },
    ]);
  }
  {
    const d = 1.15, p = t => Math.sin(Math.PI * Math.min(1, t / d));
    addAnimation('Cast', d, 8, [
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', -.07 * p(t)) },
      { node: 'Neck0', path: 'rotation', fn: t => qAxis('x', -.16 * p(t)) },
      { node: 'Neck1', path: 'rotation', fn: t => qAxis('x', -.12 * p(t)) },
      { node: 'Neck3', path: 'rotation', fn: t => qAxis('x', -.08 * p(t)) },
      { node: 'Head', path: 'rotation', fn: t => qAxis('x', -.10 * p(t)) },
      { node: 'Jaw', path: 'rotation', fn: t => qAxis('x', .48 * p(t)) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', .58 * p(t)) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', -.58 * p(t)) },
      { node: 'Tail0', path: 'rotation', fn: t => qAxis('x', .08 * p(t)) },
    ]);
  }
  {
    const d = 1.35, e = t => 1 - Math.pow(1 - Math.min(1, t / d), 2);
    addAnimation('Death', d, 10, [
      { node: 'Body', path: 'rotation', fn: t => qAxis('x', .46 * e(t)) },
      { node: 'Body', path: 'translation', fn: t => [0, -.52 * e(t), -.18 * e(t)] },
      { node: 'Neck0', path: 'rotation', fn: t => qAxis('x', .55 * e(t)) },
      { node: 'Neck1', path: 'rotation', fn: t => qAxis('x', .35 * e(t)) },
      { node: 'Head', path: 'rotation', fn: t => qAxis('x', .35 * e(t)) },
      { node: 'Jaw', path: 'rotation', fn: t => qAxis('x', .24 * e(t)) },
      { node: 'WingL', path: 'rotation', fn: t => qAxis('z', -.70 * e(t)) },
      { node: 'WingR', path: 'rotation', fn: t => qAxis('z', .70 * e(t)) },
      { node: 'Tail0', path: 'rotation', fn: t => qAxis('x', -.26 * e(t)) },
      ...Array.from({ length: 5 }, (_, i) => ({ node: `Tail${i}`, path: 'rotation', fn: t => qAxis('y', .12 * e(t) * (i % 2 ? -1 : 1)) })),
    ]);
  }

  return { nodes, meshes, animations };
}

// ---------- 材质与 GLB 打包 ----------
const textureDir = path.join(here, 'dragon-textures');
const textureImages = ['scale-albedo.jpg', 'scale-normal.jpg', 'membrane-albedo.jpg'].map(f => fs.readFileSync(path.join(textureDir, f)));
const materials = {
  // glTF baseColorFactor 使用线性色值；鳞片与翼膜使用内嵌贴图，实体材质使用暖炭色避免纯黑塑料感。
  Scale: { baseColor: [.74, .70, .65, 1], roughness: .78, metallic: .06, albedo: 0, normal: 1, emissive: [.20, .072, .016], emissiveTexture: 0 },
  ScaleLight: { baseColor: [.11, .09, .066, 1], roughness: .60, metallic: .22 },
  Plate: { baseColor: [.068, .060, .048, 1], roughness: .52, metallic: .34 },
  Vein: { baseColor: [.12, .055, .025, 1], roughness: .72, metallic: .08, emissive: [.16, .045, .01] },
  Membrane: { baseColor: [.86, .76, .64, 1], roughness: .86, metallic: 0, doubleSided: true, albedo: 2, emissive: [.25, .10, .032], emissiveTexture: 2 },
  Horn: { baseColor: [.092, .072, .052, 1], roughness: .50, metallic: .28 },
  Claw: { baseColor: [.032, .027, .022, 1], roughness: .46, metallic: .20 },
  Tooth: { baseColor: [.33, .28, .19, 1], roughness: .62, metallic: .04 },
  Mouth: { baseColor: [.13, .022, .018, 1], roughness: .58, metallic: 0 },
  Socket: { baseColor: [.008, .007, .006, 1], roughness: .85, metallic: 0 },
  Ember: { baseColor: [.45, .075, .012, 1], roughness: .45, metallic: 0, emissive: [1, .22, .025] },
  EmberHot: { baseColor: [.85, .30, .045, 1], roughness: .40, metallic: 0, emissive: [1, .40, .06] },
  Eye: { baseColor: [.62, .20, .035, 1], roughness: .25, metallic: 0, emissive: [.95, .28, .03] },
};
const materialNames = Object.keys(materials);

function packGlb(model) {
  const { nodes, meshes, animations } = model;
  const nodeIndex = new Map(nodes.map((n, i) => [n.name, i]));
  const gltf = {
    asset: { version: '2.0', generator: 'build-rift-dragon.mjs' },
    scene: 0, scenes: [{ name: 'Scene', nodes: [0] }],
    nodes: [], meshes: [], materials: [], images: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }], animations: [],
  };
  const chunks = [];
  let byteLength = 0;
  const pushView = (typedArray, target) => {
    const bytes = Buffer.from(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
    const pad = (4 - (byteLength % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); byteLength += pad; }
    const view = { buffer: 0, byteOffset: byteLength, byteLength: bytes.byteLength };
    if (target) view.target = target;
    chunks.push(bytes); byteLength += bytes.byteLength;
    gltf.bufferViews.push(view);
    return gltf.bufferViews.length - 1;
  };
  const pushAccessor = (typedArray, type, extra = {}) => {
    const view = pushView(typedArray, extra.target);
    const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    const count = extra.count ?? typedArray.length / components;
    const acc = { bufferView: view, componentType: extra.componentType ?? 5126, count, type };
    if (extra.min) { acc.min = extra.min; acc.max = extra.max; }
    gltf.accessors.push(acc);
    return gltf.accessors.length - 1;
  };
  for (const imageBytes of textureImages) {
    gltf.images.push({ bufferView: pushView(imageBytes), mimeType: 'image/jpeg' });
  }
  gltf.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }];
  gltf.textures = textureImages.map((_, i) => ({ source: i, sampler: 0 }));
  for (const name of materialNames) {
    const m = materials[name];
    const mat = { name, pbrMetallicRoughness: { baseColorFactor: m.baseColor, metallicFactor: m.metallic, roughnessFactor: m.roughness } };
    if (m.albedo !== undefined) mat.pbrMetallicRoughness.baseColorTexture = { index: m.albedo };
    if (m.normal !== undefined) mat.normalTexture = { index: m.normal, scale: 1.0 };
    if (m.emissive) mat.emissiveFactor = m.emissive;
    if (m.emissiveTexture !== undefined) mat.emissiveTexture = { index: m.emissiveTexture };
    if (m.doubleSided) mat.doubleSided = true;
    gltf.materials.push(mat);
  }
  for (const node of nodes) {
    const out = { name: node.name, translation: node.translation, rotation: node.rotation };
    if (node.scale) out.scale = node.scale;
    if (node.children) out.children = node.children;
    const builder = meshes.get(node.name);
    if (builder) {
      const mesh = { name: `${node.name}Mesh`, primitives: [] };
      for (const part of builder.parts.values()) {
        if (!part.count) continue;
        const pos = new Float32Array(part.pos), normals = new Float32Array(part.norm);
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], pos[i + k]); max[k] = Math.max(max[k], pos[i + k]);
        }
        const posAcc = pushAccessor(pos, 'VEC3', { target: 34962, min, max });
        const normAcc = pushAccessor(normals, 'VEC3', { target: 34962 });
        let idxAcc;
        if (part.count <= 65535) {
          idxAcc = pushAccessor(new Uint16Array(part.idx), 'SCALAR', { target: 34963, componentType: 5123 });
        } else {
          idxAcc = pushAccessor(new Uint32Array(part.idx), 'SCALAR', { target: 34963, componentType: 5125 });
        }
        const matDef = materials[part.mat];
        const attributes = { POSITION: posAcc, NORMAL: normAcc };
        if (matDef.albedo !== undefined || matDef.normal !== undefined) {
          attributes.TEXCOORD_0 = pushAccessor(new Float32Array(part.uv), 'VEC2', { target: 34962 });
        }
        mesh.primitives.push({ attributes, indices: idxAcc, material: materialNames.indexOf(part.mat), mode: 4 });
      }
      gltf.meshes.push(mesh);
      out.mesh = gltf.meshes.length - 1;
    }
    gltf.nodes.push(out);
  }
  for (const anim of animations) {
    const timeAcc = pushAccessor(new Float32Array(anim.times), 'SCALAR', { min: [0], max: [anim.times[anim.times.length - 1]] });
    const samplers = [], channels = [];
    for (const ch of anim.channels) {
      const idx = nodeIndex.get(ch.node);
      if (idx === undefined) throw new Error(`动画节点不存在：${ch.node}`);
      const base = nodes[idx], baseQ = base.rotation, baseT = base.translation;
      const out = [];
      for (const t of anim.times) {
        if (ch.path === 'rotation') out.push(...qNorm(qMul(baseQ, ch.fn(t))));
        else { const d = ch.fn(t); out.push(baseT[0] + d[0], baseT[1] + d[1], baseT[2] + d[2]); }
      }
      const outAcc = pushAccessor(new Float32Array(out), ch.path === 'rotation' ? 'VEC4' : 'VEC3');
      samplers.push({ input: timeAcc, output: outAcc, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: idx, path: ch.path } });
    }
    gltf.animations.push({ name: anim.name, samplers, channels });
  }
  gltf.buffers[0].byteLength = byteLength;
  const bin = Buffer.concat(chunks);
  const jsonBytes = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonBytes.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);
  const binPad = (4 - (bin.length % 4)) % 4;
  const binChunk = Buffer.concat([bin, Buffer.alloc(binPad)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546C67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(jsonChunk.length, 0); jh.writeUInt32LE(0x4E4F534A, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(binChunk.length, 0); bh.writeUInt32LE(0x004E4942, 4);
  return Buffer.concat([header, jh, jsonChunk, bh, binChunk]);
}

const generatorSha = createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex');
const results = [];
for (const [variant, file, id] of [['ancient', 'monster_ancientDragon.glb', 'ancientDragon'], ['young', 'monster_dragonYoung.glb', 'dragonYoung']]) {
  let bytes = packGlb(buildDragon(variant));
  const doc = await io.readBinary(bytes);
  await doc.transform(prune(), dedup(), quantize({ quantizePosition: 14, quantizeNormal: 10, quantizeTexcoord: 12 }));
  bytes = Buffer.from(await io.writeBinary(doc));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, file), bytes);
  const jsonLen = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLen).toString('utf8'));
  let triangles = 0, vertices = 0;
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    triangles += json.accessors[p.indices].count / 3;
    vertices += json.accessors[p.attributes.POSITION].count;
  }
  triangles = Math.round(triangles);
  results.push({ variant, file, id, bytes, json, triangles });
  console.log(`${file}  ${(bytes.length / 1024).toFixed(1)} KB  nodes=${json.nodes.length}  vertices=${vertices}  triangles=${triangles}  animations=${json.animations.map(a => a.name).join(',')}`);
}
// 同步怪物清单中两套古龙的生成信息，便于资源测试核对来源与体积。
const manifestFile = path.join(outDir, 'creatures-manifest.json');
if (fs.existsSync(manifestFile)) {
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  for (const { variant, file, id, bytes, json, triangles } of results) {
    const entry = manifest.assets.find(asset => asset.id === id);
    if (!entry) continue;
    Object.assign(entry, {
      id, output: file, origin: 'generated', generator: 'tools/models/build-rift-dragon.mjs',
      generatorSha256: generatorSha, license: 'CC0-1.0',
      clips: json.animations.map(a => a.name),
      triangles, bytes: bytes.length, nodes: json.nodes.length, materials: json.materials.length,
      height: variant === 'young' ? 3.76 : 4.32,
    });
    delete entry.input; delete entry.inputSha256; delete entry.source; delete entry.sourceSha256; delete entry.skin;
  }
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
}