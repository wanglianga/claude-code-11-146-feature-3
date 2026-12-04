import { useEffect, useMemo, useRef, useState } from 'react';
import type { HdrStore } from '../../state/useHdrProject';
import type { ExposureFrame, FusionResult, ToneMappedImage } from '../../core/hdr/types';
import { inspectPixel } from '../../core/hdr/fusion';

type ViewMode = 'display' | 'radiance' | 'frame-gray' | 'frame-mask';

/** 简单两段伪彩：暗(蓝灰) → 中(灰) → 亮(暖黄)，仅用于可视化 H，不参与任何数据。 */
function falseColor(t: number): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  if (c < 0.5) {
    const k = c / 0.5;
    return [Math.round(40 + 120 * k), Math.round(60 + 110 * k), Math.round(110 + 90 * k)];
  }
  const k = (c - 0.5) / 0.5;
  return [Math.round(160 + 80 * k), Math.round(170 + 60 * k), Math.round(200 - 170 * k)];
}

function buildDisplayRgba(mapped: ToneMappedImage): Uint8ClampedArray {
  const n = mapped.width * mapped.height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (mapped.measured[p] !== 1) {
      rgba[i + 3] = 0;
      continue;
    }
    const g = Math.round(Math.max(0, Math.min(1, mapped.values[p])) * 255);
    rgba[i] = g; rgba[i + 1] = g; rgba[i + 2] = g; rgba[i + 3] = 255;
  }
  return rgba;
}

function buildRadianceRgba(fusion: FusionResult): Uint8ClampedArray {
  const n = fusion.width * fusion.height;
  const rgba = new Uint8ClampedArray(n * 4);
  const lo = Math.log1p(fusion.minH ?? 0);
  const hi = Math.log1p(fusion.maxH ?? 1);
  const span = hi - lo || 1;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (fusion.measured[p] !== 1) {
      rgba[i + 3] = 0;
      continue;
    }
    const t = (Math.log1p(fusion.h[p]) - lo) / span;
    const [r, g, b] = falseColor(t);
    rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
  }
  return rgba;
}

function buildFrameGrayRgba(frame: ExposureFrame): Uint8ClampedArray {
  const n = frame.width * frame.height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const z = frame.gray[p];
    rgba[i] = z; rgba[i + 1] = z; rgba[i + 2] = z; rgba[i + 3] = 255;
  }
  return rgba;
}

function buildMaskRgba(frame: ExposureFrame): Uint8ClampedArray {
  const n = frame.width * frame.height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const z = frame.gray[p];
    if (z === 0) {
      rgba[i] = 56; rgba[i + 1] = 110; rgba[i + 2] = 220; // 欠曝：蓝
    } else if (z === 255) {
      rgba[i] = 224; rgba[i + 1] = 70; rgba[i + 2] = 70; // 饱和：红
    } else {
      rgba[i] = 38; rgba[i + 1] = 170; rgba[i + 2] = 120; // 有效：绿
    }
    rgba[i + 3] = 255;
  }
  return rgba;
}

const VIEW_OPTIONS: { id: ViewMode; label: string }[] = [
  { id: 'display', label: '曲线显示稿（未测透明）' },
  { id: 'radiance', label: '融合 H 伪彩（高范围）' },
  { id: 'frame-gray', label: '单曝原图灰度' },
  { id: 'frame-mask', label: '有效掩码（绿有效/蓝欠曝/红饱和）' },
];

