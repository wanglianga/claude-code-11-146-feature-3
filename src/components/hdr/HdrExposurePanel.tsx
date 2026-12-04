import { useRef, useState } from 'react';
import type { HdrStore } from '../../state/useHdrProject';

function FrameRow({ store, idx }: { store: HdrStore; idx: number }) {
  const frame = store.frames[idx];
  const mask = store.masks[idx];
  const [num, setNum] = useState(String(frame.tNumerator));
  const [den, setDen] = useState(String(frame.tDenominator));
  if (!frame || !mask) return null;

  const commitT = () => {
    const n = Number(num);
    const d = Number(den);
    if (Number.isInteger(n) && Number.isInteger(d) && n > 0 && d > 0) {
      store.actions.setFrameExposure(frame.id, n, d);
    } else {
      setNum(String(frame.tNumerator));
      setDen(String(frame.tDenominator));
    }
  };

  return (
    <div className="hdr-frame-row">
      <div className="row" style={{ alignItems: 'center' }}>
        <span className="slot-badge a">#{idx + 1}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="sname" style={{ fontWeight: 700 }}>{frame.name}</div>
          <div className="faint small mono">
            {frame.width}×{frame.height} · 指纹 {frame.fingerprint.slice(0, 12)}… · {frame.origin === 'sample' ? '确定性样本' : '导入'}
          </div>
        </div>
        <button className="tiny danger" onClick={() => store.actions.removeFrame(frame.id)}>移除</button>
      </div>
      <div className="row hdr-t-edit">
        <span className="faint small">曝光 t =</span>
        <input type="number" min={1} step={1} value={num} onChange={(e) => setNum(e.target.value)} onBlur={commitT} aria-label="曝光时间分子" />
        <span className="faint">/</span>
        <input type="number" min={1} step={1} value={den} onChange={(e) => setDen(e.target.value)} onBlur={commitT} aria-label="曝光时间分母" />
        <span className="faint small mono">≈{frame.t.toFixed(6)}</span>
      </div>
      <div className="row wrap small">
        <span className="badge recheck">有效 {mask.validCount}</span>
        <span className="badge" style={{ color: '#8fc4ff' }}>欠曝0 {mask.underCount}</span>
        <span className="badge" style={{ color: '#ff9f9f' }}>饱和255 {mask.saturatedCount}</span>
      </div>
    </div>
  );
}

export default function HdrExposurePanel({ store }: { store: HdrStore }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [num, setNum] = useState('1');
  const [den, setDen] = useState('32');

  const handleFile = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    const n = Number(num);
    const d = Number(den);
    void store.actions.importFrame(file, n, d);
  };

  const allSameSize = store.frames.length > 0;

  return (
    <section className="panel left-panel">
      <div className="card" style={{ padding: 0, border: 'none', background: 'transparent' }}>
        <h2>注册曝光组 <span className="tag">同尺寸像素对齐 · 不做多图配准/接缝</span></h2>

        <button className="primary" style={{ width: '100%' }} onClick={() => void store.actions.loadSample()}>
          载入确定性四区样本（真值 H≈0.1/0.2/10/20，W=20）
        </button>

        <div className="divider" />

        <h2>导入 8 位灰度 PNG <span className="tag">尺寸须与组内一致</span></h2>
        <div className="row hdr-t-edit">
          <span className="faint small">该帧曝光 t =</span>
          <input type="number" min={1} step={1} value={num} onChange={(e) => setNum(e.target.value)} aria-label="导入帧曝光分子" />
          <span className="faint">/</span>
          <input type="number" min={1} step={1} value={den} onChange={(e) => setDen(e.target.value)} aria-label="导入帧曝光分母" />
        </div>
        <button className="small" style={{ width: '100%' }} onClick={() => fileRef.current?.click()}>
          选择 PNG 加入曝光组
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,.png"
          onChange={(e) => {
            handleFile(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="faint small">
          口径：仅码值 1..254 有效，0=欠曝、255=饱和不参与反推；场景值 (z/255)/t，权重 min(z,255-z)。
        </div>

        <div className="divider" />

        <div className="row">
          <h2 style={{ margin: 0 }} className="grow">组内曝光（{store.frames.length}）</h2>
          {store.frames.length > 0 && (
            <button className="tiny danger" onClick={store.actions.clearGroup}>清空整组</button>
          )}
        </div>
        {allSameSize ? (
          store.frames.map((_, i) => <FrameRow key={store.frames[i].id} store={store} idx={i} />)
        ) : (
          <div className="drop-hint">空组：载入样本或导入第一张 PNG 建立尺寸基准。</div>
        )}

        <div className="divider" />
        <div className="small muted">
          换曝光（增删/改 t）必然重融合并作废旧融合稿与确认；原浮点 H 独立保存，任何显示调色都不会覆盖它。
        </div>
      </div>
    </section>
  );
}
