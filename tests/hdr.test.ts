import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import type { ExposureFrame, FusionResult, ToneMappedImage } from '../src/core/hdr/types';
import {
  buildGroupSignature,
  buildValidMask,
  fuseExposureGroup,
  inspectPixel,
  isValidCode,
  sampleWeight,
  sceneValue,
} from '../src/core/hdr/fusion';
import {
  CURVE_FORMULAS,
  applyToneCurve,
  buildConfirmation,
  checkWhitePoint,
  curveValue,
  evaluatePair,
  evaluatePairs,
  makeCurveSpec,
  mapToDisplay8,
  outputGap,
  quantizationReadback,
} from '../src/core/hdr/tone';
import { buildHdrManifest } from '../src/core/hdr/exportHdr';
import {
  HDR_SAMPLE_ID,
  MISSING_PATCH,
  SAMPLE_EXPOSURES,
  TRUTH_ZONES,
  getHdrSampleScene,
  grayToRgba,
  linearCode,
  materializeSampleFrames,
  sampleProtectionPairs,
} from '../src/core/hdr/sample';

/* ---------------- 测试辅助 ---------------- */

function frame(id: string, gray: number[], w: number, h: number, tNumerator: number, tDenominator: number): ExposureFrame {
  return {
    id,
    name: `${id}.png`,
    width: w,
    height: h,
    t: tNumerator / tDenominator,
    tNumerator,
    tDenominator,
    gray: new Uint8Array(gray),
    fingerprint: `fp-${id}`,
    origin: 'import',
  };
}

/* ---------------- 1. 有效码值、权重、场景值口径 ---------------- */

describe('HDR 线性传感器口径', () => {
  it('仅 1..254 为有效码值，0 欠曝与 255 饱和均无效', () => {
    expect([0, 1, 127, 254, 255].map(isValidCode)).toEqual([false, true, true, true, false]);
  });

  it('权重 min(z,255-z)，无效码值权重为 0', () => {
    expect(sampleWeight(0)).toBe(0);
    expect(sampleWeight(255)).toBe(0);
    expect(sampleWeight(1)).toBe(1);
    expect(sampleWeight(200)).toBe(55);
    expect(sampleWeight(127)).toBe(127);
  });

  it('场景值 = (z/255)/t', () => {
    expect(sceneValue(255, 2)).toBeCloseTo(0.5, 10);
    expect(sceneValue(128, 1)).toBeCloseTo(128 / 255, 10);
  });

  it('线性码值模型在两端钳位到 0/255', () => {
    expect(linearCode(0.0001, 1 / 128)).toBe(0);
    expect(linearCode(160, 1 / 8)).toBe(255);
    expect(linearCode(10, 1 / 32)).toBe(80);
  });
});

/* ---------------- 2. 加权融合与无资料 ---------------- */

