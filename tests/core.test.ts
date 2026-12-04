import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import type { CandidateCell, GrayImage, RGBAImage, SearchConfig } from '../src/core/types';
import { rgbaToGray } from '../src/core/gray';
import {
  configSignature,
  normalizeRange,
  overlapRect,
  unionBounds,
  validateConfig,
} from '../src/core/geometry';
import { compareCandidate, rankCandidates } from '../src/core/adjudicate';
import {
  CancelToken,
  SearchCancelledError,
  directSearch,
  scoreCandidateDirect,
} from '../src/core/directSearch';
import { computeCorrelation } from '../src/core/fft';
import { fftSearch } from '../src/core/fftSearch';
import { compareRgba, composeUnion } from '../src/core/compose';
import { getSamplePair, getSamplePairs } from '../src/core/samples';

/* ---------------- 测试辅助 ---------------- */

/** 由 [r,g,b] 三元组序列构造图像。 */
function rgbaPixels(pixels: [number, number, number][], width?: number): RGBAImage {
  const w = width ?? pixels.length;
  const h = Math.ceil(pixels.length / w);
  const data = new Uint8ClampedArray(w * h * 4);
  pixels.forEach(([r, g, b], p) => {
    const i = p * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  });
  return { width: w, height: h, data };
}

function patternGray(w: number, h: number, seed: number): GrayImage {
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      data[y * w + x] = (x * 37 + y * 53 + seed * 17 + ((x * y) % 29)) & 0xff;
    }
  }
  return { width: w, height: h, data };
}

function cropGray(g: GrayImage, r: { x: number; y: number; w: number; h: number }): GrayImage {
  const data = new Uint8Array(r.w * r.h);
  for (let y = 0; y < r.h; y++) {
    for (let x = 0; x < r.w; x++) {
      data[y * r.w + x] = g.data[(r.y + y) * g.width + (r.x + x)];
    }
  }
  return { width: r.w, height: r.h, data };
}

const range80 = { dxMin: -80, dxMax: 80, dyMin: -80, dyMax: 80 };

async function runBoth(
  a: GrayImage,
  b: GrayImage,
  config: SearchConfig,
): Promise<{ d: Awaited<ReturnType<typeof directSearch>>; f: Awaited<ReturnType<typeof fftSearch>> }> {
  const sig = 'test-sig';
  const [d, f] = await Promise.all([
    directSearch({ a, b, config, signature: sig }),
    fftSearch({ a, b, config, signature: sig }),
  ]);
  return { d, f };
}

/* ---------------- 1. 灰度口径 ---------------- */

describe('灰度转换口径 round((R+G+B)/3)', () => {
  it('按指定公式取整', () => {
    const img = rgbaPixels([
      [255, 0, 0],    // 85
      [255, 255, 255], // 255
      [0, 0, 0],      // 0
      [1, 2, 3],      // 2
      [0, 0, 1],      // 0.333 -> 0
      [0, 1, 1],      // 0.667 -> 1
      [128, 128, 127],// 383/3=127.667 -> 128
      [10, 20, 30],   // 20
    ]);
    const g = rgbaToGray(img);
    expect(Array.from(g.data)).toEqual([85, 255, 0, 2, 0, 1, 128, 20]);
  });

  it('alpha 不参与灰度（输入为不透明 PNG）', () => {
    const img: RGBAImage = { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 0]) };
    expect(rgbaToGray(img).data[0]).toBe(255);
  });
});

/* ---------------- 2. 几何与坐标映射 ---------------- */

