// 全局单调显示曲线与保护对裁决（纯函数）。
// 两条可验证全局曲线，均满足 F(0)=0、F(W)=1、在 [0,W] 上严格单调递增；
// 所有有效像素用同一条曲线，未测区输出 NaN（显示透明），不做任何局部调整。

import type {
  ConfirmationRecord,
  DisplayImage8,
  FusionResult,
  ProtectionPair,
  ProtectionVerdict,
  ToneCurveId,
  ToneCurveSpec,
  ToneMappedImage,
} from './types';

export const CURVE_FORMULAS: Record<ToneCurveId, string> = {
  //  Reinhard 归一化：暗差更大、高亮更挤。
  'reinhard-normalized': 'F(H) = (H/(1+H)) / (W/(1+W))',
  // 对数归一化：高亮层次更多、暗差较小。
  'log-normalized': 'F(H) = log(1+H) / log(1+W)',
};

export const CURVE_LABELS: Record<ToneCurveId, string> = {
  'reinhard-normalized': 'Reinhard 归一化（暗差大 / 高亮挤）',
  'log-normalized': '对数归一化（高亮层次多 / 暗差小）',
};

/** 单点曲线值；H 必须为有限非负数。 */
export function curveValue(id: ToneCurveId, h: number, w: number): number {
  if (!(w > 0) || !Number.isFinite(w)) throw new Error(`白点 W 必须为正有限数：${w}`);
  if (!(h >= 0) || !Number.isFinite(h)) throw new Error(`H 必须为有限非负数：${h}`);
  if (h > w) {
    // W 必须覆盖所有有效 H；越过 W 说明白点不合规，而非偷偷裁切。
    throw new Error(`H=${h} 超过白点 W=${w}，请先提高 W 再映射`);
  }
  if (id === 'reinhard-normalized') {
    return (h / (1 + h)) / (w / (1 + w));
  }
  return Math.log1p(h) / Math.log1p(w);
}

/** 白点合规性：W 为正且不小于所有有效（实测）H。 */
export function checkWhitePoint(w: number, fusion: FusionResult): { ok: boolean; reason: string } {
  if (!(w > 0) || !Number.isFinite(w)) return { ok: false, reason: 'W 必须为正有限数' };
  if (fusion.maxH !== null && w < fusion.maxH) {
    return { ok: false, reason: `W=${w} 小于实际融合最大 H=${fusion.maxH}，不能覆盖全部实测像素` };
  }
  return { ok: true, reason: `W=${w} 覆盖全部 ${fusion.measuredCount} 个实测像素（maxH=${fusion.maxH ?? '—'}）` };
}

export function makeCurveSpec(id: ToneCurveId, w: number): ToneCurveSpec {
  return { id, w, formula: CURVE_FORMULAS[id] };
}

/** 用同一条全局曲线映射整幅融合稿；无资料位置输出 NaN。 */
export function applyToneCurve(fusion: FusionResult, spec: ToneCurveSpec): ToneMappedImage {
  const wp = checkWhitePoint(spec.w, fusion);
  if (!wp.ok) throw new Error(wp.reason);
  const n = fusion.width * fusion.height;
  const values = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    if (fusion.measured[p] !== 1) {
      values[p] = Number.NaN;
    } else {
      values[p] = curveValue(spec.id, fusion.h[p], spec.w);
    }
  }
  return {
    width: fusion.width,
    height: fusion.height,
    values,
    measured: fusion.measured,
    spec,
    fusionSignature: fusion.groupSignature,
  };
}

/** 两个 H 在指定曲线上的实际输出级差（用于向用户解释明窗/暗墙两处真实级差）。 */
export function outputGap(id: ToneCurveId, hLow: number, hHigh: number, w: number): number {
  return curveValue(id, hHigh, w) - curveValue(id, hLow, w);
}

function pixelIndex(fusion: FusionResult, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= fusion.width || y >= fusion.height) {
    throw new Error(`像素坐标越界：(${x},${y})，尺寸 ${fusion.width}×${fusion.height}`);
  }
  return y * fusion.width + x;
}

/**
 * 裁决单个保护对：要求 H 低者输出严格更低且输出差不小于 d。
 * 任一点无资料即不合格；不允许为凑对照而局部改变曲线。
 */
export function evaluatePair(pair: ProtectionPair, fusion: FusionResult, spec: ToneCurveSpec): ProtectionVerdict {
  const pa = pixelIndex(fusion, pair.a.x, pair.a.y);
  const pb = pixelIndex(fusion, pair.b.x, pair.b.y);
  const aMeasured = fusion.measured[pa] === 1;
  const bMeasured = fusion.measured[pb] === 1;
  const hA = aMeasured ? fusion.h[pa] : Number.NaN;
  const hB = bMeasured ? fusion.h[pb] : Number.NaN;

  if (!aMeasured || !bMeasured) {
    return {
      pairId: pair.id,
      bothMeasured: false,
      hA, hB,
      orderOk: false,
      outA: Number.NaN,
      outB: Number.NaN,
      actualDiff: Number.NaN,
      d: pair.d,
      pass: false,
      reason: !aMeasured && !bMeasured ? '两个参考像素均为无资料区' : `像素 ${!aMeasured ? 'A' : 'B'} 位于无资料区`,
    };
  }

  const outA = curveValue(spec.id, hA, spec.w);
  const outB = curveValue(spec.id, hB, spec.w);
  const orderOk = hA < hB; // 严格更低：等 H 也不满足“严格”
  const actualDiff = outB - outA;
  const pass = orderOk && actualDiff >= pair.d;

  let reason: string;
  if (!orderOk) {
    reason = `H 顺序不成立：H(A)=${hA.toFixed(5)} ≥ H(B)=${hB.toFixed(5)}，暗色参考必须是 H 较低者`;
  } else if (actualDiff < pair.d) {
    reason = `实际输出差 ${actualDiff.toFixed(5)} 小于要求 d=${pair.d}（不得局部改曲线，可调全局 W/曲线后重判）`;
  } else {
    reason = `合格：H(A)=${hA.toFixed(5)} < H(B)=${hB.toFixed(5)}，输出差 ${actualDiff.toFixed(5)} ≥ d=${pair.d}`;
  }

  return { pairId: pair.id, bothMeasured: true, hA, hB, orderOk, outA, outB, actualDiff, d: pair.d, pass, reason };
}

