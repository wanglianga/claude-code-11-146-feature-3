import type { IntOffset, OverlapRect, SearchConfig, SearchRange } from './types';

/** 校验并归一化候选范围：端点必须是有限整数，min<=max。 */
export function normalizeRange(range: SearchRange): SearchRange {
  const { dxMin, dxMax, dyMin, dyMax } = range;
  const vals = [dxMin, dxMax, dyMin, dyMax];
  if (vals.some((v) => typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v))) {
    throw new Error('搜索范围必须全部是有限整数');
  }
  if (dxMin > dxMax || dyMin > dyMax) {
    throw new Error('搜索范围端点顺序错误：min 不能大于 max');
  }
  return { dxMin, dxMax, dyMin, dyMax };
}

export function validateConfig(config: SearchConfig): SearchConfig {
  const r = normalizeRange(config);
  if (!Number.isInteger(config.minOverlap) || config.minOverlap < 1) {
    throw new Error('最小重叠像素数必须是不小于 1 的整数');
  }
  return { ...r, minOverlap: config.minOverlap };
}

/** 范围内候选位置总数（含零重叠位置）。 */
export function rangePositionCount(r: SearchRange): number {
  return (r.dxMax - r.dxMin + 1) * (r.dyMax - r.dyMin + 1);
}

/** 遍历范围内全部整数偏移：dy 外层、dx 内层。 */
export function forEachOffset(r: SearchRange, fn: (dx: number, dy: number) => void): void {
  for (let dy = r.dyMin; dy <= r.dyMax; dy++) {
    for (let dx = r.dxMin; dx <= r.dxMax; dx++) {
      fn(dx, dy);
    }
  }
}

/**
 * 计算 A（原点固定 (0,0)，尺寸 aw×ah）与 B（左上角世界坐标 (dx,dy)，尺寸 bw×bh）
 * 的真实交叠矩形。只处理两图都覆盖的像素方格。
 */
export function overlapRect(
  aw: number,
  ah: number,
  bw: number,
  bh: number,
  dx: number,
  dy: number,
): OverlapRect {
  const x0 = Math.max(0, dx);
  const y0 = Math.max(0, dy);
  const x1 = Math.min(aw, dx + bw);
  const y1 = Math.min(ah, dy + bh);
  const width = Math.max(0, x1 - x0);
  const height = Math.max(0, y1 - y0);
  return {
    x0,
    y0,
    x1,
    y1,
    width,
    height,
    count: width * height,
    aX0: x0,
    aY0: y0,
    bX0: x0 - dx,
    bY0: y0 - dy,
  };
}

/** 两图并集的整数包围盒（世界坐标，半开区间）；输出 PNG 的原点即 (x0,y0)。 */
export function unionBounds(
  aw: number,
  ah: number,
  bw: number,
  bh: number,
  dx: number,
  dy: number,
): { x0: number; y0: number; x1: number; y1: number; width: number; height: number } {
  const x0 = Math.min(0, dx);
  const y0 = Math.min(0, dy);
  const x1 = Math.max(aw, dx + bw);
  const y1 = Math.max(ah, dy + bh);
  return { x0, y0, x1, y1, width: x1 - x0, height: y1 - y0 };
}

export function manhattan(o: IntOffset): number {
  return Math.abs(o.dx) + Math.abs(o.dy);
}

/** 当前配置 + 两张源图像身份的签名；任一输入变化都会改变签名，使旧候选失效。 */
export function configSignature(
  aFingerprint: string,
  bFingerprint: string,
  config: SearchConfig,
): string {
  return [
    aFingerprint || 'none',
    bFingerprint || 'none',
    config.dxMin,
    config.dxMax,
    config.dyMin,
    config.dyMax,
    config.minOverlap,
  ].join('|');
}

/** 无合格候选时给出可展示的具体原因。 */
export function noCandidateReason(config: SearchConfig, maxOverlap: number, feasible: number): string {
  const positions = rangePositionCount(config);
  if (feasible === 0) {
    return `范围内共 ${positions} 个整数偏移，但最大真实重叠仅 ${maxOverlap} 像素，小于用户指定的最小重叠 ${config.minOverlap}；没有合格候选，不输出伪对齐。请扩大搜索范围或降低最小重叠像素数。`;
  }
  return `没有满足最小重叠 ${config.minOverlap} 像素的候选（共 ${positions} 个位置）。`;
}