describe('交叠几何与世界坐标', () => {
  it('正 dx、负 dy 的交叠矩形与双方局部原点正确', () => {
    const ov = overlapRect(460, 320, 380, 280, 37, -23);
    expect({ x0: ov.x0, y0: ov.y0, x1: ov.x1, y1: ov.y1 }).toEqual({ x0: 37, y0: 0, x1: 417, y1: 257 });
    expect(ov.width).toBe(380);
    expect(ov.height).toBe(257);
    expect(ov.count).toBe(380 * 257);
    expect([ov.aX0, ov.aY0, ov.bX0, ov.bY0]).toEqual([37, 0, 0, 23]);
  });

  it('负 dx、正 dy 的映射正确', () => {
    const ov = overlapRect(420, 300, 360, 240, -41, 29);
    expect([ov.x0, ov.y0, ov.x1, ov.y1]).toEqual([0, 29, 319, 269]);
    expect([ov.aX0, ov.aY0, ov.bX0, ov.bY0]).toEqual([0, 29, 41, 0]);
    expect(ov.count).toBe(319 * 240);
  });

  it('并集包围盒与输出原点', () => {
    const u = unionBounds(460, 320, 380, 280, 37, -23);
    expect([u.x0, u.y0, u.x1, u.y1, u.width, u.height]).toEqual([0, -23, 460, 320, 460, 343]);
  });

  it('范围与配置校验', () => {
    expect(normalizeRange(range80)).toEqual(range80);
    expect(() => normalizeRange({ dxMin: 2, dxMax: 1, dyMin: 0, dyMax: 1 })).toThrow();
    expect(() => validateConfig({ ...range80, minOverlap: 0 })).toThrow();
    expect(() => validateConfig({ ...range80, minOverlap: 1.5 })).toThrow();
  });

  it('签名随源身份/范围/最小重叠变化', () => {
    const c: SearchConfig = { ...range80, minOverlap: 64 };
    const s1 = configSignature('A', 'B', c);
    expect(configSignature('A2', 'B', c)).not.toBe(s1);
    expect(configSignature('A', 'B', { ...c, dxMax: 79 })).not.toBe(s1);
    expect(configSignature('A', 'B', { ...c, minOverlap: 65 })).not.toBe(s1);
    expect(configSignature('A', 'B', c)).toBe(s1);
  });
});

/* ---------------- 3. 精确整数交叉乘裁决与平局规则 ---------------- */

describe('裁决规则（BigInt 交叉乘 + 平局链）', () => {
  function cell(partial: Partial<{ dx: number; dy: number; n: number; ssd: number }>): CandidateCell {
    return {
      dx: partial.dx ?? 0, dy: partial.dy ?? 0,
      overlap: overlapRect(100, 100, 50, 50, partial.dx ?? 0, partial.dy ?? 0),
      n: partial.n ?? 100, eligible: true,
      ssd: partial.ssd ?? 0, meanSsd: (partial.ssd ?? 0) / (partial.n ?? 100),
    };
  }

  it('分数相等（不同分子分母）时按重叠数更大优先', () => {
    const a = cell({ ssd: 1, n: 2 });   // 0.5
    const b = cell({ ssd: 2, n: 4 });   // 0.5
    expect(compareCandidate(a, b)).toBeGreaterThan(0); // a 不如 b（b 重叠大）
    const ranked = rankCandidates([a, b]);
    expect(ranked[0]).toBe(b);
  });

  it('大整数乘积超出安全整数仍精确比较', () => {
    // S/n 分别为 1e12/3 与 2e12/6，均值相等；交叉乘积 ~6e16 > 2^53。
    const a = cell({ dx: 0, dy: 0, ssd: 1_000_000_000_000, n: 3 });
    const b = cell({ dx: 1, dy: 0, ssd: 2_000_000_000_000, n: 6 });
    expect(compareCandidate(a, b)).toBeGreaterThan(0); // 平局 → b 的 n=6 更大
    const better = cell({ dx: 5, dy: 5, ssd: 999_999_999_999, n: 3 });
    expect(compareCandidate(better, a)).toBeLessThan(0);
  });

  it('平局链：重叠相同 → 曼哈顿 → dx → dy', () => {
    const c1 = cell({ dx: 3, dy: 4, n: 100, ssd: 0 }); // manh 7
    const c2 = cell({ dx: 2, dy: 4, n: 100, ssd: 0 }); // manh 6
    const c3 = cell({ dx: 2, dy: 1, n: 100, ssd: 0 }); // manh 3
    const c4 = cell({ dx: 1, dy: 2, n: 100, ssd: 0 }); // manh 3 但 dx 小
    const ranked = rankCandidates([c1, c2, c3, c4]);
    expect(ranked.map((c) => `${c.dx},${c.dy}`)).toEqual(['1,2', '2,1', '2,4', '3,4']);
  });
});

/* ---------------- 4. FFT 相关映射与数值 ---------------- */