/** 批量裁决；只有所有对合格才整体通过。 */
export function evaluatePairs(
  pairs: ProtectionPair[],
  fusion: FusionResult,
  spec: ToneCurveSpec,
): ProtectionVerdict[] {
  return pairs.map((pair) => evaluatePair(pair, fusion, spec));
}

/** 组装确认显示记录；allPass 仅当存在保护对且全部合格。 */
export function buildConfirmation(args: {
  fusion: FusionResult;
  spec: ToneCurveSpec;
  pairs: ProtectionPair[];
  at: number;
  id: string;
}): ConfirmationRecord {
  const { fusion, spec, pairs } = args;
  const verdicts = evaluatePairs(pairs, fusion, spec);
  const allPass = pairs.length > 0 && verdicts.every((v) => v.pass);
  // 设计级差取暗/亮两条参考对的实际映射输出差（由实现固定，不向用户索取算法决定）。
  const darkPair = pairs.find((pair) => pair.id.endsWith(':dark')) ?? pairs[0] ?? null;
  const brightPair = pairs.find((pair) => pair.id.endsWith(':bright')) ?? pairs[1] ?? null;
  const gapOf = (pair: ProtectionPair | null): number | null => {
    if (!pair) return null;
    const v = verdicts.find((x) => x.pairId === pair.id);
    return v && v.bothMeasured ? v.actualDiff : null;
  };
  return {
    id: args.id,
    at: args.at,
    groupSignature: fusion.groupSignature,
    fusionSignature: fusion.groupSignature,
    curve: { ...spec },
    pairIds: pairs.map((p) => p.id),
    verdicts,
    allPass,
    designGaps: { dark: gapOf(darkPair), bright: gapOf(brightPair) },
  };
}

/** 最近整数映到 8 位；未测区 alpha=0 透明，实测区 alpha=255。 */
export function mapToDisplay8(mapped: ToneMappedImage): DisplayImage8 {
  const n = mapped.width * mapped.height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (mapped.measured[p] !== 1) {
      rgba[i] = 0;
      rgba[i + 1] = 0;
      rgba[i + 2] = 0;
      rgba[i + 3] = 0; // 未测区透明，绝不补黑冒充实测
      continue;
    }
    const v = mapped.values[p];
    const clamped = v < 0 ? 0 : v > 1 ? 1 : v;
    const g = Math.round(clamped * 255); // 最近整数
    rgba[i] = g;
    rgba[i + 1] = g;
    rgba[i + 2] = g;
    rgba[i + 3] = 255;
  }
  return { width: mapped.width, height: mapped.height, rgba };
}

/**
 * 导出后重读核查：从 8 位成品反推，与映射浮点值比较，最大绝对差不得超过 1/255。
 * readback 为成品 PNG 解码出的灰度（实测区）；无资料区单独核对 alpha。
 */
export function quantizationReadback(
  mapped: ToneMappedImage,
  readbackGray: Uint8Array | Uint8ClampedArray,
  readbackAlpha: Uint8Array | Uint8ClampedArray,
): { ok: boolean; maxAbsDiff: number; tolerance: number; checked: number; firstBad: string | null } {
  const tolerance = 1 / 255;
  let maxAbsDiff = 0;
  let checked = 0;
  let firstBad: string | null = null;
  const n = mapped.width * mapped.height;
  for (let p = 0; p < n; p++) {
    const x = p % mapped.width;
    const y = Math.floor(p / mapped.width);
    if (mapped.measured[p] !== 1) {
      if (readbackAlpha[p] !== 0 && !firstBad) firstBad = `(${x},${y}) 无资料区 alpha=${readbackAlpha[p]}，应为 0`;
      continue;
    }
    if (readbackAlpha[p] !== 255 && !firstBad) firstBad = `(${x},${y}) 实测区 alpha=${readbackAlpha[p]}，应为 255`;
    const back = readbackGray[p] / 255;
    const diff = Math.abs(back - mapped.values[p]);
    checked++;
    if (diff > maxAbsDiff) maxAbsDiff = diff;
    if (diff > tolerance + 1e-12 && !firstBad) firstBad = `(${x},${y}) 量化差 ${diff.toFixed(6)} 超过 1/255`;
  }
  return { ok: firstBad === null, maxAbsDiff, tolerance, checked, firstBad };
}
