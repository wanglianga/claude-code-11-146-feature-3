import type { PreviewMode, RGBAImage } from './types';
import { composeUnion } from './compose';
import { unionBounds } from './geometry';

/** 差值预览放大倍数：人眼对小差异不敏感，×4 后裁剪到 255。 */
export const DIFF_AMPLIFY = 4;

/**
 * 构建预览像素图。所有预览模式都来自原 RGB（不是灰度得分图）：
 * - average：题目规定的重叠逐通道平均四舍五入合成；
 * - difference：重叠区显示原 RGB 通道绝对差并放大，非重叠区沿用原像素，空洞透明；
 * - flicker 不在此构建（舞台直接交替绘制两张源 Canvas）。
 */
export function buildPreviewImage(
  a: RGBAImage,
  b: RGBAImage,
  dx: number,
  dy: number,
  mode: PreviewMode,
): RGBAImage {
  if (mode === 'average' || mode === 'flicker') {
    return composeUnion(a, b, dx, dy).image;
  }

  const bounds = unionBounds(a.width, a.height, b.width, b.height, dx, dy);
  const W = bounds.width;
  const H = bounds.height;
  const out = new Uint8ClampedArray(W * H * 4);
  const ox = -bounds.x0;
  const oy = -bounds.y0;

  for (let wy = bounds.y0; wy < bounds.y1; wy++) {
    const outY = wy + oy;
    const aY = wy;
    const bY = wy - dy;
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
        for (let c = 0; c < 3; c++) {
          const d = Math.abs(a.data[ai + c] - b.data[bi + c]);
          out[oi + c] = Math.min(255, d * DIFF_AMPLIFY);
        }
        out[oi + 3] = 255;
      } else if (aIn) {
        const ai = (aY * a.width + aX) * 4;
        out[oi] = a.data[ai];
        out[oi + 1] = a.data[ai + 1];
        out[oi + 2] = a.data[ai + 2];
        out[oi + 3] = a.data[ai + 3];
      } else if (bIn) {
        const bi = (bY * b.width + bX) * 4;
        out[oi] = b.data[bi];
        out[oi + 1] = b.data[bi + 1];
        out[oi + 2] = b.data[bi + 2];
        out[oi + 3] = b.data[bi + 3];
      }
    }
  }
  return { width: W, height: H, data: out };
}