describe('FFT 互相关映射', () => {
  it('小矩阵上卷积索引精确对应指定 (dx,dy) 乘积和', () => {
    const a: GrayImage = { width: 3, height: 3, data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]) };
    const b: GrayImage = { width: 2, height: 2, data: new Uint8Array([10, 20, 30, 40]) };
    const r = computeCorrelation(a, b);
    expect(r.lx).toBe(4);
    expect(r.ly).toBe(4);
    // dx=1,dy=1 → C=5*10+6*20+8*30+9*40=770，索引 (l=2,k=2)
    expect(Math.round(r.corr[2 * r.lx + 2])).toBe(770);
    expect(Math.abs(r.corr[2 * r.lx + 2] - 770)).toBeLessThan(1e-6);
    // dx=0,dy=0 → C=1*10+2*20+4*30+5*40=370，索引 (1,1)
    expect(Math.round(r.corr[1 * r.lx + 1])).toBe(370);
  });

  it('主样本 FFT 准备长度为 1024×1024 且诊断完整', async () => {
    const pair = getSamplePair('texture-main');
    const run = await fftSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x' });
    const f = run.diagnostics.fft!;
    expect(f.lx).toBe(1024);
    expect(f.ly).toBe(1024);
    expect(f.correlationResidentCells).toBe(1024 * 1024);
    expect(f.fft1dCalls).toBe(3 * (1024 + 1024));
    expect(f.arrays.length).toBeGreaterThanOrEqual(8);
    expect(f.arrays.some((x) => x.name === 'A.pad.re' && x.bytes === 1024 * 1024 * 8)).toBe(true);
    expect(f.totalMs).toBeGreaterThan(0);
    expect(Number.isFinite(f.maxResidual)).toBe(true);
    expect(run.best?.dx).toBe(37);
    expect(run.best?.dy).toBe(-23);
    expect(run.best?.ssd).toBe(0);
  });
});

/* ---------------- 5. 内置样本：正负位移 / 不同尺寸 / 纯色多解 ---------------- */

describe('内置样本对端到端裁决', () => {
  it('主纹理对 (+37,-23)：FFT 与 5×5 直接窄窗都命中真值且 SSD=0', async () => {
    const pair = getSamplePair('texture-main');
    const f = await fftSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x' });
    expect([f.best!.dx, f.best!.dy]).toEqual([37, -23]);
    expect(f.best!.ssd).toBe(0);

    // 同一图对先全范围（此处 FFT），再围绕最佳做 5×5 直接重算。
    const narrow = await directSearch({
      a: pair.a.gray,
      b: pair.b.gray,
      config: { dxMin: 35, dxMax: 39, dyMin: -25, dyMax: -21, minOverlap: 64 },
      kind: 'direct-narrow',
      signature: 'narrow',
    });
    expect([narrow.best!.dx, narrow.best!.dy]).toEqual([37, -23]);
    expect(narrow.cells).toHaveLength(25);
    expect(narrow.diagnostics.pixelPairEvaluations).toBeGreaterThan(0);
  });

  it('负位移对 (-41,+29) 命中', async () => {
    const pair = getSamplePair('negative-shift');
    const r = await directSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x' });
    expect([r.best!.dx, r.best!.dy]).toEqual([-41, 29]);
    expect(r.best!.ssd).toBe(0);
    const f = await fftSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x' });
    expect([f.best!.dx, f.best!.dy]).toEqual([-41, 29]);
  });

  it('不同尺寸对 (+15,+12) 命中', async () => {
    const pair = getSamplePair('different-size');
    const { d, f } = await runBoth(pair.a.gray, pair.b.gray, pair.config);
    expect([d.best!.dx, d.best!.dy]).toEqual([15, 12]);
    expect([f.best!.dx, f.best!.dy]).toEqual([15, 12]);
    expect(d.best!.ssd).toBe(0);
  });

  it('纯色多解：全部 SSD=0，平局链裁决 (0,0)；限制范围后按规则裁决', async () => {
    const pair = getSamplePair('solid-multi');
    const r = await directSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x' });
    expect(r.best!.ssd).toBe(0);
    expect([r.best!.dx, r.best!.dy]).toEqual([0, 0]);
    // 所有合格候选分数都是 0。
    expect(r.ranked.every((c) => c.ssd === 0)).toBe(true);

    // 限制 dx∈[10,30], dy∈[-5,5]：最大重叠在 dx=10、dy=0..5，曼哈顿最小为 (10,0)。
    const restricted: SearchConfig = { dxMin: 10, dxMax: 30, dyMin: -5, dyMax: 5, minOverlap: 1000 };
    const r2 = await directSearch({ a: pair.a.gray, b: pair.b.gray, config: restricted, signature: 'y' });
    expect([r2.best!.dx, r2.best!.dy]).toEqual([10, 0]);
    const f2 = await fftSearch({ a: pair.a.gray, b: pair.b.gray, config: restricted, signature: 'y' });
    expect([f2.best!.dx, f2.best!.dy]).toEqual([10, 0]);
  });

  it('内置样本库包含 4 对且都可生成', () => {
    expect(getSamplePairs().size).toBe(4);
    for (const p of getSamplePairs().values()) {
      expect(p.a.image.width).toBeGreaterThan(0);
      expect(p.b.image.width).toBeGreaterThan(0);
      expect(p.a.gray.data.length).toBe(p.a.image.width * p.a.image.height);
    }
  });
});

