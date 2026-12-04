import type { FftArrayInfo, GrayImage } from './types';

/** 不小于 n 的最小 2 的幂（FFT 准备长度）。 */
export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/**
 * 原地迭代 radix-2 FFT，支持任意步长（用于 2D 的行/列变换，避免拷贝）。
 * 约定：invert=false 为正变换 X[k]=Σ x[n]·exp(-i·2πkn/N)；
 *       invert=true 为逆变换（角度取反并除以 N）。
 * re/im 为长度至少 off + n*stride 的 Float64Array。
 */
export function fft1dStrided(
  re: Float64Array,
  im: Float64Array,
  off: number,
  stride: number,
  n: number,
  invert: boolean,
): void {
  if (n === 1) return;
  if ((n & (n - 1)) !== 0) throw new Error(`FFT 长度必须是 2 的幂，收到 ${n}`);

  // 位逆序置换
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const pi = off + i * stride;
      const pj = off + j * stride;
      const tr = re[pi]; re[pi] = re[pj]; re[pj] = tr;
      const ti = im[pi]; im[pi] = im[pj]; im[pj] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (invert ? 1 : -1) * (2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < half; k++) {
        const p1 = off + (i + k) * stride;
        const p2 = off + (i + k + half) * stride;
        const ur = re[p1];
        const ui = im[p1];
        const vr = re[p2] * cr - im[p2] * ci;
        const vi = re[p2] * ci + im[p2] * cr;
        re[p1] = ur + vr;
        im[p1] = ui + vi;
        re[p2] = ur - vr;
        im[p2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }

  if (invert) {
    const inv = 1 / n;
    for (let i = 0; i < n; i++) {
      const p = off + i * stride;
      re[p] *= inv;
      im[p] *= inv;
    }
  }
}

/** 2D FFT：先逐行（步长 1）后逐列（步长 lx）。invert 时两个方向都做逆变换。 */
export function fft2d(re: Float64Array, im: Float64Array, lx: number, ly: number, invert: boolean): void {
  for (let y = 0; y < ly; y++) {
    fft1dStrided(re, im, y * lx, 1, lx, invert);
  }
  for (let x = 0; x < lx; x++) {
    fft1dStrided(re, im, x, lx, ly, invert);
  }
}

export interface CorrelationResult {
  /** 逆变换后的线性互相关实部，行优先 [ly*lx]；索引 (l,k) = l*lx+k。 */
  corr: Float64Array;
  lx: number;
  ly: number;
  arrays: FftArrayInfo[];
  fft1dCalls: number;
  butterflyEstimate: number;
  prepMs: number;
  fftMs: number;
  maxImag: number;
}

function arrayInfo(name: string, dtype: string, length: number, note: string): FftArrayInfo {
  const bytes = dtype === 'Float64' ? length * 8 : dtype === 'Uint8' ? length : dtype === 'BigInt64' ? length * 8 : length * 4;
  return { name, dtype, length, bytes, note };
}

/**
 * 用 FFT 计算 A 与 B 的线性互相关 C(dx,dy)：
 *   C(dx,dy) = Σ_{重叠像素} A[x,y]·B[x-dx, y-dy]
 * 做法：把 B 双向翻转成 Bf，对零填充后的 A 与 Bf 做 2D FFT 卷积。
 * 填充长度取 Lx >= Aw+Bw-1、Ly >= Ah+Bh-1 的最小 2 的幂，
 * 因此循环相关混叠不会进入结果；零填充区本身不参与任何真实重叠计数。
 *
 * 卷积结果索引映射：C(dx,dy) 位于 conv[dy + Bh - 1, dx + Bw - 1]。
 */
export function computeCorrelation(a: GrayImage, b: GrayImage): CorrelationResult {
  const t0 = performance.now();
  const lx = nextPow2(a.width + b.width - 1);
  const ly = nextPow2(a.height + b.height - 1);
  const cells = lx * ly;

  // 驻留数组（求值阶段同时存在的主要 typed array）。
  const ar = new Float64Array(cells);
  const ai = new Float64Array(cells);
  const br = new Float64Array(cells);
  const bi = new Float64Array(cells);

  for (let y = 0; y < a.height; y++) {
    const srcRow = y * a.width;
    const dstRow = y * lx;
    for (let x = 0; x < a.width; x++) {
      ar[dstRow + x] = a.data[srcRow + x];
    }
  }
  // B 双向翻转后放在填充数组原点。
  for (let by = 0; by < b.height; by++) {
    const srcRow = by * b.width;
    const fy = b.height - 1 - by;
    const dstRow = fy * lx;
    for (let bx = 0; bx < b.width; bx++) {
      const fx = b.width - 1 - bx;
      br[dstRow + fx] = b.data[srcRow + bx];
    }
  }
  const prepMs = performance.now() - t0;

  const t1 = performance.now();
  // 两次正变换（FFT 初次成本不可省略：包含位逆序与全部蝶形）。
  fft2d(ar, ai, lx, ly, false);
  fft2d(br, bi, lx, ly, false);
  // 频域点乘 = 卷积：CR = AR*BR - AI*BI；CI = AR*BI + AI*BR。
  for (let i = 0; i < cells; i++) {
    const arR = ar[i];
    const arI = ai[i];
    const brR = br[i];
    const brI = bi[i];
    ar[i] = arR * brR - arI * brI;
    ai[i] = arR * brI + arI * brR;
  }
  // 一次逆变换得到线性卷积（内部按长度归一化）。
  fft2d(ar, ai, lx, ly, true);
  const fftMs = performance.now() - t1;

  let maxImag = 0;
  for (let i = 0; i < cells; i++) {
    const v = Math.abs(ai[i]);
    if (v > maxImag) maxImag = v;
  }

  const log2x = Math.log2(lx);
  const log2y = Math.log2(ly);
  // 每次 2D FFT 的 1D 调用：ly 个行变换 + lx 个列变换；共 3 次 2D（A 正、Bf 正、乘积逆）。
  const fft1dCalls = 3 * (ly + lx);
  const butterflyEstimate = 3 * (ly * (lx / 2) * log2x + lx * (ly / 2) * log2y);

  const arrays: FftArrayInfo[] = [
    arrayInfo('A.pad.re', 'Float64', cells, `A 灰度零填充到 ${lx}×${ly}（正变换实部，逆变换后承载卷积结果）`),
    arrayInfo('A.pad.im', 'Float64', cells, 'A 填充数组虚部'),
    arrayInfo('Bflip.pad.re', 'Float64', cells, 'B 双向翻转 Bf 后零填充（正变换实部）'),
    arrayInfo('Bflip.pad.im', 'Float64', cells, 'Bf 填充数组虚部'),
    arrayInfo('A.gray', 'Uint8', a.width * a.height, 'A 原始 8 位灰度驻留'),
    arrayInfo('B.gray', 'Uint8', b.width * b.height, 'B 原始 8 位灰度驻留'),
  ];

  return {
    corr: ar,
    lx,
    ly,
    arrays,
    fft1dCalls,
    butterflyEstimate: Math.round(butterflyEstimate),
    prepMs: Math.round(prepMs * 100) / 100,
    fftMs: Math.round(fftMs * 100) / 100,
    maxImag,
  };
}

/** 二维平方积分图（前缀和），用于 O(1) 取任意重叠矩形内 Σ gray²。 */
export function buildSquareIntegral(g: GrayImage): Float64Array {
  const stride = g.width + 1;
  const p = new Float64Array((g.height + 1) * stride);
  for (let y = 0; y < g.height; y++) {
    let rowSum = 0;
    const srcRow = y * g.width;
    const outRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < g.width; x++) {
      const v = g.data[srcRow + x];
      rowSum += v * v;
      p[outRow + x + 1] = p[prevRow + x + 1] + rowSum;
    }
  }
  return p;
}

/** 积分图矩形和（区间 [x0,x1) × [y0,y1)）。 */
export function integralRect(p: Float64Array, stride: number, x0: number, y0: number, x1: number, y1: number): number {
  return p[y1 * stride + x1] - p[y0 * stride + x1] - p[y1 * stride + x0] + p[y0 * stride + x0];
}
