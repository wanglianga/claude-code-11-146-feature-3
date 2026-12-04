import { useMemo } from 'react';
import type { StitchStore } from '../state/useStitchProject';
import { scoreCandidateDirect } from '../core/directSearch';

function fmt(n: number | null | undefined): string {
  return n === null || n === undefined ? '—' : n.toLocaleString('en-US');
}

function EngineBadge({ engine, residual }: { engine?: string; residual?: number | null }) {
  if (engine === 'fft') return <span className="badge fft">FFT 相关取整</span>;
  if (engine === 'fft-recheck')
    return <span className="badge recheck">FFT 残差 {residual?.toExponential(2)} 不可信 → 直接复核</span>;
  return <span className="badge direct">逐像素直接评分</span>;
}

export default function CandidateInspector({ store }: { store: StitchStore }) {
  const { fullRun, selected, draft, sources } = store;
  const focus = selected ?? fullRun?.best ?? draft;
  const cell = fullRun?.cells.find((c) => c.dx === focus.dx && c.dy === focus.dy) ?? null;

  // 当前画布位置的实时直接评分（拖动时即时反馈；只算真实重叠）。
  const live = useMemo(() => {
    if (!sources.A || !sources.B) return null;
    return scoreCandidateDirect(sources.A.gray, sources.B.gray, draft.dx, draft.dy);
  }, [sources, draft]);
  const liveSsd = live?.ssd ?? 0;

  const shown = cell ?? (live && focus.dx === draft.dx && focus.dy === draft.dy ? { ...live, eligible: true, meanSsd: liveSsd / live.n, rank: undefined } : null);

  return (
    <section className="card">
      <h2>
        候选详情 <span className="tag">重叠框 · SSD 分子/分母</span>
      </h2>

      {!sources.A || !sources.B ? (
        <div className="faint small">请先载入两张图像。</div>
      ) : (
        <div className="col">
          <div className="row wrap">
            <span className="badge" style={{ fontSize: 13, fontFamily: 'var(--mono)' }}>
              偏移 (dx={focus.dx >= 0 ? '+' : ''}{focus.dx}, dy={focus.dy >= 0 ? '+' : ''}{focus.dy})
            </span>
            {cell?.rank !== undefined && cell.rank !== null && <span className="badge good">裁决名次 #{cell.rank + 1}</span>}
            {cell?.engine && <EngineBadge engine={cell.engine} residual={cell.fftResidual} />}
          </div>

          {shown ? (
            <div className="kv-grid">
              <span className="k">重叠世界矩形</span>
              <span className="v">
                ({shown.overlap.x0},{shown.overlap.y0}) – ({shown.overlap.x1},{shown.overlap.y1})
              </span>
              <span className="k">重叠尺寸</span>
              <span className="v">{shown.overlap.width} × {shown.overlap.height}</span>
              <span className="k">真实像素对 n（分母）</span>
              <span className="v">{fmt(shown.n)}</span>
              <span className="k">SSD 分子 S=ΣΔ²</span>
              <span className="v">{fmt(shown.ssd)}</span>
              <span className="k">分数 S/n</span>
              <span className="v">{shown.meanSsd !== null ? shown.meanSsd.toFixed(4) : '—'}</span>
              <span className="k">RMS 灰度差</span>
              <span className="v">{shown.meanSsd !== null ? Math.sqrt(shown.meanSsd).toFixed(3) : '—'}</span>
              <span className="k">A 内起点</span>
              <span className="v">({shown.overlap.aX0},{shown.overlap.aY0})</span>
              <span className="k">B 内起点</span>
              <span className="v">({shown.overlap.bX0},{shown.overlap.bY0})</span>
            </div>
          ) : (
            <div className="faint small">该偏移不在最近一次搜索范围内；拖动画布或在热图中选择候选查看。</div>
          )}

          {live && (
            <div className="status-box done" style={{ marginTop: 2 }}>
              画布当前位置 ({draft.dx}, {draft.dy}) 实时直接评分：n={live.n.toLocaleString()}，
              S={liveSsd.toLocaleString()}，S/n={live.n ? (liveSsd / live.n).toFixed(3) : '—'}
              {live.n === 0 && '（无重叠）'}
            </div>
          )}

          <div className="row wrap">
            <button
              className="small"
              onClick={() => store.actions.pickOffset(focus)}
              disabled={!sources.A || !sources.B}
            >
              移到画布查看重叠框
            </button>
            <button
              className="small good"
              onClick={() => {
                store.actions.pickOffset(focus);
                store.actions.adoptDraft('manual');
              }}
              disabled={!sources.A || !sources.B}
            >
              采用此偏移并确认
            </button>
          </div>
          <div className="faint small">裁决顺序：S/n 精确整数交叉乘 → 重叠更大 → |dx|+|dy| 更小 → dx 升序 → dy 升序。</div>
        </div>
      )}
    </section>
  );
}
