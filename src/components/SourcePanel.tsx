import { useRef, useState } from 'react';
import type { StitchStore } from '../state/useStitchProject';
import { getSamplePairs } from '../core/samples';
import Thumb from './Thumb';

function SourceSlotCard({
  slot,
  store,
}: {
  slot: 'A' | 'B';
  store: StitchStore;
}) {
  const rt = store.sources[slot];
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragOver, setDragOver] = useState(false);
  const isA = slot === 'A';

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void store.actions.importSource(slot, file);
  };

  return (
    <div
      className={`source-slot ${dragOver ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        handleFiles(e.dataTransfer.files);
      }}
    >
      <div className="source-head">
        <span className={`slot-badge ${isA ? 'a' : 'b'}`}>{slot}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            {isA ? '图 A · 固定原点 (0,0)' : '图 B · 候选平移 (dx,dy)'}
          </div>
          <div className="faint small">{isA ? '基准图，坐标锚点' : '待对齐裁片，可拖动整数位'}</div>
        </div>
        <button className="small" onClick={() => inputRef.current?.click()}>
          导入 PNG
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,.png"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {rt ? (
        <>
          <Thumb image={rt.image} className="source-thumb" />
          <div className="source-meta">
            <div>
              {rt.meta.name} · <span className="mono">{rt.meta.width}×{rt.meta.height}</span>
            </div>
            <div className="id">身份 {rt.meta.id}</div>
            {rt.meta.fileSha256 && <div className="id">PNG sha256 {rt.meta.fileSha256.slice(0, 16)}…</div>}
          </div>
        </>
      ) : (
        <div className="drop-hint">尚未载入图像</div>
      )}
      <div className="drop-hint">也可把不透明 PNG 直接拖到此处 · 源文件不会被修改</div>
    </div>
  );
}

export default function SourcePanel({ store }: { store: StitchStore }) {
  const samples = Array.from(getSamplePairs().values());
  const activeSample = store.sources.A?.meta.sampleId;
  return (
    <section className="panel left-panel">
      <div className="card" style={{ padding: 0, border: 'none', background: 'transparent' }}>
        <h2>
          图像源 <span className="tag">IndexedDB 工程落盘 · 源只读</span>
        </h2>
        <SourceSlotCard slot="A" store={store} />
        <SourceSlotCard slot="B" store={store} />

        <div className="divider" />
        <h2>
          内置代码纹理与已知裁片 <span className="tag">确定性生成 · 无外部服务</span>
        </h2>
        <div className="sample-list">
          {samples.map((p) => (
            <button
              key={p.id}
              className={`sample-btn ${activeSample === p.id ? 'active' : ''}`}
              onClick={() => void store.actions.loadSample(p.id)}
              title={p.description}
            >
              <span className="sname">
                {p.name}
                <span className="badge" style={{ marginLeft: 8 }}>
                  真值 ({p.trueOffset.dx >= 0 ? '+' : ''}{p.trueOffset.dx}, {p.trueOffset.dy >= 0 ? '+' : ''}{p.trueOffset.dy})
                </span>
              </span>
              <span className="sdesc">{p.description}</span>
            </button>
          ))}
        </div>

        <div className="divider" />
        <div className="small muted">
          灰度口径：<span className="mono">gray = round((R+G+B)/3)</span>，8 位。配准只比较两图交叠的真实像素；
          评分 = Σ灰度差² / 重叠像素数，裁决用整数交叉乘。
        </div>
      </div>
    </section>
  );
}
