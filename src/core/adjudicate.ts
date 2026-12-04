import type { CandidateCell } from './types';
import { manhattan } from './geometry';

/**
 * 统一裁决（直接搜索与 FFT 搜索共用，保证同一裁决）：
 * 1. 分数 S/n 先以精确整数交叉乘比较：S_a * n_b  vs  S_b * n_a（BigInt，杜绝浮点误差）；
 * 2. 平局 → 重叠像素数 n 较大者优先；
 * 3. 再平局 → |dx|+|dy| 较小；
 * 4. 再平局 → dx 升序；
 * 5. 最后 dy 升序。
 * 返回负数表示 a 优于 b。
 */
export function compareCandidate(a: CandidateCell, b: CandidateCell): number {
  if (a.ssd === null || b.ssd === null || a.n === 0 || b.n === 0) {
    // 不合格单元不参与排序；理论上 ranked 中不会出现。
    return a.n - b.n;
  }
  const left = BigInt(a.ssd) * BigInt(b.n);
  const right = BigInt(b.ssd) * BigInt(a.n);
  if (left !== right) {
    return left < right ? -1 : 1;
  }
  if (a.n !== b.n) return b.n - a.n;
  const ma = manhattan(a);
  const mb = manhattan(b);
  if (ma !== mb) return ma - mb;
  if (a.dx !== b.dx) return a.dx - b.dx;
  return a.dy - b.dy;
}

/** 对合格候选排序并写入名次；返回排序后的新数组。 */
export function rankCandidates(cells: CandidateCell[]): CandidateCell[] {
  const eligible = cells.filter((c) => c.eligible && c.ssd !== null);
  eligible.sort(compareCandidate);
  eligible.forEach((c, i) => {
    c.rank = i;
  });
  return eligible;
}

/** 从 ranked 中取最佳；空数组返回 null。 */
export function bestOf(ranked: CandidateCell[]): CandidateCell | null {
  return ranked.length > 0 ? ranked[0] : null;
}
