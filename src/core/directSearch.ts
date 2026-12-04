import type {
  CandidateCell,
  GrayImage,
  SearchConfig,
  SearchDiagnostics,
  SearchRun,
} from './types';
import { overlapRect, rangePositionCount, validateConfig, noCandidateReason } from './geometry';
import { bestOf, rankCandidates } from './adjudicate';
import { uid } from './prng';

/** 协作式取消令牌：取消只停止搜索，不触碰任何源图像。 */
export class CancelToken {
  cancelled = false;
  cancel(): void {
    this.cancelled = true;
  }
  throwIfCancelled(): void {
    if (this.cancelled) throw new SearchCancelledError();
  }
}

export class SearchCancelledError extends Error {
  constructor() {
    super('搜索已取消');
    this.name = 'SearchCancelledError';
  }
}

export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** 单个候选的直接像素评分：只遍历两图真实交叠像素。 */
export function scoreCandidateDirect(
  a: GrayImage,
  b: GrayImage,
  dx: number,
  dy: number,
): CandidateCell {
  const ov = overlapRect(a.width, a.height, b.width, b.height, dx, dy);
  if (ov.count === 0) {
    return {
      dx, dy, overlap: ov, n: 0, eligible: false, ssd: null, meanSsd: null, engine: 'direct',
    };
  }
  let ssd = 0;
  const ad = a.data;
  const bd = b.data;
  const aw = a.width;
  const bw = b.width;
  for (let y = 0; y < ov.height; y++) {
    let ai = (ov.aY0 + y) * aw + ov.aX0;
    let bi = (ov.bY0 + y) * bw + ov.bX0;
    for (let x = 0; x < ov.width; x++, ai++, bi++) {
      const d = ad[ai] - bd[bi];
      ssd += d * d;
    }
  }
  return {
    dx,
    dy,
    overlap: ov,
    n: ov.count,
    eligible: true, // 由调用方按 minOverlap 再判定
    ssd,
    meanSsd: ssd / ov.count,
    engine: 'direct',
  };
}

export interface DirectSearchOptions {
  a: GrayImage;
  b: GrayImage;
  config: SearchConfig;
  kind?: SearchRun['kind'];
  signature: string;
  center?: { dx: number; dy: number };
  token?: CancelToken;
  onProgress?: (p: { done: number; total: number; pixelPairs: number }) => void;
  /** 每扫描多少个候选让出一次事件循环（保持 UI 可拖动/可取消）。 */
  yieldEvery?: number;
  createdAt?: number;
}

/**
 * 逐候选扫描的直接参考实现：对每个偏移遍历真实重叠像素计算 SSD 分子。
 * 这是裁决基准；FFT 路径的最终结果必须与它同一裁决。
 */
export async function directSearch(opts: DirectSearchOptions): Promise<SearchRun> {
  const config = validateConfig(opts.config);
  const total = rangePositionCount(config);
  const yieldEvery = opts.yieldEvery ?? 256;
  const started = (globalThis.performance?.now?.() ?? Date.now());
  const cells: CandidateCell[] = [];
  let pixelPairs = 0;
  let done = 0;
  let maxOverlap = 0;
  let feasibleCount = 0;

  for (let dy = config.dyMin; dy <= config.dyMax; dy++) {
    for (let dx = config.dxMin; dx <= config.dxMax; dx++) {
      opts.token?.throwIfCancelled();
      const cell = scoreCandidateDirect(opts.a, opts.b, dx, dy);
      maxOverlap = Math.max(maxOverlap, cell.n);
      if (cell.n < config.minOverlap) {
        cell.eligible = false;
        cell.ssd = null;
        cell.meanSsd = null;
      } else {
        feasibleCount++;
        pixelPairs += cell.n;
      }
      cells.push(cell);
      done++;
      if (done % yieldEvery === 0) {
        opts.onProgress?.({ done, total, pixelPairs });
        await yieldToUi();
        opts.token?.throwIfCancelled();
      }
    }
  }
  opts.onProgress?.({ done: total, total, pixelPairs });

  const ranked = rankCandidates(cells);
  const best = bestOf(ranked);
  const timingMs = (globalThis.performance?.now?.() ?? Date.now()) - started;
  const excludedCount = total - feasibleCount;
  const diagnostics: SearchDiagnostics = {
    engine: 'direct',
    totalPositions: total,
    eligibleCount: feasibleCount,
    excludedCount,
    pixelPairEvaluations: pixelPairs,
    timingMs: Math.round(timingMs * 100) / 100,
  };

  return {
    id: uid('run'),
    kind: opts.kind ?? 'direct-full',
    signature: opts.signature,
    config,
    center: opts.center,
    cells,
    ranked,
    best,
    feasibleCount,
    totalPositions: total,
    reason: best ? null : noCandidateReason(config, maxOverlap, feasibleCount),
    diagnostics,
    createdAt: opts.createdAt ?? Date.now(),
  };
}
