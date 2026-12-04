import type { RGBAImage } from './types';
import { unionBounds } from './geometry';

export interface CompositionResult {
  image: RGBAImage;
  /** 输出像素 (0,0) 对应的世界坐标。 */
  origin: { x: number; y: number };
  width: number;
  height: number;
  aPlacement: { outX: number; outY: number };
  bPlacement: { outX: number; outY: number };
  stats: {
    totalPixels: number;
    overlapPixels: number;
    aOnlyPixels: number;
    bOnlyPixels: number;
    holePixels: number;
  };
}

/**
 * 按题目规则合成并集包围盒：
 * - 输出范围 = 两图并集的整数包围盒；
 * - 非重叠区域沿各自原像素（直接拷贝原始 RGB/A）；
 * - 重叠区域 RGB 逐通道算术平均后四舍五入：round((A_c + B_c)/2)；
 * - 两图都未覆盖的空洞透明 (0,0,0,0)。
 * 预览与导出共用本函数，保证“预览来自原 RGB”且导出像素可重读核对。
 */
export function composeUnion(
  a: RGBAImage,
  b: RGBAImage,
  dx: number,
  dy: number,
): CompositionResult {
  const bounds = unionBounds(a.width, a.height, b.width, b.height, dx, dy);
  const W = bounds.width;
  const H = bounds.height;
  const out = new Uint8ClampedArray(W * H * 4); // 默认全透明

  // 世界坐标 -> 输出像素坐标的偏移。
  const ox = -bounds.x0;
  const oy = -bounds.y0;
  const aOutX = ox; // A 原点世界 (0,0)
  const aOutY = oy;
  const bOutX = dx + ox;
  const bOutY = dy + oy;

  const stats = { totalPixels: W * H, overlapPixels: 0, aOnlyPixels: 0, bOnlyPixels: 0, holePixels: 0 };

  for (let wy = bounds.y0; wy < bounds.y1; wy++) {
    const outY = wy + oy;
    const aY = wy; // A 世界 y == A 局部 y
    const bY = wy - dy; // B 局部 y
    const aInY = aY >= 0 && aY < a.height;
    const bInY = bY >= 0 && bY < b.height;
    for (let wx = bounds.x0; wx < bounds.x1; wx++) {
      const outX = wx + ox;
      const oi = (outY * W + outX) * 4;
      const aX = wx;
      const bX = wx - dx;
      const aIn = aInY && aX >= 0 && aX < a.width;
      const bIn = bInY && bX >= 0 && bX < b.width;

      if (aIn && bIn) {
        const ai = (aY * a.width + aX) * 4;
        const bi = (bY * b.width + bX) * 4;
        out[oi] = Math.round((a.data[ai] + b.data[bi]) / 2);
        out[oi + 1] = Math.round((a.data[ai + 1] + b.data[bi + 1]) / 2);
        out[oi + 2] = Math.round((a.data[ai + 2] + b.data[bi + 2]) / 2);
        out[oi + 3] = 255;
        stats.overlapPixels++;
      } else if (aIn) {
        const ai = (aY * a.width + aX) * 4;
        out[oi] = a.data[ai];
        out[oi + 1] = a.data[ai + 1];
        out[oi + 2] = a.data[ai + 2];
        out[oi + 3] = a.data[ai + 3];
        stats.aOnlyPixels++;
      } else if (bIn) {
        const bi = (bY * b.width + bX) * 4;
        out[oi] = b.data[bi];
        out[oi + 1] = b.data[bi + 1];
        out[oi + 2] = b.data[bi + 2];
        out[oi + 3] = b.data[bi + 3];
        stats.bOnlyPixels++;
      } else {
        stats.holePixels++; // 保持透明
      }
    }
  }

  return {
    image: { width: W, height: H, data: out },
    origin: { x: bounds.x0, y: bounds.y0 },
    width: W,
    height: H,
    aPlacement: { outX: aOutX, outY: aOutY },
    bPlacement: { outX: bOutX, outY: bOutY },
    stats,
  };
}

export interface PixelDiffReport {
  ok: boolean;
  width: number;
  height: number;
  checkedPixels: number;
  mismatches: number;
  firstMismatch?: { x: number; y: number; expected: number[]; actual: number[] };
}

/** 逐像素比较两张 RGBA（用于导出 PNG 重读后的核像素校验）。 */
export function compareRgba(expected: RGBAImage, actual: RGBAImage): PixelDiffReport {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      ok: false,
      width: actual.width,
      height: actual.height,
      checkedPixels: 0,
      mismatches: Number.MAX_SAFE_INTEGER,
      firstMismatch: { x: -1, y: -1, expected: [], actual: [] },
    };
  }
  let mismatches = 0;
  let first: PixelDiffReport['firstMismatch'];
  const n = expected.width * expected.height;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    for (let c = 0; c < 4; c++) {
      if (expected.data[i + c] !== actual.data[i + c]) {
        mismatches++;
        if (!first) {
          first = {
            x: p % expected.width,
            y: Math.floor(p / expected.width),
            expected: [expected.data[i], expected.data[i + 1], expected.data[i + 2], expected.data[i + 3]],
            actual: [actual.data[i], actual.data[i + 1], actual.data[i + 2], actual.data[i + 3]],
          };
        }
        break;
      }
    }
  }
  return {
    ok: mismatches === 0,
    width: expected.width,
    height: expected.height,
    checkedPixels: n,
    mismatches,
    firstMismatch: first,
  };
}
