/**
 * 浏览器端到端冒烟（需先 `npm run build && npm run preview`，并安装 playwright-core + Chromium）。
 * 运行：npm run smoke
 *
 * 覆盖：首屏 IndexedDB 恢复/样本生成 → 自动 FFT+5×5 流程命中 (37,-23)
 *      → 画布键盘整数微调 → 三种预览切换 → 5×5 迷你热图点选
 *      → 导出瞬间快照 + 导出中继续拖动 → 下载 PNG/JSON
 *      → 用核心合成逻辑在 Node 侧独立重读下载的 PNG 逐像素核对原点与像素
 *      → 刷新后工程（导出历史/拖动位置/热图候选）从 IndexedDB 恢复。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { getSamplePair } from '../src/core/samples';
import { composeUnion, compareRgba } from '../src/core/compose';

// pngjs v7 为 CJS 命名导出 { PNG }，PNG 类上挂静态 sync.read/write。
const require = createRequire(import.meta.url);
const { PNG } = require('pngjs') as { PNG: typeof import('pngjs').PNG };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ART = '/tmp/stitch-smoke';
fs.mkdirSync(ART, { recursive: true });

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:4173';
const CHROME = process.env.CHROME_BIN ?? '/home/node/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const LIB_PATH = '/tmp/chromeroot/usr/lib/x86_64-linux-gnu:/tmp/chromeroot/lib/x86_64-linux-gnu';

const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failures.push(`${name} ${detail}`);
    console.error(`  ✗ ${name} ${detail}`);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  process.env.LD_LIBRARY_PATH = LIB_PATH + (process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : '');
  const browser = await chromium.launch({
    executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
    headless: true,
    // 本容器内 Chromium 131 的 new headless 启动即 core dump（crashpad 环境问题）；
    // old headless 可稳定运行 CDP/截图/下载，功能验证不受影响。
    args: [
      '--headless=old',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--no-first-run',
      '--disable-extensions',
      '--disable-crash-reporter',
      '--disable-breakpad',
    ],
    env: { ...process.env, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? LIB_PATH },
  });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 }, acceptDownloads: true });
  const page = await context.newPage();

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  const downloads: { filename: string; path: string }[] = [];
  page.on('download', async (d) => {
    const p = path.join(ART, d.suggestedFilename());
    await d.saveAs(p);
    downloads.push({ filename: d.suggestedFilename(), path: p });
  });

  console.log(`\n[1] 打开 ${BASE}`);
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });

  // 启动屏消失，自动对齐流程完成（持久状态为空时首跑会自动执行）。
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  console.log('[2] 等待自动对齐（FFT 全范围 + 5×5 直接复核）…');
  await page
    .locator('.status-box.done')
    .filter({ hasText: '5×5 直接裁决 (37,-23)' })
    .first()
    .waitFor({ state: 'visible', timeout: 60000 });
  await sleep(500);

  const readout = () => page.locator('.offset-readout').innerText();
  const ro1 = await readout();
  check('首屏自动裁决命中真值 (37,-23)', ro1.includes('dx +37') && ro1.includes('dy -23'), ro1.replace(/\s+/g, ' ').trim());
  await page.screenshot({ path: path.join(ART, '01-auto-aligned.png') });

  // 诊断面板展示 FFT 长度 1024 与驻留数组（数组表在折叠 details 内，用 textContent 取隐藏文本）。
  const diagText = await page.locator('.right-panel').textContent() ?? '';
  check('诊断展示 FFT 准备长度 1024×1024', diagText.includes('Lx=1024 × Ly=1024'));
  check('诊断列出驻留数组清单', diagText.includes('A.pad.re') && diagText.includes('驻留数组'));
  check('诊断展示实际像素对求值', /实际直接求值像素对/.test(diagText));

  console.log('[3] 画布键盘整数微调（37 → 40 → 37）');
  await page.locator('.stage-canvas').click();
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ArrowRight');
    await sleep(90);
  }
  const ro2 = await readout();
  check('右移 3 次为整数 dx=40', ro2.includes('dx +40'), ro2.replace(/\s+/g, ' ').trim());
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('ArrowLeft');
    await sleep(90);
  }
  const ro3 = await readout();
  check('左移 3 次回到 dx=37', ro3.includes('dx +37'), ro3.replace(/\s+/g, ' ').trim());

  console.log('[4] 预览模式切换');
  await page.getByRole('tab', { name: '差值' }).click();
  await sleep(350);
  await page.screenshot({ path: path.join(ART, '02-difference.png') });
  const diffActive = await page.getByRole('tab', { name: '差值' }).getAttribute('aria-selected');
  check('差值模式激活', diffActive === 'true');
  await page.getByRole('tab', { name: '闪烁对比' }).click();
  await sleep(750);
  await page.screenshot({ path: path.join(ART, '03-flicker.png') });
  await page.getByRole('tab', { name: '重叠平均' }).click();
  await sleep(300);

  console.log('[5] 点击 5×5 窄窗最佳格（第 13 格 = 名次 0）');
  await page.locator('.mini-cell').nth(12).click();
  await sleep(200);
  const ro4 = await readout();
  check('窄窗点选把画布移到 (37,-23)', ro4.includes('dx +37') && ro4.includes('dy -23'), ro4.replace(/\s+/g, ' ').trim());

  console.log('[6] 导出：点击瞬间快照 (37,-23)，导出中继续按右方向键 → (38)');
  const exportBtn = page.getByRole('button', { name: /导出 PNG 与 JSON/ });
  await exportBtn.waitFor({ state: 'visible' });
  await exportBtn.click();
  // 导出开始后立即把焦点放回画布并右移 1 像素，验证导出快照不受拖动影响。
  await page.locator('.stage-canvas').focus();
  await page.keyboard.press('ArrowRight');
  await sleep(100);

  await page.locator('.export-record .verify-ok').first().waitFor({ state: 'visible', timeout: 60000 });
  const ro5 = await readout();
  check('导出期间拖动生效且未被导出流程覆盖（UI 为 dx=38）', ro5.includes('dx +38'), ro5.replace(/\s+/g, ' ').trim());

  // 等待两个下载落盘。
  for (let i = 0; i < 60 && downloads.length < 2; i++) await sleep(250);
  check('浏览器触发 2 个下载（PNG + JSON）', downloads.length === 2, `实际 ${downloads.length}`);
  const pngDl = downloads.find((d) => d.filename.endsWith('.png'));
  const jsonDl = downloads.find((d) => d.filename.endsWith('.json'));
  check('下载文件包含 PNG', !!pngDl, pngDl?.filename ?? '');
  check('下载文件包含 JSON', !!jsonDl, jsonDl?.filename ?? '');

  // 应用内重读校验报告。
  const recText = await page.locator('.export-record').first().innerText();
  check('应用内重读成品 PNG 全像素一致', /重读 [\d,]+ px 一致/.test(recText), recText.replace(/\s+/g, ' ').slice(0, 160));

  console.log('[7] Node 侧独立重读下载的 PNG，与核心合成结果逐像素核对');
  if (pngDl) {
    const decoded = PNG.sync.read(fs.readFileSync(pngDl.path));
    const pair = getSamplePair('texture-main');
    const expected = composeUnion(pair.a.image, pair.b.image, 37, -23);
    check('导出 PNG 尺寸 = 并集包围盒 460×343', decoded.width === 460 && decoded.height === 343, `${decoded.width}×${decoded.height}`);
    const actual: { width: number; height: number; data: Uint8ClampedArray } = {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
    };
    const diff = compareRgba(expected.image, actual);
    check('浏览器 Canvas 导出 PNG 与规则合成 157,820 像素 RGBA 完全一致', diff.ok, diff.firstMismatch ? JSON.stringify(diff.firstMismatch) : `mismatches=${diff.mismatches}`);
    // 原点旁的透明空洞角点。
    const cornerAlpha = decoded.data[(5 * decoded.width + 5) * 4 + 3];
    check('并集左上角空洞保留 alpha=0', cornerAlpha === 0, `alpha=${cornerAlpha}`);
    fs.copyFileSync(pngDl.path, path.join(ART, 'exported.png'));
  }

  if (jsonDl) {
    const manifest = JSON.parse(fs.readFileSync(jsonDl.path, 'utf8'));
    check('JSON 世界原点 worldOrigin=(0,-23)', manifest.worldOrigin?.x === 0 && manifest.worldOrigin?.y === -23, JSON.stringify(manifest.worldOrigin));
    check('JSON 偏移 offset=(37,-23)（导出快照，不含导出后的 +1 拖动）', manifest.offset?.dx === 37 && manifest.offset?.dy === -23, JSON.stringify(manifest.offset));
    check('JSON 含两源图像身份 SHA-256', /^[0-9a-f]{64}$/.test(manifest.sources.A.fingerprint) && /^[0-9a-f]{64}$/.test(manifest.sources.B.fingerprint));
    check('JSON 记录灰度口径与合成规则', manifest.grayscale?.formula === 'round((R+G+B)/3)' && /round\(\(A\+B\)\/2\)/.test(manifest.compositionRule));
    check('JSON 含导出重读校验结果', manifest.exportVerify?.ok === true && manifest.exportVerify?.checkedPixels === 460 * 343);
    fs.copyFileSync(jsonDl.path, path.join(ART, 'manifest.json'));
  }

  console.log('[8] 刷新页面，验证 IndexedDB 恢复（工程/历史/拖动位置/热图）');
  await page.locator('.save-state').innerText().catch(() => '');
  await page.waitForFunction(() => document.body.innerText.includes('已落盘 IndexedDB'), { timeout: 8000 }).catch(() => undefined);
  await sleep(1200);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  await page.locator('.export-record').first().waitFor({ state: 'visible', timeout: 15000 });
  await sleep(600);
  const ro6 = await readout();
  check('刷新后恢复导出期间拖动的位置 dx=38', ro6.includes('dx +38'), ro6.replace(/\s+/g, ' ').trim());
  const histCount = await page.locator('.export-record').count();
  check('刷新后导出历史从 IndexedDB 恢复', histCount >= 1, `records=${histCount}`);
  const heatW = await page.locator('.heatmap-canvas').first().evaluate((c) => (c as HTMLCanvasElement).width).catch(() => 0);
  check('刷新后候选热图恢复（画布 backing 宽 > 1000）', heatW > 1000, `width=${heatW}`);
  await page.screenshot({ path: path.join(ART, '04-reloaded.png') });

  console.log('[9] 页面错误检查');
  check('无未捕获 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
  const realConsoleErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('无 console error（忽略 favicon）', realConsoleErrors.length === 0, realConsoleErrors.slice(0, 3).join(' | '));

  await browser.close();

  console.log(`\n产物目录：${ART}`);
  if (failures.length) {
    console.error(`\nSMOKE FAILED: ${failures.length} 项`);
    for (const f of failures) console.error(' - ' + f);
    process.exit(1);
  }
  console.log('\nSMOKE ALL PASSED');
}

main().catch((e) => {
  console.error('SMOKE HARNESS ERROR', e);
  process.exit(2);
});