/* ---------------- 6. FFT 与直接参考逐候选一致 ---------------- */

describe('FFT 优化不改变裁决与算分', () => {
  it('小型裁剪对 ±30 全范围：每个合格候选 SSD 与直接扫描完全相等', async () => {
    const tex = patternGray(140, 100, 42);
    const a = cropGray(tex, { x: 12, y: 10, w: 80, h: 56 });
    const b = cropGray(tex, { x: 26, y: 1, w: 52, h: 38 }); // 相对 A: (+14,-9)
    const config: SearchConfig = { dxMin: -30, dxMax: 30, dyMin: -30, dyMax: 30, minOverlap: 10 };
    const { d, f } = await runBoth(a, b, config);
    expect([d.best!.dx, d.best!.dy]).toEqual([14, -9]);
    expect([f.best!.dx, f.best!.dy]).toEqual([14, -9]);
    expect(f.best!.ssd).toBe(0);

    const dMap = new Map(d.cells.map((c) => [`${c.dx},${c.dy}`, c]));
    let checked = 0;
    for (const fc of f.cells) {
      const dc = dMap.get(`${fc.dx},${fc.dy}`)!;
      expect(dc).toBeTruthy();
      if (fc.eligible) {
        expect(fc.ssd).toBe(dc.ssd);
        expect(fc.n).toBe(dc.n);
        checked++;
      } else {
        expect(fc.ssd).toBeNull();
      }
    }
    expect(checked).toBeGreaterThan(1000);
    // 排序后的偏移序列一致。
    expect(f.ranked.map((c) => `${c.dx},${c.dy}`)).toEqual(
      d.ranked.map((c) => `${c.dx},${c.dy}`),
    );
  });

  it('主样本在真值附近 ±8 窗口：FFT 与直接逐候选分数一致', async () => {
    const pair = getSamplePair('texture-main');
    const config: SearchConfig = { dxMin: 29, dxMax: 45, dyMin: -31, dyMax: -15, minOverlap: 1000 };
    const { d, f } = await runBoth(pair.a.gray, pair.b.gray, config);
    for (const fc of f.cells) {
      const dc = d.cells.find((c) => c.dx === fc.dx && c.dy === fc.dy)!;
      if (fc.eligible) expect(fc.ssd).toBe(dc.ssd);
    }
    expect(f.diagnostics.fft!.recheckCount).toBe(0); // 纹理数据下取整全部可信
  });
});

/* ---------------- 7. 最小重叠边界 / 无可行候选 / 单像素巧合 ---------------- */