describe('fuseExposureGroup 加权融合', () => {
  // 2×2 场景，两帧 t=1 与 t=2。
  const f1 = frame('a', [10, 100, 20, 0], 2, 2, 1, 1);
  const f2 = frame('b', [0, 200, 60, 255], 2, 2, 2, 1);
  const fusion = fuseExposureGroup([f1, f2], 0);

  it('尺寸/时间非法时抛错', () => {
    expect(() => fuseExposureGroup([], 0)).toThrow();
    expect(() => fuseExposureGroup([f1, frame('b', [1, 2], 1, 2, 1, 1)], 0)).toThrow(/尺寸不一致/);
    expect(() => fuseExposureGroup([frame('z', [1], 1, 1, 0, 1)], 0)).toThrow(/正有限数/);
  });

  it('单有效样本直接取该样本场景值（欠曝帧不参与）', () => {
    // p0: f1 z=10 有效，f2 z=0 欠曝。
    expect(fusion.measured[0]).toBe(1);
    expect(fusion.h[0]).toBeCloseTo(sceneValue(10, 1), 12);
    expect(fusion.sourceCount[0]).toBe(1);
  });

  it('同像素按权重平均，饱和码值 255 不参与反推', () => {
    // p1: z=100(w100,sv=100/255) 与 z=200(w55,sv=200/255/2)，两场景值相等。
    expect(fusion.h[1]).toBeCloseTo(100 / 255, 12);
    // p2: 两有效样本，独立复算加权平均。
    const sv1 = sceneValue(20, 1);
    const sv2 = sceneValue(60, 2);
    const expected = (20 * sv1 + 60 * sv2) / (20 + 60);
    expect(fusion.h[2]).toBeCloseTo(expected, 12);
    expect(fusion.weightSum[2]).toBe(80);
    expect(fusion.sourceCount[2]).toBe(2);
  });

  it('所有曝光均无有效值时标无资料：measured=0、H=NaN，绝不用 0 补黑', () => {
    expect(fusion.measured[3]).toBe(0);
    expect(Number.isNaN(fusion.h[3])).toBe(true);
    expect(fusion.weightSum[3]).toBe(0);
    expect(fusion.missingCount).toBe(1);
    expect(fusion.measuredCount).toBe(3);
  });

  it('来源权重逐像素记录，无效样本权重为 0', () => {
    const info = inspectPixel(fusion, 0, 1)!; // p2
    expect(info.weights).toEqual([20, 60]);
    const missing = inspectPixel(fusion, 1, 1)!; // p3
    expect(missing.measured).toBe(false);
    expect(missing.weights).toEqual([0, 0]);
    expect(inspectPixel(fusion, 9, 9)).toBeNull();
  });

  it('掩码统计有效/欠曝/饱和计数', () => {
    const m2 = buildValidMask(f2);
    expect(m2.validCount).toBe(2);
    expect(m2.underCount).toBe(1);
    expect(m2.saturatedCount).toBe(1);
  });

  it('组签名随帧、曝光时间、像素指纹变化', () => {
    const base = buildGroupSignature([f1, f2]);
    expect(buildGroupSignature([f1, f2])).toBe(base);
    const changedT = [{ ...f2, tNumerator: 3, t: 3 / 1 }];
    expect(buildGroupSignature([f1, ...changedT])).not.toBe(base);
    const changedFp = [{ ...f1, fingerprint: 'other' }, f2];
    expect(buildGroupSignature(changedFp)).not.toBe(base);
  });

  it('单曝光组也能融合（每有效像素来源数=1），无资料仍为 NaN', () => {
    const single = fuseExposureGroup([frame('only', [128, 0, 255], 1, 3, 1, 4)], 0);
    expect(single.sourceCount[0]).toBe(1);
    expect(single.h[0]).toBeCloseTo(sceneValue(128, 1 / 4), 12);
    expect(single.measured[1]).toBe(0);
    expect(Number.isNaN(single.h[1])).toBe(true);
    expect(single.measured[2]).toBe(0); // 单帧饱和 → 无资料，不补黑
    expect(single.measuredCount).toBe(1);
    expect(single.missingCount).toBe(2);
  });

  it('显示调色不回写原高范围 H（映射前后 h 字节一致）', () => {
    const before = Float64Array.from(fusion.h);
    const spec = makeCurveSpec('reinhard-normalized', 20);
    const out = applyToneCurve(fusion, spec);
    mapToDisplay8(out);
    for (let p = 0; p < fusion.h.length; p++) {
      if (fusion.measured[p] === 1) expect(fusion.h[p]).toBe(before[p]);
    }
    // 映射结果是独立数组，不含对 fusion.h 的引用。
    expect(out.values).not.toBe(fusion.h);
  });
});

/* ---------------- 3. 全局曲线、白点与级差 ---------------- */

describe('两条全局单调曲线', () => {
  const W = 20;
  for (const id of ['reinhard-normalized', 'log-normalized'] as const) {
    it(`${id} 满足 F(0)=0、F(W)=1 且严格单调`, () => {
      expect(curveValue(id, 0, W)).toBe(0);
      expect(curveValue(id, W, W)).toBeCloseTo(1, 12);
      let prev = -1;
      for (const h of [0, 0.1, 0.2, 1, 10, 19.99, 20]) {
        const v = curveValue(id, h, W);
        expect(v).toBeGreaterThan(prev);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
        prev = v;
      }
    });
  }

  it('真值口径级差与题目给定数字一致（Reinhard 0.07955/0.04545，log 0.02858/0.21239）', () => {
    expect(outputGap('reinhard-normalized', 0.1, 0.2, 20)).toBeCloseTo(0.07955, 4);
    expect(outputGap('reinhard-normalized', 10, 20, 20)).toBeCloseTo(0.04545, 4);
    expect(outputGap('log-normalized', 0.1, 0.2, 20)).toBeCloseTo(0.02858, 4);
    expect(outputGap('log-normalized', 10, 20, 20)).toBeCloseTo(0.21239, 4);
  });

  it('H 超过 W 时拒绝映射而非偷偷裁切；白点必须为正', () => {
    expect(() => curveValue('log-normalized', 21, 20)).toThrow(/超过白点/);
    expect(() => curveValue('log-normalized', 1, 0)).toThrow(/正有限数/);
  });

  it('checkWhitePoint 要求 W 覆盖全部实测 H', () => {
    const f = fuseExposureGroup([frame('a', [200], 1, 1, 1, 1)], 0);
    expect(checkWhitePoint(f.maxH!, f).ok).toBe(true);
    expect(checkWhitePoint(f.maxH! - 1e-9, f).ok).toBe(false);
  });

  it('applyToneCurve 在无资料位置输出 NaN（显示透明）', () => {
    const fusion = fuseExposureGroup([frame('a', [10, 0], 1, 2, 1, 1), frame('b', [20, 255], 1, 2, 2, 1)], 0);
    const mapped = applyToneCurve(fusion, makeCurveSpec('log-normalized', 20));
    expect(Number.isNaN(mapped.values[1])).toBe(true);
    expect(mapped.measured[1]).toBe(0);
    expect(mapped.values[0]).toBeGreaterThan(0);
  });
});

