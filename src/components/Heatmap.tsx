import { useEffect, useMemo, useRef, useState } from 'react';
import type { CandidateCell, IntOffset, SearchRun } from '../core/types';

/** 低分（好）绿 → 中分黄 → 高分（差）红。t∈[0,1]。 */
export function heatColor(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  const hue = 128 * (1 - x);
  return `hsl(${hue.toFixed(0)}, 72%, ${x < 0.5 ? 42 + x * 16 : 50 - (x - 0.5) * 18}%)`;
}

function colorScale(run: SearchRun): (c: CandidateCell) => string {
  const scores = run.cells.filter((c) => c.eligible && c.meanSsd !== null).map((c) => c.meanSsd as number).sort((a, b) => a - b);
  if (scores.length === 0) return () => '#2a3142';
  const min = scores[0];
  const p95 = scores[Math.min(scores.length - 1, Math.floor(scores.length * 0.95))];
  const span = Math.max(1e-9, p95 - min);
  return (c) => {
    if (!c.eligible || c.meanSsd === null) return '#202534';
    return heatColor((c.meanSsd - min) / span);
  };
}

const CELL = 8;
const PAD_L = 42;
const PAD_B = 24;
const PAD_T = 8;
const PAD_R = 8;

export function Heatmap({
  run,
  valid,
  selected,
  onPick,
}: {
  run: SearchRun | null;
  valid: boolean;
  selected: IntOffset | null;
  onPick: (o: IntOffset) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<{ dx: number; dy: number } | null>(null);

  const nx = run ? run.config.dxMax - run.config.dxMin + 1 : 0;
  const ny = run ? run.config.dyMax - run.config.dyMin + 1 : 0;
  const colorFor = useMemo(() => (run ? colorScale(run) : () => '#2a3142'), [run]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !run || nx === 0) return;
    const W = PAD_L + nx * CELL + PAD_R;
    const H = PAD_T + ny * CELL + PAD_B;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0d1119';
    ctx.fillRect(0, 0, W, H);

    const cellAt = (dx: number, dy: number): CandidateCell | undefined =>
      run.cells.find((c) => c.dx === dx && c.dy === dy);

    for (let iy = 0; iy < ny; iy++) {
      const dy = run.config.dyMin + iy;
      for (let ix = 0; ix < nx; ix++) {
        const dx = run.config.dxMin + ix;
        const c = cellAt(dx, dy);
        ctx.fillStyle = c ? colorFor(c) : '#202534';
        ctx.fillRect(PAD_L + ix * CELL, PAD_T + iy * CELL, CELL, CELL);
      }
    }

    // 最佳与选中框。
    const mark = (o: IntOffset, stroke: string, lineWidth: number) => {
      const ix = o.dx - run.config.dxMin;
      const iy = o.dy - run.config.dyMin;
      if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) return;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.strokeRect(PAD_L + ix * CELL + 0.5, PAD_T + iy * CELL + 0.5, CELL - 1, CELL - 1);
    };
    if (run.best) mark(run.best, '#ffffff', 2);
    if (selected) mark(selected, '#ff4fd8', 1.6);
    if (hover) mark(hover, 'rgba(255,255,255,.7)', 1);

    // 坐标轴刻度。
    ctx.fillStyle = '#7d8aa3';
    ctx.font = '10px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const xTick = nx > 48 ? Math.max(10, Math.ceil(nx / 9 / 10) * 10) : nx > 14 ? 5 : 1;
    for (let dx = run.config.dxMin; dx <= run.config.dxMax; dx += xTick) {
      const ix = dx - run.config.dxMin;
      ctx.fillText(String(dx), PAD_L + ix * CELL + CELL / 2, PAD_T + ny * CELL + 6);
    }
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const yTick = ny > 48 ? Math.max(10, Math.ceil(ny / 9 / 10) * 10) : ny > 14 ? 5 : 1;
    for (let dy = run.config.dyMin; dy <= run.config.dyMax; dy += yTick) {
      const iy = dy - run.config.dyMin;
      ctx.fillText(String(dy), PAD_L - 6, PAD_T + iy * CELL + CELL / 2);
    }
    // 轴名。
    ctx.fillStyle = '#5d6a82';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('dx →', PAD_L + (nx * CELL) / 2, H - 1);
    ctx.save();
    ctx.translate(11, PAD_T + (ny * CELL) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('dy →', 0, 0);
    ctx.restore();
  }, [run, nx, ny, colorFor, selected, hover]);

  const eventToOffset = (e: React.MouseEvent<HTMLCanvasElement>): IntOffset | null => {
    const canvas = canvasRef.current;
    if (!canvas || !run) return null;
    const rect = canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * canvas.width;
    const py = ((e.clientY - rect.top) / rect.height) * canvas.height;
    const ix = Math.floor((px - PAD_L) / CELL);
    const iy = Math.floor((py - PAD_T) / CELL);
    if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) return null;
    return { dx: run.config.dxMin + ix, dy: run.config.dyMin + iy };
  };

  const hoverCell = hover && run ? run.cells.find((c) => c.dx === hover.dx && c.dy === hover.dy) : null;

  return (
    <div>
      <div className="heatmap-wrap">
        {run ? (
          <canvas
            ref={canvasRef}
            className="heatmap-canvas"
            onMouseMove={(e) => setHover(eventToOffset(e))}
            onMouseLeave={() => setHover(null)}
            onClick={(e) => {
              if (!valid) return; // 旧候选已失效，不接受点选
              const o = eventToOffset(e);
              if (o) onPick(o);
            }}
            title={valid ? '点击候选偏移：移动画布并查看重叠框与 SSD 分子/分母' : '候选已失效，请重新搜索'}
          />
        ) : (
          <div className="heatmap-canvas" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-faint)', height: 220, cursor: 'default' }}>
            运行搜索后显示候选热图
          </div>
        )}
        {run && !valid && (
          <div className="heatmap-stale-mask">
            <span>旧候选已失效（源或范围已变更）· 请重新搜索</span>
          </div>
        )}
      </div>
      <div className="heatmap-hover">
        {hoverCell ? (
          hoverCell.eligible && hoverCell.ssd !== null ? (
            <>
              dx=<b>{hoverCell.dx}</b> dy=<b>{hoverCell.dy}</b> · 重叠 n={hoverCell.n.toLocaleString()} ·
              SSD={hoverCell.ssd.toLocaleString()} / {hoverCell.n} · 均值 {hoverCell.meanSsd?.toFixed(2)}
              {hoverCell.engine === 'fft-recheck' ? ' · FFT 取整复核' : hoverCell.engine === 'fft' ? ' · FFT' : ' · 直接'}
            </>
          ) : (
            <>
              dx={hoverCell.dx} dy={hoverCell.dy} · 真实重叠 {hoverCell.n} 像素 &lt; 最小重叠 {run?.config.minOverlap}，不参与裁决
            </>
          )
        ) : (
          '点击热图任意格：查看该偏移的重叠框与 SSD 分子/分母，并把画布移到该整数位'
        )}
      </div>
      <div className="heatmap-legend">
        <span>好（低分）</span>
        <div className="legend-bar" />
        <span>差（高分）· 灰格=重叠不足</span>
      </div>
    </div>
  );
}

