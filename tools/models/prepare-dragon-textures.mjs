// 把巨龙材质源图整理为游戏 GLB 内嵌的 512 贴图（鳞片反照率/法线、翼膜反照率）。
// 源图由 tools/models/dragon-textures/*-source.png 保存，可替换后用本脚本重新生成。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'dragon-textures');
const SIZE = 512;

async function albedo(src, dest, quality = 78, graphite = false) {
  if (!graphite) {
    await sharp(path.join(dir, src)).resize(SIZE, SIZE, { fit: 'cover' }).jpeg({ quality, chromaSubsampling: '4:2:0' }).toFile(path.join(dir, dest));
    return;
  }
  const { data } = await sharp(path.join(dir, src)).resize(SIZE, SIZE, { fit: 'cover' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = .2126 * r + .7152 * g + .0722 * b;
    // 保留熔岩裂隙的暖橙像素，其余鳞片压成概念图那种冷炭黑
    const ember = Math.max(0, Math.min(1, (r - g - 26) / 34)) * Math.max(0, Math.min(1, (r - 95) / 50));
    const k = 1 - ember;
    const mix = (c, t) => c * (1 - k * .72) + t * (k * .72);
    out[i] = Math.min(255, Math.round(mix(r, l * .78) * (1 - k * .14)));
    out[i + 1] = Math.min(255, Math.round(mix(g, l * .80) * (1 - k * .14)));
    out[i + 2] = Math.min(255, Math.round(mix(b, l * .92) * (1 - k * .14)));
  }
  await sharp(out, { raw: { width: SIZE, height: SIZE, channels: 3 } }).jpeg({ quality, chromaSubsampling: '4:2:0' }).toFile(path.join(dir, dest));
}

async function normalMap(src, dest) {
  const { data, info } = await sharp(path.join(dir, src))
    .resize(SIZE, SIZE, { fit: 'cover' })
    .greyscale()
    .blur(0.8)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width, h = info.height, out = Buffer.alloc(w * h * 3);
  const height = (x, y) => data[((y + h) % h) * w + ((x + w) % w)] / 255;
  const strength = 4.2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (height(x + 1, y - 1) + 2 * height(x + 1, y) + height(x + 1, y + 1)) - (height(x - 1, y - 1) + 2 * height(x - 1, y) + height(x - 1, y + 1));
    const dy = (height(x - 1, y + 1) + 2 * height(x, y + 1) + height(x + 1, y + 1)) - (height(x - 1, y - 1) + 2 * height(x, y - 1) + height(x + 1, y - 1));
    let nx = -dx * strength, ny = -dy * strength, nz = 1;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
    const o = (y * w + x) * 3;
    out[o] = Math.round((nx * .5 + .5) * 255);
    out[o + 1] = Math.round((ny * .5 + .5) * 255);
    out[o + 2] = Math.round((nz * .5 + .5) * 255);
  }
  await sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 82 }).toFile(path.join(dir, dest));
}

await albedo('scale-source.png', 'scale-albedo.jpg', 80, true);
await normalMap('scale-source.png', 'scale-normal.jpg');
await albedo('membrane-source.png', 'membrane-albedo.jpg', 76);
for (const f of ['scale-albedo.jpg', 'scale-normal.jpg', 'membrane-albedo.jpg']) {
  console.log(f, fs.statSync(path.join(dir, f)).size, 'bytes');
}