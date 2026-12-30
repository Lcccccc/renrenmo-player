// 从游戏实际使用的 GLB 离线拍摄头像；只在模型、材质或取景变更时运行。
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { PORTRAIT_SETTINGS, PORTRAIT_SIZE, RENDER_SIZE, IDLE_TIME, WEBP_QUALITY } from './portrait-settings.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../..');
const client = path.join(repo, 'packages/client');
const { values } = parseArgs({ options: { chromium: { type: 'string' }, output: { type: 'string' } } });
const output = values.output ? path.resolve(values.output) : path.join(client, 'src/assets/monster-portraits');
// Vite 复用客户端已经安装的版本，保证材质源码与游戏使用同一套转换规则。
const requireClient = createRequire(path.join(client, 'package.json'));
const vite = await import(pathToFileURL(requireClient.resolve('vite')).href);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const inputs = [
  'tools/models/package.json',
  'tools/models/build-portraits.mjs', 'tools/models/portrait-settings.mjs', 'tools/models/portrait-scene.ts',
  'packages/client/src/creatureMaterials.ts', 'packages/client/src/daylight.ts',
  'packages/client/src/creatureLooks.ts', 'packages/client/src/creatureLooks.json',
];
const sourceFiles = await Promise.all(inputs.map(async file => ({ file, sha256: sha256(await fs.readFile(path.join(repo, file))) })));
// 先把头像页打包成单个静态脚本，再由轻量 HTTP 服务提供模型文件，避免开发服务器的依赖扫描与文件监听拖慢离线渲染。
const buildDir = path.join(repo, 'test', `portrait-build-${process.pid}`);
await fs.rm(buildDir, { recursive: true, force: true });
await vite.build({
  configFile: false, root: repo, publicDir: false, logLevel: 'error',
  resolve: { alias: [
    { find: 'three/addons', replacement: path.join(here, 'node_modules/three/examples/jsm') },
    { find: /^three$/, replacement: path.join(here, 'node_modules/three/build/three.module.js') },
  ] },
  build: {
    outDir: buildDir, emptyOutDir: true, minify: false, target: 'es2022',
    lib: { entry: path.join(here, 'portrait-scene.ts'), formats: ['es'], fileName: () => 'portraits.js' },
    rollupOptions: { output: { entryFileNames: 'portraits.js', inlineDynamicImports: true } },
  },
});
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (pathname === '/__portraits') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><meta charset="utf-8"><script type="module" src="/portraits.js"></script>');
      return;
    }
    let file;
    if (pathname === '/portraits.js') file = path.join(buildDir, 'portraits.js');
    else if (/^\/packages\/client\/public\/models\/[A-Za-z0-9_.-]+\.glb$/.test(pathname)) file = path.join(repo, pathname);
    if (!file) { res.writeHead(404); res.end(); return; }
    const body = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': pathname.endsWith('.js') ? 'text/javascript' : 'model/gltf-binary' });
    res.end(body);
  } catch {
    res.writeHead(500); res.end();
  }
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let chrome;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const executable = values.chromium ?? process.env.CHROMIUM_PATH;
  if (!executable) throw new Error('请通过 --chromium 或 CHROMIUM_PATH 指定 Chrome/Chromium 可执行文件');
  const profile = path.join(os.tmpdir(), `portrait-chrome-${process.pid}`);
  await fs.rm(profile, { recursive: true, force: true });
  const port = 9400 + process.pid % 400;
  chrome = spawn(executable, [
    '--headless=new', '--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--no-sandbox', '--hide-scrollbars', '--no-first-run', '--disable-extensions', '--mute-audio',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 120 && !target; i++) {
    try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); target = list.find(t => t.type === 'page'); } catch {}
    if (!target) await sleep(250);
  }
  if (!target) throw new Error('Chrome 远程调试端口未就绪');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let nextId = 1;
  const pending = new Map(), errors = [];
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text ?? '页面异常');
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
  };
  const send = (method, params = {}) => new Promise(resolve => {
    const id = nextId++; pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  const cleanup = async () => {
    try { ws.close(); } catch {}
    try { chrome?.kill(); } catch {}
    await fs.rm(profile, { recursive: true, force: true }).catch(() => {});
  };
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/__portraits` });
  let ready = false;
  for (let i = 0; i < 720 && !ready; i++) {
    if (errors.length) throw new Error(errors.join('\n'));
    try { ready = await evaluate(`typeof window.renderMonsterPortrait === 'function'`); } catch {}
    if (!ready) await sleep(250);
  }
  if (!ready) throw new Error('头像页面加载超时');
  const assets = [], images = new Map();
  const looks = JSON.parse(await fs.readFile(path.join(client, 'src/creatureLooks.json'), 'utf8'));
  for (const kind of Object.keys(PORTRAIT_SETTINGS)) for (const look of looks[kind]) {
    const id = look === looks[kind][0] ? kind : `${kind}-${look.level}`;
    const source = `packages/client/public/models/monster_${look.model ?? kind}.glb`;
    const result = await evaluate(`window.renderMonsterPortrait(${JSON.stringify(kind)}, ${look.level})`);
    const image = await sharp(Buffer.from(result.image.split(',')[1], 'base64')).resize(PORTRAIT_SIZE, PORTRAIT_SIZE)
      .webp({ quality: WEBP_QUALITY, alphaQuality: 100, effort: 6 }).toBuffer();
    if (errors.length) throw new Error(errors.join('\n'));
    const file = `${id}.webp`;
    images.set(file, image);
    assets.push({ kind, level: look.level, file, source, sourceSha256: sha256(await fs.readFile(path.join(repo, source))),
      sha256: sha256(image), bytes: image.length, width: PORTRAIT_SIZE, height: PORTRAIT_SIZE, frame: result.frame });
    console.log(`${id}: ${(image.length / 1024).toFixed(1)} KiB`);
  }
  const total = assets.reduce((sum, asset) => sum + asset.bytes, 0);
  if (assets.some(asset => asset.bytes > 32 * 1024) || total > 512 * 1024) throw new Error('头像资源超过每张 32 KiB 或合计 512 KiB 预算');
  // 全部拍摄成功才写出，缺少模型时不留下半套新头像。
  await fs.mkdir(output, { recursive: true });
  for (const [file, image] of images) await fs.writeFile(path.join(output, file), image);
  await fs.writeFile(path.join(output, 'manifest.json'), JSON.stringify({ license: 'CC0-1.0',
    renderSize: RENDER_SIZE, idleTime: IDLE_TIME, quality: WEBP_QUALITY, sourceFiles, assets }, null, 2) + '\n');
  console.log(`${assets.length} 种怪物外观的头像合计 ${(total / 1024).toFixed(1)} KiB，输出到 ${output}`);
  await cleanup();
} finally {
  if (chrome) { try { chrome.kill(); } catch {} }
  await new Promise(resolve => server.close(resolve));
  await fs.rm(buildDir, { recursive: true, force: true }).catch(() => {});
}