/** 5×5 窄窗直接复核结果的迷你热图，可点击。 */
export function NarrowGrid({
  run,
  selected,
  valid = true,
  onPick,
}: {
  run: SearchRun | null;
  selected: IntOffset | null;
  valid?: boolean;
  onPick: (o: IntOffset) => void;
}) {
  const colorFor = useMemo(() => (run ? colorScale(run) : () => '#2a3142'), [run]);
  if (!run) {
    return <div className="faint small" style={{ padding: '8px 0' }}>全范围搜索后会自动围绕最佳偏移做 5×5 直接重算；也可手动触发。</div>;
  }
  if (!valid) {
    return <div className="stale-banner" style={{ marginTop: 0 }}>该 5×5 结果基于旧源/范围，已失效；请重新运行自动对齐或窄窗。</div>;
  }
  return (
    <div>
      <div className="mini-grid" style={{ gridTemplateColumns: `repeat(${run.config.dxMax - run.config.dxMin + 1}, 1fr)` }}>
        {run.cells.map((c) => {
          const isBest = run.best?.dx === c.dx && run.best?.dy === c.dy;
          const isSel = selected?.dx === c.dx && selected?.dy === c.dy;
          return (
            <button
              key={`${c.dx},${c.dy}`}
              className={`mini-cell ${isBest ? 'best' : ''} ${isSel ? 'sel' : ''}`}
              style={{ background: colorFor(c) }}
              title={`(${c.dx},${c.dy}) n=${c.n} SSD=${c.ssd ?? '—'} 均值=${c.meanSsd?.toFixed(2) ?? '—'}`}
              onClick={() => onPick({ dx: c.dx, dy: c.dy })}
            >
              {c.rank !== undefined ? c.rank : ''}
            </button>
          );
        })}
      </div>
      <div className="heatmap-hover">
        格内数字为窄窗内名次；白框=直接裁决最佳 ({run.best?.dx}, {run.best?.dy})，紫框=当前选中。
      </div>
    </div>
  );
}