export default function HdrStage({ store }: { store: HdrStore }) {
  const { frames, fusion, mapped, inspect, pairs } = store;
  const [view, setView] = useState<ViewMode>('display');
  const [frameIdx, setFrameIdx] = useState(0);
  const [marking, setMarking] = useState(false);
  const [pendingA, setPendingA] = useState<{ x: number; y: number } | null>(null);
  const [dDraft, setDDraft] = useState('0.02');
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const activeIdx = Math.min(frameIdx, Math.max(0, frames.length - 1));
  const rgba = useMemo<Uint8ClampedArray | null>(() => {
    if (view === 'display') return mapped ? buildDisplayRgba(mapped) : null;
    if (view === 'radiance') return fusion ? buildRadianceRgba(fusion) : null;
    const frame = frames[activeIdx];
    if (!frame) return null;
    if (view === 'frame-gray') return buildFrameGrayRgba(frame);
    return buildMaskRgba(frame);
  }, [view, mapped, fusion, frames, activeIdx]);

  const dims = fusion ?? (frames[0] ? { width: frames[0].width, height: frames[0].height } : null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !rgba || !dims) return;
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), dims.width, dims.height), 0, 0);
  }, [rgba, dims]);

  const pixelFromEvent = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !dims) return null;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * dims.width);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * dims.height);
    if (x < 0 || y < 0 || x >= dims.width || y >= dims.height) return null;
    return { x, y };
  };

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = pixelFromEvent(e);
    if (!pt) return;
    if (!marking) {
      store.actions.setInspect(pt);
      return;
    }
    if (!pendingA) {
      setPendingA(pt);
    } else {
      const d = Number(dDraft);
      store.actions.addPair(pendingA, pt, d);
      setPendingA(null);
    }
  };

  const inspectInfo = fusion && inspect ? inspectPixel(fusion, inspect.x, inspect.y) : null;

  return (
    <section className="card hdr-stage-card">
      <div className="stage-toolbar">
        <div className="mode-switch" role="tablist" aria-label="HDR 视图">
          {VIEW_OPTIONS.map((o) => (
            <button
              key={o.id}
              role="tab"
              aria-selected={view === o.id}
              className={view === o.id ? 'active' : ''}
              onClick={() => setView(o.id)}
            >
              {o.label}
            </button>
          ))}
        </div>
        {(view === 'frame-gray' || view === 'frame-mask') && frames.length > 0 && (
          <select className="hdr-select" value={activeIdx} onChange={(e) => setFrameIdx(Number(e.target.value))}>
            {frames.map((f, i) => (
              <option key={f.id} value={i}>
                #{i + 1} {f.name}（t={f.tNumerator}/{f.tDenominator}）
              </option>
            ))}
          </select>
        )}
        <div className="grow" />
        <button className={marking ? 'primary small' : 'small'} onClick={() => { setMarking((v) => !v); setPendingA(null); }}>
          {marking ? '结束标注' : '标注保护对'}
        </button>
      </div>

      <div className="hdr-stage-wrap" ref={wrapRef}>
        {rgba && dims ? (
          <canvas
            ref={canvasRef}
            className="hdr-canvas"
            onClick={handleClick}
            aria-label="HDR 像素画布：点击查看像素；标注模式下依次点选暗点 A 与亮点 B"
          />
        ) : (
          <div className="drop-hint">尚无曝光组，请在左侧载入样本或导入同尺寸灰度 PNG。</div>
        )}
        {marking && (
          <div className="mark-banner">
            {pendingA ? `已选暗点 A=(${pendingA.x},${pendingA.y})，再点一个亮点 B 完成保护对` : '标注模式：先点较暗参考像素 A'}
            <label className="mark-d">
              d=
              <input type="number" step="0.005" min="0.001" max="1" value={dDraft} onChange={(e) => setDDraft(e.target.value)} />
            </label>
            <button className="tiny ghost" onClick={() => { setMarking(false); setPendingA(null); }}>取消</button>
          </div>
        )}
      </div>

      <div className="hdr-inspect">
        {inspectInfo ? (
          <div>
            <b>像素 ({inspectInfo.x},{inspectInfo.y})</b>：
            {inspectInfo.measured ? (
              <>
                融合 <span className="mono">H={inspectInfo.h.toFixed(6)}</span>，权重和 {inspectInfo.weightSum.toFixed(0)}，
                来源 {inspectInfo.sourceCount}/{frames.length} 张；各曝码值/权重
                <span className="mono">
                  [
                  {frames.map((f, i) => `${f.gray[inspectInfo.y * f.width + inspectInfo.x]}/w${inspectInfo.weights[i].toFixed(0)}`).join(', ')}
                  ]
                </span>
              </>
            ) : (
              <span className="verify-bad">无资料：所有曝光在该像素均欠曝或饱和，未用 0 补黑</span>
            )}
          </div>
        ) : (
          <span className="faint small">点击画布查看该像素的融合 H、有效来源与各曝光权重；保护对 {pairs.length} 个。</span>
        )}
      </div>
    </section>
  );
}