/* ---------------- 4. 保护对裁决与确认门禁 ---------------- */

describe('保护对裁决', () => {
  // 像素布局：p0 暗(H小) p1 亮(H大) p2 无资料
  const fusion = fuseExposureGroup([frame('a', [10, 200, 0], 1, 3, 1, 1), frame('b', [2, 40, 255], 1, 3, 2, 1)], 0);
  const spec = makeCurveSpec('reinhard-normalized', 20);
  const pair = (a: { x: number; y: number }, b: { x: number; y: number }, d: number) => ({
    id: 'p', a, b, d, createdAt: 0,
  });

  it('H 低者严格更低且差≥d 才合格', () => {
    const ok = evaluatePair(pair({ x: 0, y: 0 }, { x: 0, y: 1 }, 0.02), fusion, spec);
    expect(ok.orderOk).toBe(true);
    expect(ok.pass).toBe(ok.actualDiff >= 0.02);
  });

  it('明暗反向不合格', () => {
    const v = evaluatePair(pair({ x: 0, y: 1 }, { x: 0, y: 0 }, 0.001), fusion, spec);
    expect(v.orderOk).toBe(false);
    expect(v.pass).toBe(false);
  });

  it('d 超过实际级差不合格，且不允许局部改曲线', () => {
    const v = evaluatePair(pair({ x: 0, y: 0 }, { x: 0, y: 1 }, 0.99), fusion, spec);
    expect(v.pass).toBe(false);
    expect(v.reason).toContain('小于要求 d');
  });

  it('任一点位于无资料区不合格', () => {
    const v = evaluatePair(pair({ x: 0, y: 2 }, { x: 0, y: 1 }, 0.01), fusion, spec);
    expect(v.bothMeasured).toBe(false);
    expect(v.pass).toBe(false);
  });

  it('所有对合格才确认；无保护对不允许确认', () => {
    const good = [pair({ x: 0, y: 0 }, { x: 0, y: 1 }, 0.001)];
    const c1 = buildConfirmation({ fusion, spec, pairs: good, at: 0, id: 'c1' });
    expect(c1.allPass).toBe(true);
    const c0 = buildConfirmation({ fusion, spec, pairs: [], at: 0, id: 'c0' });
    expect(c0.allPass).toBe(false);
    const bad = [...good, pair({ x: 0, y: 1 }, { x: 0, y: 0 }, 0.001)];
    expect(evaluatePairs(bad, fusion, spec).every((v) => v.pass)).toBe(false);
  });
});

/* ---------------- 5. 8 位量化与 PNG 重读核查 ---------------- */

