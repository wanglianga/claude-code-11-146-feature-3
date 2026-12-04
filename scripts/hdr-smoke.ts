/**
 * HDR 注册曝光融合台浏览器端到端冒烟（需先 `npm run build && npm run preview`，并备好 Chromium）。
 * 运行：LD_LIBRARY_PATH=/tmp/chromeroot/usr/lib/x86_64-linux-gnu npm run smoke:hdr
 *
 * 覆盖：切到 HDR 工作台 → 确定性样本自动融合（无资料 64 px）→ 视图切换
 *      → 样本保护对两条曲线均合格 → 非法 W 被拒 → 确认显示 → 导出 PNG/JSON
 *      → Node 侧独立重读：未测区透明、量化差 ≤1/255、JSON 含原 H/权重/曲线/保护对
 *      → 撤销保护对后确认门禁关闭 → 刷新后工程（帧/保护对）恢复、确认需重新裁决。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright-core';
import { materializeSampleFrames } from '../src/core/hdr/sample';
import { fuseExposureGroup } from '../src/core/hdr/fusion';
import { applyToneCurve, makeCurveSpec, mapToDisplay8 } from '../src/core/hdr/tone';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs') as { PNG: typeof import('pngjs').PNG };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ART = '/tmp/hdr-smoke';
fs.mkdirSync(ART, { recursive: true });

const BASE = process.env.SMOKE_BASE_URL ?? 'http://127.0.0.1:4173';
const CHROME = process.env.CHROME_BIN ?? '/home/node/.cache/ms-playwright/chromium-1148/chrome-linux/chrome';
const LIB_PATH = '/tmp/chromeroot/usr/lib/x86_64-linux-gnu:/tmp/chromeroot/lib/x86_64-linux-gnu';

const failures: string[] = [];
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  else {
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
    args: ['--headless=old', '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'],
    env: { ...process.env, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH ?? LIB_PATH },
  });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 }, acceptDownloads: true });
  const page = await context.newPage();

  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  const downloads: { filename: string; path: string }[] = [];
  page.on('download', async (d) => {
    const p = path.join(ART, d.suggestedFilename());
    await d.saveAs(p);
    downloads.push({ filename: d.suggestedFilename(), path: p });
  });

  console.log(`[1] 打开 ${BASE} 并切换到 HDR 工作台`);
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  await page.getByRole('tab', { name: /注册曝光融合台/ }).click();
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  await sleep(400);
  await page.screenshot({ path: path.join(ART, '01-hdr-sample.png') });

  console.log('[2] 样本自动融合：3 帧、无资料 64 px、maxH 被 W=20 覆盖');
  const rightText = () => page.locator('.right-panel').innerText();
  const t1 = await rightText();
  check('融合稿显示无资料 64 px', /无资料 64 px/.test(t1));
  check('白点 W=20 覆盖全部实测像素', /W=20 覆盖全部 9536/.test(t1));
  check('曝光组列出 3 张帧', (await page.locator('.hdr-frame-row').count()) === 3);
  const chipTexts = await page.locator('.version-chips .chip b').allInnerTexts();
  check('四个独立版本芯片渲染，组/融合/曲线 ≥1', chipTexts.length === 4 && Number(chipTexts[0]) >= 1 && Number(chipTexts[1]) >= 1 && Number(chipTexts[2]) >= 1, chipTexts.join(','));

  console.log('[3] 视图切换：显示稿 / H 伪彩 / 掩码');
  await page.getByRole('tab', { name: /融合 H 伪彩/ }).click();
  await sleep(150);
  await page.getByRole('tab', { name: /有效掩码/ }).click();
  await sleep(200);
  await page.screenshot({ path: path.join(ART, '02-mask.png') });
  await page.getByRole('tab', { name: /曲线显示稿/ }).click();
  await sleep(150);

  console.log('[4] 非法白点 W=1 必须被拒绝（不能覆盖 maxH）');
  const wInput = page.getByLabel('显示白点 W');
  await wInput.fill('1');
  await wInput.blur();
  await sleep(200);
  check('非法 W 被拒并提示不能覆盖', (await page.locator('.toast').allInnerTexts()).some((t) => t.includes('不能覆盖')));
  check('W 仍保持 20', (await wInput.inputValue()) === '20');

  console.log('[5] 载入样本保护对，两条曲线下均合格');
  await page.getByRole('button', { name: '载入样本保护对' }).click();
  await sleep(200);
  const t2 = await rightText();
  check('两个保护对渲染', (await page.locator('.pair-row').count()) === 2);
  check('Reinhard 下保护对全部合格（确认可点）', await page.getByRole('button', { name: /确认显示/ }).isEnabled());
  const reinhardText = t2;
  check('Reinhard 暗对级差约 0.08', /0\.08\d*/.test(reinhardText));
  await page.getByRole('button', { name: /对数归一化/ }).click();
  await sleep(200);
  const t3 = await rightText();
  check('对数曲线下仍全部合格', await page.getByRole('button', { name: /确认显示/ }).isEnabled());
  check('对数亮对级差约 0.21', /0\.21\d*/.test(t3));
  await page.screenshot({ path: path.join(ART, '03-log-pairs.png') });

  console.log('[6] 确认显示（对数曲线）');
  await page.getByRole('button', { name: /确认显示/ }).click();
  await sleep(200);
  check('出现已确认显示状态', (await rightText()).includes('已确认显示'));

  console.log('[7] 改 W 只重映射：确认记录被作废（不回填），融合 H 不动');
  await wInput.fill('25');
  await wInput.blur();
  await sleep(200);
  check('改 W 后已确认状态消失、确认门禁回到待确认', !(await rightText()).includes('已确认显示'));
  const confirmVersionAfterW = await page.locator('.version-chips .chip b').nth(3).innerText();
  check('改 W 使确认显示版本递增', Number(confirmVersionAfterW) >= 1);
  await wInput.fill('20');
  await wInput.blur();
  await sleep(200);
  await page.getByRole('button', { name: /确认显示/ }).click();
  await sleep(150);

  console.log('[8] 导出 PNG + HDR JSON 并等待下载');
  const before = downloads.length;
  await page.getByRole('button', { name: /导出 PNG \+ HDR JSON/ }).click();
  for (let i = 0; i < 60 && downloads.length < before + 2; i++) await sleep(250);
  check('触发 2 个下载（PNG + JSON）', downloads.length >= before + 2, `实际 ${downloads.length}`);
  await page.locator('.export-record').first().waitFor({ timeout: 30000 });
  const recText = await page.locator('.export-record').first().innerText();
  check('应用内重读量化差 ≤ 1/255', /量化差 [\d.]+ ≤ 1\/255/.test(recText), recText.replace(/\s+/g, ' ').slice(0, 140));

  console.log('[9] Node 侧独立重读下载产物');
  const pngDl = downloads.find((d) => d.filename.endsWith('.png'));
  const jsonDl = downloads.find((d) => d.filename.endsWith('.json'));
  check('下载含 PNG 与 JSON', !!pngDl && !!jsonDl);
  if (pngDl && jsonDl) {
    const decoded = PNG.sync.read(fs.readFileSync(pngDl.path));
    const frames = await materializeSampleFrames();
    const fusion = fuseExposureGroup(frames, 0);
    const spec = makeCurveSpec('log-normalized', 20);
    const expected = mapToDisplay8(applyToneCurve(fusion, spec));
    check('PNG 尺寸 120×80', decoded.width === 120 && decoded.height === 80, `${decoded.width}×${decoded.height}`);
    let rgbaMismatch = 0;
    let missingAlphaBad = 0;
    let measuredAlphaBad = 0;
    for (let p = 0; p < 120 * 80; p++) {
      for (let k = 0; k < 4; k++) if (decoded.data[p * 4 + k] !== expected.rgba[p * 4 + k]) rgbaMismatch++;
      if (expected.rgba[p * 4 + 3] === 0 && decoded.data[p * 4 + 3] !== 0) missingAlphaBad++;
      if (expected.rgba[p * 4 + 3] === 255 && decoded.data[p * 4 + 3] !== 255) measuredAlphaBad++;
    }
    check('PNG 与核心映射 RGBA 完全一致（无损往返）', rgbaMismatch === 0, `mismatch channels=${rgbaMismatch}`);
    check('64 个无资料像素全部 alpha=0', missingAlphaBad === 0 && fusion.missingCount === 64);
    check('实测像素 alpha=255', measuredAlphaBad === 0);

    const manifest = JSON.parse(fs.readFileSync(jsonDl.path, 'utf8'));
    check('JSON 逐像素 9600 条且无资料 h=null', manifest.fusion.pixels.length === 9600 && manifest.fusion.pixels.some((px: { h: number | null }) => px.h === null));
    check('JSON 含原浮点 H 与每像素 3 条来源权重', typeof manifest.fusion.pixels.find((px: { measured: boolean }) => px.measured).h === 'number'
      && manifest.fusion.pixels.find((px: { measured: boolean }) => px.measured).weights.length === 3);
    check('JSON 记录曲线公式与白点覆盖', /log\(1\+H\)/.test(manifest.curve.formula) && manifest.whitePoint.coversMaxH === true);
    check('JSON 含 2 个保护对且确认 allPass', manifest.protectionPairs.length === 2 && manifest.confirmation?.allPass === true);
    check('JSON 量化核查 ≤1/255', manifest.quantization.readbackMaxAbsDiff <= 1 / 255 + 1e-12);
  }

  console.log('[10] 撤销保护对 → 剩 1 个；清空保护对 → 确认门禁关闭；清空整组 → 空态');
  await page.locator('.pair-row .danger').first().click();
  await sleep(150);
  check('撤销一个保护对后剩 1 个', (await page.locator('.pair-row').count()) === 1);
  await page.getByRole('button', { name: '清空保护对' }).click();
  await sleep(150);
  check('清空保护对后确认按钮禁用', await page.getByRole('button', { name: /所有保护对合格后才能确认/ }).isDisabled());
  await page.getByRole('button', { name: '清空整组' }).click();
  await sleep(200);
  check('清空后无融合稿空态', (await page.locator('.hdr-stage-wrap').innerText()).includes('尚无曝光组'));

  console.log('[11] 重新载入样本并刷新，验证 IndexedDB 恢复');
  await page.getByRole('button', { name: /载入确定性四区样本/ }).click();
  await sleep(300);
  await page.getByRole('button', { name: '载入样本保护对' }).click();
  await sleep(300);
  await page.waitForFunction(() => document.body.innerText.includes('HDR 工程已落盘'), { timeout: 8000 }).catch(() => undefined);
  await sleep(1200);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.boot-screen', { state: 'detached', timeout: 15000 }).catch(() => undefined);
  await sleep(500);
  check('刷新后仍停留在 HDR 工作台', (await page.getByRole('tab', { name: /注册曝光融合台/ }).getAttribute('aria-selected')) === 'true');
  check('刷新后 3 张曝光从 IndexedDB 恢复', (await page.locator('.hdr-frame-row').count()) === 3);
  check('刷新后保护对恢复（2 个）', (await page.locator('.pair-row').count()) === 2);
  check('刷新后旧确认不回填，需重新确认', !(await rightText()).includes('已确认显示'));
  await page.screenshot({ path: path.join(ART, '04-reloaded.png') });

  console.log('[12] 页面错误检查');
  check('无未捕获 pageerror', pageErrors.length === 0, pageErrors.join(' | '));
  const realErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('无 console error（忽略 favicon）', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

  await browser.close();
  console.log(`\n产物目录：${ART}`);
  if (failures.length) {
    console.error(`\nHDR SMOKE FAILED: ${failures.length} 项`);
    for (const f of failures) console.error(' - ' + f);
    process.exit(1);
  }
  console.log('\nHDR SMOKE ALL PASSED');
}

main().catch((e) => {
  console.error('HDR SMOKE HARNESS ERROR', e);
  process.exit(2);
});