describe('最小重叠门槛与无解原因', () => {
  it('边界：minOverlap 恰等于真值重叠数时入选，+1 后真值出局', async () => {
    const tex = patternGray(60, 40, 7);
    const a = cropGray(tex, { x: 5, y: 4, w: 20, h: 16 });
    const b = cropGray(tex, { x: 9, y: 1, w: 12, h: 10 }); // (+4,-3)，真值重叠 12*7=84
    const truthN = overlapRect(20, 16, 12, 10, 4, -3).count;
    expect(truthN).toBe(84);

    const cfgIn: SearchConfig = { dxMin: -10, dxMax: 10, dyMin: -10, dyMax: 10, minOverlap: 84 };
    const rIn = await directSearch({ a, b, config: cfgIn, signature: 'b' });
    expect([rIn.best!.dx, rIn.best!.dy]).toEqual([4, -3]);
    expect(rIn.cells.find((c) => c.dx === 4 && c.dy === -3)!.eligible).toBe(true);

    const cfgOut: SearchConfig = { ...cfgIn, minOverlap: 85 };
    const rOut = await directSearch({ a, b, config: cfgOut, signature: 'b' });
    const truthCell = rOut.cells.find((c) => c.dx === 4 && c.dy === -3)!;
    expect(truthCell.eligible).toBe(false);
    expect(truthCell.ssd).toBeNull();
    expect(rOut.ranked.every((c) => c.n >= 85)).toBe(true);
  });

  it('无可行候选：返回原因且 best 为 null，不产生伪对齐', async () => {
    const a = patternGray(20, 16, 1);
    const b = patternGray(12, 10, 2);
    const cfg: SearchConfig = { dxMin: 40, dxMax: 60, dyMin: 40, dyMax: 60, minOverlap: 1 };
    const r = await directSearch({ a, b, config: cfg, signature: 'n' });
    expect(r.best).toBeNull();
    expect(r.reason).toContain('最小重叠');
    expect(r.feasibleCount).toBe(0);
    expect(r.ranked).toHaveLength(0);

    const cfg2: SearchConfig = { dxMin: -10, dxMax: 10, dyMin: -10, dyMax: 10, minOverlap: 1000 };
    const r2 = await fftSearch({ a, b, config: cfg2, signature: 'n' });
    expect(r2.best).toBeNull();
    expect(r2.reason).toContain('1000');
  });

  it('只有一个巧合像素的偏移被 minOverlap 排除；门槛为 1 时它确实会凭 0 分胜出（证明门槛必要）', async () => {
    // 构造两张几乎全异的小图：A 像素值为 1..16；B 像素值为 101..116，
    // 唯独 B[0,0] 被设成 A[3,3] 的值 16。全图唯一能匹配的像素对恰好出现在偏移 (3,3)
    // 的 1×1 交叠处；其它任何候选的所有重叠像素都不相等（SSD>0）。
    const a: GrayImage = { width: 4, height: 4, data: new Uint8Array(Array.from({ length: 16 }, (_, p) => p + 1)) };
    const bData = new Uint8Array(Array.from({ length: 16 }, (_, p) => 101 + p)); // 101..116
    bData[0] = 16; // B[0,0] == A[3,3]（A 索引 15 的值为 16）
    const b: GrayImage = { width: 4, height: 4, data: bData };

    const cfg: SearchConfig = { dxMin: -2, dxMax: 4, dyMin: -2, dyMax: 4, minOverlap: 2 };
    const r = await directSearch({ a, b, config: cfg, signature: 'c' });
    const coin = r.cells.find((c) => c.dx === 3 && c.dy === 3)!;
    expect(coin.n).toBe(1);
    expect(coin.eligible).toBe(false);
    expect(r.ranked.every((c) => c.n >= 2)).toBe(true);
    // 该巧合位置的原始像素评分确实为 0（直接评分核对），只是被最小重叠门槛挡在裁决外。
    const coinRaw = scoreCandidateDirect(a, b, 3, 3);
    expect(coinRaw.n).toBe(1);
    expect(coinRaw.ssd).toBe(0);

    const cfg1: SearchConfig = { ...cfg, minOverlap: 1 };
    const r1 = await directSearch({ a, b, config: cfg1, signature: 'c' });
    expect([r1.best!.dx, r1.best!.dy]).toEqual([3, 3]); // 巧合像素 SSD=0 成为唯一最佳
    expect(r1.best!.n).toBe(1);
  });
});

/* ---------------- 8. 取消 ---------------- */

describe('搜索取消', () => {
  it('预取消的直接搜索立即抛出 SearchCancelledError', async () => {
    const pair = getSamplePair('texture-main');
    const token = new CancelToken();
    token.cancel();
    await expect(
      directSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x', token }),
    ).rejects.toBeInstanceOf(SearchCancelledError);
  });

  it('预取消的 FFT 搜索在让出点抛出', async () => {
    const pair = getSamplePair('different-size');
    const token = new CancelToken();
    token.cancel();
    await expect(
      fftSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x', token }),
    ).rejects.toBeInstanceOf(SearchCancelledError);
  });

  it('取消令牌不影响源图像像素', async () => {
    const pair = getSamplePair('texture-main');
    const before = pair.a.image.data.slice();
    const token = new CancelToken();
    token.cancel();
    await directSearch({ a: pair.a.gray, b: pair.b.gray, config: pair.config, signature: 'x', token }).catch(() => {});
    expect(Array.from(pair.a.image.data)).toEqual(Array.from(before));
  });
});

/* ---------------- 9. 合成像素规则 + PNG 往返重读 ---------------- */