describe('显示稿量化与重读', () => {
  const spec = makeCurveSpec('log-normalized', 20);
  const mapped: ToneMappedImage = {
    width: 3,
    height: 1,
    values: new Float64Array([0, 0.5, Number.NaN]),
    measured: new Uint8Array([1, 1, 0]),
    spec,
    fusionSignature: 'g',
  };

  it('最近整数映到 8 位；实测 0 值与无资料透明可区分', () => {
    const img = mapToDisplay8(mapped);
    expect([img.rgba[0], img.rgba[1], img.rgba[2], img.rgba[3]]).toEqual([0, 0, 0, 255]); // 实测黑，不透明
    expect(img.rgba[4]).toBe(128);
    expect(img.rgba[7]).toBe(255);
    expect(img.rgba[11]).toBe(0); // 无资料 alpha=0
  });

  it('PNG 往返后量化差不超过 1/255，无资料区保持透明', () => {
    const img = mapToDisplay8(mapped);
    const png = new PNG({ width: img.width, height: img.height });
    png.data = Buffer.from(img.rgba);
    const decoded = PNG.sync.read(PNG.sync.write(png));
    const gray = new Uint8Array(3);
    const alpha = new Uint8Array(3);
    for (let p = 0; p < 3; p++) {
      gray[p] = decoded.data[p * 4];
      alpha[p] = decoded.data[p * 4 + 3];
    }
    const report = quantizationReadback(mapped, gray, alpha);
    expect(report.ok).toBe(true);
    expect(report.maxAbsDiff).toBeLessThanOrEqual(1 / 255 + 1e-12);
    expect(alpha[2]).toBe(0);
  });

  it('人为量化偏差超过 1/255 会被核查发现', () => {
    const badGray = new Uint8Array([0, 200, 0]);
    const alpha = new Uint8Array([255, 255, 0]);
    const report = quantizationReadback(mapped, badGray, alpha);
    expect(report.ok).toBe(false);
    expect(report.firstBad).toContain('量化差');
    expect(report.maxAbsDiff).toBeGreaterThan(1 / 255);
  });

  it('无资料区被填成不透明会被核查发现', () => {
    const goodGray = new Uint8Array([0, 128, 0]);
    const badAlpha = new Uint8Array([255, 255, 255]); // 无资料区 alpha 应为 0
    const report = quantizationReadback(mapped, goodGray, badAlpha);
    expect(report.ok).toBe(false);
    expect(report.firstBad).toContain('无资料区');
  });
});

/* ---------------- 6. 确定性四区样本 ---------------- */

describe('确定性四区曝光样本', () => {
  it('样本确定性再生：两次物化指纹一致，三帧同尺寸', async () => {
    const a = await materializeSampleFrames();
    const b = await materializeSampleFrames();
    expect(a.map((f) => f.fingerprint)).toEqual(b.map((f) => f.fingerprint));
    expect(a).toHaveLength(3);
    expect(a.every((f) => f.width === b[0].width && f.height === b[0].height)).toBe(true);
    expect(a.map((f) => `${f.tNumerator}/${f.tDenominator}`)).toEqual(SAMPLE_EXPOSURES.map((e) => `${e.tNumerator}/${e.tDenominator}`));
  });

  it('每个真值区在至少一张曝光上有效（含短长曝覆盖）', () => {
    const scene = getHdrSampleScene();
    for (const zone of TRUTH_ZONES) {
      const p = zone.plainPoint.y * scene.width + zone.plainPoint.x;
      const codes = scene.grays.map((g) => g[p]);
      expect(codes.some((z) => isValidCode(z))).toBe(true);
    }
  });

  it('强光源补丁在三张曝光全部饱和，融合后恰好 64 个无资料像素且不补黑', async () => {
    const frames = await materializeSampleFrames();
    const scene = getHdrSampleScene();
    for (const g of scene.grays) {
      for (let y = MISSING_PATCH.y0; y < MISSING_PATCH.y1; y++) {
        for (let x = MISSING_PATCH.x0; x < MISSING_PATCH.x1; x++) {
          expect(g[y * scene.width + x]).toBe(255);
        }
      }
    }
    const fusion = fuseExposureGroup(frames, 0);
    expect(fusion.missingCount).toBe((MISSING_PATCH.x1 - MISSING_PATCH.x0) * (MISSING_PATCH.y1 - MISSING_PATCH.y0));
    for (let y = MISSING_PATCH.y0; y < MISSING_PATCH.y1; y++) {
      for (let x = MISSING_PATCH.x0; x < MISSING_PATCH.x1; x++) {
        expect(fusion.measured[y * scene.width + x]).toBe(0);
        expect(Number.isNaN(fusion.h[y * scene.width + x])).toBe(true);
      }
    }
  });

  it('融合 H 保留码值量化偏差（非零）且贴近真值；W=20 覆盖实际融合 maxH', async () => {
    const frames = await materializeSampleFrames();
    const fusion = fuseExposureGroup(frames, 0);
    for (const zone of TRUTH_ZONES) {
      const p = zone.plainPoint.y * fusion.width + zone.plainPoint.x;
      const H = fusion.h[p];
      const bias = H - zone.truthH;
      expect(bias).not.toBe(0); // 量化偏差真实存在
      expect(Math.abs(bias) / zone.truthH).toBeLessThan(0.02);
    }
    expect(fusion.maxH).not.toBeNull();
    expect(fusion.maxH!).toBeLessThanOrEqual(20);
    expect(checkWhitePoint(20, fusion).ok).toBe(true);
    expect(checkWhitePoint(19, fusion).ok).toBe(false);
  });

  it('两条曲线在样本保护对（d=0.02）上均合格，实算级差贴近真值理论值', async () => {
    const frames = await materializeSampleFrames();
    const fusion = fuseExposureGroup(frames, 0);
    const pairs = sampleProtectionPairs(0);
    for (const id of ['reinhard-normalized', 'log-normalized'] as const) {
      const spec = makeCurveSpec(id, 20);
      const verdicts = evaluatePairs(pairs, fusion, spec);
      expect(verdicts.every((v) => v.pass)).toBe(true);
      const dark = verdicts.find((v) => v.pairId.endsWith(':dark'))!;
      const bright = verdicts.find((v) => v.pairId.endsWith(':bright'))!;
      if (id === 'reinhard-normalized') {
        expect(dark.actualDiff).toBeCloseTo(0.07955, 2);
        expect(bright.actualDiff).toBeCloseTo(0.04545, 2);
      } else {
        expect(dark.actualDiff).toBeCloseTo(0.02858, 2);
        expect(bright.actualDiff).toBeCloseTo(0.21239, 2);
      }
    }
  });

  it('grayToRgba 生成不透明灰度 RGBA', () => {
    const scene = getHdrSampleScene();
    const rgba = grayToRgba(scene.grays[0], scene.width, scene.height);
    expect(rgba[3]).toBe(255);
    expect(rgba[0]).toBe(scene.grays[0][0]);
  });
});

