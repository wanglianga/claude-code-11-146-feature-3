import type { CandidateCell, GrayImage, SearchConfig, SearchRun } from './types';
import {
  overlapRect,
  rangePositionCount,
  validateConfig,
  noCandidateReason,
} from './geometry';
import { bestOf, rankCandidates } from './adjudicate';
import {
  buildSquareIntegral,
  computeCorrelation,
  integralRect,
} from './fft';
import { scoreCandidateDirect, yieldToUi, CancelToken, SearchCancelledError } from './directSearch';
import { uid } from './prng';

/** FFT 相关值回最近整数后，残差超过该阈值即认为取整不可信，对该候选直接复核。 */
export const FFT_ROUND_RESIDUAL_THRESHOLD = 0.25;

export interface FftSearchOptions {
  a: GrayImage;
  b: GrayImage;
  config: SearchConfig;
  signature: string;
  token?: CancelToken;
  onProgress?: (p: { phase: string; done: number; total: number }) => void;
  residualThreshold?: number;
  createdAt?: number;
}

/**
 * FFT 加速的全范围搜索：
 *   S(dx,dy) = Σ重叠(A-B)²
 *            = Σ重叠 A² + Σ重叠 B² − 2·C(dx,dy)
 * 两个平方项由平方积分图 O(1) 给出；乘积项由 FFT 互相关给出。
 * FFT 值先四舍五入到最近整数并核对残差；不可信候选回退逐像素直接复核。
 * 裁决仍走与直接搜索完全相同的整数交叉乘 + 平局规则。
 */
export async function fftSearch(opts: FftSearchOptions): Promise<SearchRun> {
  const config = validateConfig(opts.config);
  const threshold = opts.residualThreshold ?? FFT_ROUND_RESIDUAL_THRESHOLD;
  const total = rangePositionCount(config);
  const started = performance.now();

  opts.onProgress?.({ phase: 'fft-prepare', done: 0, total });
  await yieldToUi();
  opts.token?.throwIfCancelled();

  // FFT 初次成本（分配填充数组 + 两次正变换 + 点乘 + 逆变换）完整执行并计时。
  const corr = computeCorrelation(opts.a, opts.b);

  opts.onProgress?.({ phase: 'integral', done: 0, total });
  await yieldToUi();
  opts.token?.throwIfCancelled();

  const pa = buildSquareIntegral(opts.a);
  const pb = buildSquareIntegral(opts.b);
  const paStride = opts.a.width + 1;
  const pbStride = opts.b.width + 1;

  const cells: CandidateCell[] = [];
  let done = 0;
  let maxOverlap = 0;
  let feasibleCount = 0;
  let maxResidual = 0;
  let recheckCount = 0;
  let recheckPixelPairs = 0;
  const scoreStart = performance.now();

  for (let dy = config.dyMin; dy <= config.dyMax; dy++) {
    for (let dx = config.dxMin; dx <= config.dxMax; dx++) {
      opts.token?.throwIfCancelled();
      const ov = overlapRect(opts.a.width, opts.a.height, opts.b.width, opts.b.height, dx, dy);
      maxOverlap = Math.max(maxOverlap, ov.count);

      const base: CandidateCell = {
        dx, dy, overlap: ov, n: ov.count,
        eligible: ov.count >= config.minOverlap,
        ssd: null, meanSsd: null,
        engine: 'fft', fftResidual: null,
      };

      if (!base.eligible) {
        cells.push(base);
        done++;
        if (done % 512 === 0) {
          opts.onProgress?.({ phase: 'score', done, total });
          await yieldToUi();
          opts.token?.throwIfCancelled();
        }
        continue;
      }

      feasibleCount++;
      const sa = integralRect(pa, paStride, ov.aX0, ov.aY0, ov.aX0 + ov.width, ov.aY0 + ov.height);
      const sb = integralRect(pb, pbStride, ov.bX0, ov.bY0, ov.bX0 + ov.width, ov.bY0 + ov.height);

      // 卷积索引映射（见 fft.ts）。
      const k = dx + opts.b.width - 1;
      const l = dy + opts.b.height - 1;
      const cf = corr.corr[l * corr.lx + k];
      const cr = Math.round(cf);
      const residual = Math.abs(cf - cr);
      if (residual > maxResidual) maxResidual = residual;
      base.fftResidual = residual;

      let ssd: number;
      let engine: CandidateCell['engine'] = 'fft';
      if (residual <= threshold) {
        ssd = sa + sb - 2 * cr;
        // 数值防御：公式结果必须是非负整数；异常则回退直接复核。
        if (!Number.isSafeInteger(ssd) || ssd < 0) {
          const direct = scoreCandidateDirect(opts.a, opts.b, dx, dy);
          ssd = direct.ssd as number;
          engine = 'fft-recheck';
          recheckCount++;
          recheckPixelPairs += ov.count;
        }
      } else {
        const direct = scoreCandidateDirect(opts.a, opts.b, dx, dy);
        ssd = direct.ssd as number;
        engine = 'fft-recheck';
        recheckCount++;
        recheckPixelPairs += ov.count;
      }

      base.ssd = ssd;
      base.meanSsd = ssd / ov.count;
      base.engine = engine;
      cells.push(base);
      done++;

      if (done % 512 === 0) {
        opts.onProgress?.({ phase: 'score', done, total });
        await yieldToUi();
        opts.token?.throwIfCancelled();
      }
    }
  }

  opts.onProgress?.({ phase: 'rank', done: total, total });
  const ranked = rankCandidates(cells);
  const best = bestOf(ranked);
  const scoreMs = performance.now() - scoreStart;
  const totalMs = performance.now() - started;

  return {
    id: uid('run'),
    kind: 'fft-full',
    signature: opts.signature,
    config,
    cells,
    ranked,
    best,
    feasibleCount,
    totalPositions: total,
    reason: best ? null : noCandidateReason(config, maxOverlap, feasibleCount),
    diagnostics: {
      engine: 'fft',
      totalPositions: total,
      eligibleCount: feasibleCount,
      excludedCount: total - feasibleCount,
      // FFT 路径的“直接像素对”只有复核候选；乘积项求值单元数在 fft 诊断中体现。
      pixelPairEvaluations: recheckPixelPairs,
      timingMs: Math.round(totalMs * 100) / 100,
      fft: {
        lx: corr.lx,
        ly: corr.ly,
        padRule: `Lx=nextPow2(Aw+Bw-1)=${corr.lx}，Ly=nextPow2(Ah+Bh-1)=${corr.ly}；A 与翻转 B 零填充至 ${corr.lx}×${corr.ly}`,
        arrays: corr.arrays.concat([
          { name: 'A.sqIntegral', dtype: 'Float64', length: pa.length, bytes: pa.length * 8, note: 'A 灰度平方二维前缀和（精确整数和，未超 2^53）' },
          { name: 'B.sqIntegral', dtype: 'Float64', length: pb.length, bytes: pb.length * 8, note: 'B 灰度平方二维前缀和' },
        ]),
        fft1dCalls: corr.fft1dCalls,
        butterflyEstimate: corr.butterflyEstimate,
        prepMs: corr.prepMs,
        fftMs: corr.fftMs,
        scoreMs: Math.round(scoreMs * 100) / 100,
        totalMs: Math.round(totalMs * 100) / 100,
        maxResidual: Number(maxResidual.toExponential(3)),
        residualThreshold: threshold,
        recheckCount,
        recheckPixelPairs,
        correlationResidentCells: corr.lx * corr.ly,
      },
    },
    createdAt: opts.createdAt ?? Date.now(),
  };
}

export { SearchCancelledError };