describe('并集合成与导出像素核对', () => {
  it('重叠平均四舍五入（奇数和向上）、非重叠沿用原像素、空洞透明', () => {
    // 1×1 重叠：(10+11)/2=10.5 → round=11
    const a = rgbaPixels([[10, 20, 30]]);
    const b = rgbaPixels([[11, 21, 31]]);
    const c = composeUnion(a, b, 0, 0);
    expect(c.width).toBe(1);
    expect(c.height).toBe(1);
    expect(Array.from(c.image.data)).toEqual([11, 21, 31, 255]);

    // 空洞：A 10×10 在原点，B 10×10 在 (25,25)，并集 35×35；(5,20) 无人覆盖。
    const a2: RGBAImage = { width: 10, height: 10, data: new Uint8ClampedArray(10 * 10 * 4).fill(255) };
    const b2: RGBAImage = { width: 10, height: 10, data: new Uint8ClampedArray(10 * 10 * 4).fill(255) };
    const c2 = composeUnion(a2, b2, 25, 25);
    expect([c2.width, c2.height, c2.origin]).toEqual([35, 35, { x: 0, y: 0 }]);
    const hole = c2.image.data[(20 * 35 + 5) * 4 + 3];
    expect(hole).toBe(0);
    expect(c2.stats.holePixels).toBe(35 * 35 - 100 - 100);
  });

  it('主样本真值合成：抽样核对重叠/A-only/B-only 像素', () => {
    const pair = getSamplePair('texture-main');
    const c = composeUnion(pair.a.image, pair.b.image, 37, -23);
    expect([c.width, c.height]).toEqual([460, 343]);
    expect(c.origin).toEqual({ x: 0, y: -23 });

    const at = (x: number, y: number): number[] => Array.from(c.image.data.slice((y * c.width + x) * 4, (y * c.width + x) * 4 + 4));

    // 重叠点 世界 (100,100) → 输出 (100,123)
    {
      const ai = (100 * 460 + 100) * 4;
      const bi = (123 * 380 + 63) * 4;
      const exp = [0, 1, 2].map((ch) =>
        Math.round((pair.a.image.data[ai + ch] + pair.b.image.data[bi + ch]) / 2),
      );
      expect(at(100, 123).slice(0, 3)).toEqual(exp);
      expect(at(100, 123)[3]).toBe(255);
    }
    // A-only 世界 (450,300) → 输出 (450,323)
    {
      const ai = (300 * 460 + 450) * 4;
      expect(at(450, 323)).toEqual([
        pair.a.image.data[ai], pair.a.image.data[ai + 1], pair.a.image.data[ai + 2], 255,
      ]);
    }
    // B-only 世界 (400,-10) → 输出 (400,13)；B 局部 (363,13)
    {
      const bi = (13 * 380 + 363) * 4;
      expect(at(400, 13)).toEqual([
        pair.b.image.data[bi], pair.b.image.data[bi + 1], pair.b.image.data[bi + 2], 255,
      ]);
    }
  });

  it('PNG 编码→解码往返后逐像素一致（含 alpha 空洞），模拟“重读成品核像素”', () => {
    const pair = getSamplePair('texture-main');
    const c = composeUnion(pair.a.image, pair.b.image, 37, -23);
    const png = new PNG({ width: c.width, height: c.height });
    png.data = Buffer.from(c.image.data);
    const encoded = PNG.sync.write(png);
    const decoded = PNG.sync.read(encoded);
    const decodedImage: RGBAImage = {
      width: decoded.width,
      height: decoded.height,
      data: new Uint8ClampedArray(decoded.data),
    };
    const report = compareRgba(c.image, decodedImage);
    expect(report.ok).toBe(true);
    expect(report.mismatches).toBe(0);
    expect(report.checkedPixels).toBe(460 * 343);
  });

  it('带透明空洞的合成图 PNG 往返保留 alpha=0', () => {
    const a: RGBAImage = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(255) };
    const b: RGBAImage = { width: 8, height: 8, data: new Uint8ClampedArray(8 * 8 * 4).fill(255) };
    const c = composeUnion(a, b, 20, 20);
    const png = new PNG({ width: c.width, height: c.height });
    png.data = Buffer.from(c.image.data);
    const decoded = PNG.sync.read(PNG.sync.write(png));
    // 并集 28×28；点 (x=12,y=4)：A 仅覆盖 x<8，B 位于 (20,20)，故为空洞。
    const holeAlpha = decoded.data[(4 * c.width + 12) * 4 + 3];
    expect(holeAlpha).toBe(0);
    // 源像素 (0,0) 属于 A，alpha=255
    expect(decoded.data[3]).toBe(255);
  });

  it('scoreCandidateDirect 与 FFT 公式在已知裁片真值处一致（SSD=0）', () => {
    const pair = getSamplePair('texture-main');
    const direct = scoreCandidateDirect(pair.a.gray, pair.b.gray, 37, -23);
    expect(direct.ssd).toBe(0);
    expect(direct.n).toBe(97660);
  });
});
