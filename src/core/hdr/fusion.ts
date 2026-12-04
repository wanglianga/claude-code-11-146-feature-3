// 注册曝光组融合核心（纯函数，浏览器与 Node 测试共用）。
// 虚构线性传感器口径：
//   码值 z∈[0,255]，仅 z∈[1,254] 为有效样本；z=0 欠曝、z=255 饱和，不参与反推。
//   每个有效样本的场景值估计 h_i = (z/255) / t；样本权重 w_i = min(z, 255-z)。
//   同像素按权重平均 H = Σ w_i h_i / Σ w_i；所有曝光均无有效值 → 无资料（不用 0 补黑）。

import type {
  ExposureFrame,
  FusionResult,
  ValidMask,
} from './types';

/** 码值有效区间（含端点）。 */
export const MIN_VALID_CODE = 1;
export const MAX_VALID_CODE = 254;

export function isValidCode(z: number): boolean {
  return z >= MIN_VALID_CODE && z <= MAX_VALID_CODE;
}

/** 题目指定权重：min(z, 255-z)；无效码值不参与，权重按 0 处理。 */
export function sampleWeight(z: number): number {
  return isValidCode(z) ? Math.min(z, 255 - z) : 0;
}

/** 单有效样本反推的场景值 (z/255)/t。 */
export function sceneValue(z: number, t: number): number {
  return z / 255 / t;
}

/** 计算单张曝光的有效掩码与欠曝/饱和统计。 */
export function buildValidMask(frame: ExposureFrame): ValidMask {
  const n = frame.width * frame.height;
  const data = new Uint8Array(n);
  let validCount = 0;
  let underCount = 0;
  let saturatedCount = 0;
  for (let p = 0; p < n; p++) {
    const z = frame.gray[p];
    if (isValidCode(z)) {
      data[p] = 1;
      validCount++;
    } else if (z === 0) {
      underCount++;
    } else {
      saturatedCount++;
    }
  }
  return { width: frame.width, height: frame.height, data, validCount, underCount, saturatedCount };
}

/** 曝光组身份签名：帧顺序、id、曝光时间与像素指纹共同决定；换曝光必然换签名。 */
export function buildGroupSignature(frames: ExposureFrame[]): string {
  const parts = frames.map((f, i) => `${i}:${f.id}:t=${f.tNumerator}/${f.tDenominator}:fp=${f.fingerprint}`);
  return `hdr-group[${frames.length}]::` + parts.join('|');
}

/**
 * 加权融合整组曝光。
 * 要求所有帧同尺寸、同像素对齐（本模式不做多图配准）；t 必须为正有限数。
 */
export function fuseExposureGroup(frames: ExposureFrame[], createdAt: number): FusionResult {
  if (frames.length === 0) throw new Error('曝光组为空，无法融合');
  const { width, height } = frames[0];
  const n = width * height;
  for (const f of frames) {
    if (f.width !== width || f.height !== height) {
      throw new Error(`曝光尺寸不一致：${f.name} 为 ${f.width}×${f.height}，组基准为 ${width}×${height}`);
    }
    if (!(f.t > 0) || !Number.isFinite(f.t)) throw new Error(`曝光时间必须为正有限数：${f.name} t=${f.t}`);
    if (f.gray.length !== n) throw new Error(`曝光像素数与尺寸不符：${f.name}`);
  }

  const h = new Float64Array(n);
  const measured = new Uint8Array(n);
  const weightSum = new Float64Array(n);
  const sourceCount = new Uint16Array(n);
  const sourceWeights = new Float64Array(n * frames.length);

  let measuredCount = 0;
  let missingCount = 0;
  let maxH: number | null = null;
  let minH: number | null = null;

  for (let p = 0; p < n; p++) {
    let acc = 0;
    let wsum = 0;
    let cnt = 0;
    for (let k = 0; k < frames.length; k++) {
      const z = frames[k].gray[p];
      if (!isValidCode(z)) continue; // 欠曝/饱和不参与反推
      const w = sampleWeight(z);
      const sv = sceneValue(z, frames[k].t);
      acc += w * sv;
      wsum += w;
      cnt++;
      sourceWeights[p * frames.length + k] = w;
    }
    if (cnt === 0) {
      // 所有曝光均无有效值：标无资料，保留 NaN，绝不用 0 补黑。
      h[p] = Number.NaN;
      missingCount++;
    } else {
      const hv = acc / wsum;
      h[p] = hv;
      measured[p] = 1;
      weightSum[p] = wsum;
      sourceCount[p] = cnt;
      measuredCount++;
      if (maxH === null || hv > maxH) maxH = hv;
      if (minH === null || hv < minH) minH = hv;
    }
  }

  return {
    width,
    height,
    h,
    measured,
    weightSum,
    sourceCount,
    measuredCount,
    missingCount,
    maxH,
    minH,
    sourceWeights,
    groupSignature: buildGroupSignature(frames),
    frameIds: frames.map((f) => f.id),
    createdAt,
  };
}

/** 求某像素在各曝光上的来源权重明细（无效样本为 0）。 */
export function pixelSourceWeights(fusion: FusionResult, p: number): number[] {
  const k = fusion.frameIds.length;
  const out: number[] = new Array(k);
  for (let i = 0; i < k; i++) out[i] = fusion.sourceWeights[p * k + i];
  return out;
}

/** 取像素融合详情；越界返回 null。 */
export function inspectPixel(fusion: FusionResult, x: number, y: number) {
  if (x < 0 || y < 0 || x >= fusion.width || y >= fusion.height) return null;
  const p = y * fusion.width + x;
  const isMeasured = fusion.measured[p] === 1;
  return {
    x,
    y,
    measured: isMeasured,
    h: isMeasured ? fusion.h[p] : Number.NaN,
    weightSum: fusion.weightSum[p],
    sourceCount: fusion.sourceCount[p],
    weights: pixelSourceWeights(fusion, p),
  };
}
