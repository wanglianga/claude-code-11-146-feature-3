import { useEffect, useRef, useState } from 'react';
import type { PreviewMode } from '../core/types';
import type { RuntimeSource } from '../core/runtime';
import { overlapRect, unionBounds } from '../core/geometry';
import { buildPreviewImage, DIFF_AMPLIFY } from '../core/preview';
import type { StitchStore } from '../state/useStitchProject';

interface ViewTransform {
  scale: number;
  padX: number;
  padY: number;
}

function drawChecker(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, size: number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  for (let yy = 0; yy < Math.ceil(h / size); yy++) {
    for (let xx = 0; xx < Math.ceil(w / size); xx++) {
      ctx.fillStyle = (xx + yy) % 2 === 0 ? '#141a25' : '#0f141d';
      ctx.fillRect(x + xx * size, y + yy * size, size, size);
    }
  }
  ctx.restore();
}

function drawWorldRect(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, w: number, h: number,
  color: string, width: number, dash: number[] = [],
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function drawTag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.save();
  ctx.font = '700 12px sans-serif';
  const tw = ctx.measureText(text).width;
  const bx = x + 5;
  const by = y + 5;
  ctx.fillStyle = 'rgba(8,11,17,.82)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  roundRect(ctx, bx, by, tw + 14, 20, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, bx + 7, by + 11);
  ctx.restore();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

const MODES: { id: PreviewMode; label: string; title: string }[] = [
  { id: 'average', label: '重叠平均', title: '按导出规则：重叠 RGB 逐通道平均四舍五入' },
  { id: 'flicker', label: '闪烁对比', title: '以当前整数偏移交替显示 A 与 B 原 RGB，检查特征是否对齐' },
  { id: 'difference', label: '差值', title: `重叠区原 RGB 通道绝对差 ×${DIFF_AMPLIFY} 放大（来自原 RGB，非灰度得分图）` },
];

export default function Stage({ store }: { store: StitchStore }) {
  const { sources, draft, previewMode } = store;
  const a = sources.A;
  const b = sources.B;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<ViewTransform | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; baseDx: number; baseDy: number } | null>(null);
  const sourceCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const [dragging, setDragging] = useState(false);

  // 最新 props 供 rAF 循环读取。
  const propsRef = useRef({ a, b, draft, previewMode });
  propsRef.current = { a, b, draft, previewMode };

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !a || !b) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const getSourceCanvas = (rt: RuntimeSource): HTMLCanvasElement => {
      const key = `${rt.meta.id}:${rt.image.width}x${rt.image.height}`;
      let c = sourceCacheRef.current.get(key);
      if (!c) {
        c = document.createElement('canvas');
        c.width = rt.image.width;
        c.height = rt.image.height;
        const cctx = c.getContext('2d');
        if (cctx) cctx.putImageData(new ImageData(new Uint8ClampedArray(rt.image.data), rt.image.width, rt.image.height), 0, 0);
        sourceCacheRef.current.set(key, c);
      }
      return c;
    };

    // 平均/差值模式：预构建一次合成像素离屏画布（拖动时偏移变化会重建）。
    let offscreen: HTMLCanvasElement | null = null;
    if (previewMode !== 'flicker') {
      const preview = buildPreviewImage(a.image, b.image, draft.dx, draft.dy, previewMode);
      offscreen = document.createElement('canvas');
      offscreen.width = preview.width;
      offscreen.height = preview.height;
      const octx = offscreen.getContext('2d');
      if (octx) octx.putImageData(new ImageData(new Uint8ClampedArray(preview.data), preview.width, preview.height), 0, 0);
    }

    const renderFrame = (timeMs: number) => {
      const p = propsRef.current;
      const A = p.a;
      const B = p.b;
      if (!A || !B) return;
      const cssW = canvas.clientWidth || wrap.clientWidth;
      const cssH = canvas.clientHeight || wrap.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const bw = Math.max(1, Math.round(cssW * dpr));
      const bh = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.fillStyle = '#0b0e14';
      ctx.fillRect(0, 0, cssW, cssH);

      const bounds = unionBounds(A.image.width, A.image.height, B.image.width, B.image.height, p.draft.dx, p.draft.dy);
      const scale = Math.min((cssW - 28) / bounds.width, (cssH - 28) / bounds.height);
      const padX = (cssW - bounds.width * scale) / 2;
      const padY = (cssH - bounds.height * scale) / 2;
      viewRef.current = { scale, padX, padY };
      const sx = (wx: number) => padX + (wx - bounds.x0) * scale;
      const sy = (wy: number) => padY + (wy - bounds.y0) * scale;
      const boxW = bounds.width * scale;
      const boxH = bounds.height * scale;

      drawChecker(ctx, padX, padY, boxW, boxH, 14);

      if (p.previewMode === 'flicker') {
        const showA = Math.floor(timeMs / 300) % 2 === 0;
        const rt = showA ? A : B;
        const wx0 = showA ? 0 : p.draft.dx;
        const wy0 = showA ? 0 : p.draft.dy;
        const sc = getSourceCanvas(rt);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(sc, sx(wx0), sy(wy0), rt.image.width * scale, rt.image.height * scale);
        drawTag(ctx, showA ? 'A 原图' : 'B 原图（当前偏移）', sx(wx0), sy(wy0), showA ? '#8fc4ff' : '#ffc58a');
      } else if (offscreen) {
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(offscreen, padX, padY, boxW, boxH);
      }

      // 两图边界与真实交叠框。
      drawWorldRect(ctx, sx(0), sy(0), A.image.width * scale, A.image.height * scale, 'rgba(77,163,255,.95)', 1.6);
      drawWorldRect(ctx, sx(p.draft.dx), sy(p.draft.dy), B.image.width * scale, B.image.height * scale, 'rgba(255,159,67,.95)', 1.6);
      const ov = overlapRect(A.image.width, A.image.height, B.image.width, B.image.height, p.draft.dx, p.draft.dy);
      if (ov.count > 0) {
        ctx.fillStyle = 'rgba(251,191,36,.08)';
        ctx.fillRect(sx(ov.x0), sy(ov.y0), ov.width * scale, ov.height * scale);
        drawWorldRect(ctx, sx(ov.x0), sy(ov.y0), ov.width * scale, ov.height * scale, 'rgba(251,191,36,.95)', 1.6, [7, 4]);
      }
      drawTag(ctx, `A ${A.meta.width}×${A.meta.height}`, sx(0), sy(0), '#8fc4ff');
      drawTag(ctx, `B ${B.meta.width}×${B.meta.height}`, sx(p.draft.dx), sy(p.draft.dy), '#ffc58a');
    };

    let raf = 0;
    if (previewMode === 'flicker') {
      const loop = (t: number) => {
        renderFrame(t);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    } else {
      renderFrame(0);
    }

    const ro = new ResizeObserver(() => renderFrame(performance.now()));
    ro.observe(wrap);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [a, b, draft, previewMode]);

  const ov = a && b ? overlapRect(a.image.width, a.image.height, b.image.width, b.image.height, draft.dx, draft.dy) : null;

  return (
    <section className="card stage-card">
      <div className="stage-toolbar">
        <div className="mode-switch" role="tablist" aria-label="预览模式">
          {MODES.map((m) => (
            <button
              key={m.id}
              role="tab"
              aria-selected={previewMode === m.id}
              className={previewMode === m.id ? 'active' : ''}
              title={m.title}
              onClick={() => store.actions.setPreviewMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>
        <span className="faint small">{MODES.find((m) => m.id === previewMode)?.title}</span>
        <div className="grow" />
        <span className="badge">Canvas 像素预览 · 整数格</span>
      </div>

      <div className="stage-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          className={`stage-canvas ${dragging ? 'dragging' : ''}`}
          tabIndex={0}
          aria-label="拼接预览画布：拖动移动 B（整数像素），方向键微调，Shift+方向键步进 10"
          onPointerDown={(e) => {
            if (!a || !b) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, baseDx: draft.dx, baseDy: draft.dy };
            setDragging(true);
          }}
          onPointerMove={(e) => {
            const d = dragRef.current;
            const v = viewRef.current;
            if (!d || d.pointerId !== e.pointerId || !v) return;
            const ndx = Math.round(d.baseDx + (e.clientX - d.startX) / v.scale);
            const ndy = Math.round(d.baseDy + (e.clientY - d.startY) / v.scale);
            if (ndx !== draft.dx || ndy !== draft.dy) store.actions.updateDraft({ dx: ndx, dy: ndy });
          }}
          onPointerUp={(e) => {
            if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
            setDragging(false);
          }}
          onPointerCancel={() => {
            dragRef.current = null;
            setDragging(false);
          }}
          onKeyDown={(e) => {
            if (!a || !b) return;
            const step = e.shiftKey ? 10 : 1;
            let { dx, dy } = draft;
            if (e.key === 'ArrowLeft') dx -= step;
            else if (e.key === 'ArrowRight') dx += step;
            else if (e.key === 'ArrowUp') dy -= step;
            else if (e.key === 'ArrowDown') dy += step;
            else return;
            e.preventDefault();
            store.actions.updateDraft({ dx, dy });
          }}
        />
        <div className="stage-overlay">
          <span className="ov-chip a">A 原点 (0,0) · {a ? `${a.meta.width}×${a.meta.height}` : '—'}</span>
          <span className="ov-chip b">B 左上 ({draft.dx}, {draft.dy}) · {b ? `${b.meta.width}×${b.meta.height}` : '—'}</span>
          {ov && ov.count > 0 && (
            <span className="ov-chip ov">
              真实重叠 {ov.width}×{ov.height} = {ov.count.toLocaleString()} px · 世界矩形 ({ov.x0},{ov.y0})–({ov.x1},{ov.y1})
            </span>
          )}
          {ov && ov.count === 0 && <span className="ov-chip ov">当前偏移两图无重叠</span>}
        </div>
        <div className="stage-hint">拖动 B 或聚焦后按方向键微调（Shift ×10）· 所有位移均为整数像素</div>
      </div>
    </section>
  );
}