/* ---------------- 7. 导出 JSON 携带原 H/权重/曲线/保护对 ---------------- */

describe('HDR 导出清单', () => {
  it('逐像素保留原浮点 H 与来源权重，无资料 h=null 且记录白点覆盖与曲线公式', async () => {
    const frames = await materializeSampleFrames();
    const fusion: FusionResult = fuseExposureGroup(frames, 0);
    const spec = makeCurveSpec('reinhard-normalized', 20);
    const mapped = applyToneCurve(fusion, spec);
    const pairs = sampleProtectionPairs(0);
    const verdicts = evaluatePairs(pairs, fusion, spec);
    const display = mapToDisplay8(mapped);
    const png = new PNG({ width: display.width, height: display.height });
    png.data = Buffer.from(display.rgba);
    const decoded = PNG.sync.read(PNG.sync.write(png));
    const gray = new Uint8Array(display.width * display.height);
    const alpha = new Uint8Array(gray.length);
    for (let p = 0; p < gray.length; p++) {
      gray[p] = decoded.data[p * 4];
      alpha[p] = decoded.data[p * 4 + 3];
    }
    const readback = quantizationReadback(mapped, gray, alpha);
    const manifest = buildHdrManifest({
      frames, fusion, spec, pairs, verdicts, confirmation: null, readback, createdAt: '2026-12-04T00:00:00.000Z',
    });

    expect(manifest.format).toBe('registered-exposure-hdr-manifest');
    expect(manifest.frames).toHaveLength(3);
    expect(manifest.fusion.pixels).toHaveLength(fusion.width * fusion.height);
    expect(manifest.fusion.missingCount).toBe(64);
    const missingPixel = manifest.fusion.pixels.find((px) => !px.measured)!;
    expect(missingPixel.h).toBeNull();
    expect(missingPixel.weights.every((w) => w === 0)).toBe(true);
    const measuredPixel = manifest.fusion.pixels.find((px) => px.measured)!;
    expect(measuredPixel.h).not.toBeNull();
    expect(measuredPixel.weights).toHaveLength(3);
    expect(manifest.curve.formula).toBe(CURVE_FORMULAS[spec.id]);
    expect(manifest.whitePoint.coversMaxH).toBe(true);
    expect(manifest.protectionPairs).toHaveLength(2);
    expect(manifest.quantization.readbackMaxAbsDiff).toBeLessThanOrEqual(1 / 255 + 1e-12);
    expect(manifest.confirmation).toBeNull();
    expect(frames[0].sampleId).toBe(HDR_SAMPLE_ID);
  });
});
