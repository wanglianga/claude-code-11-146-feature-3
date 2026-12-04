import { useStitchProject } from '../state/useStitchProject';
import SourcePanel from './SourcePanel';
import Stage from './Stage';
import PositionBar from './PositionBar';
import SearchPanel from './SearchPanel';
import { Heatmap, NarrowGrid } from './Heatmap';
import CandidateInspector from './CandidateInspector';
import DiagnosticsPanel from './DiagnosticsPanel';
import ExportPanel from './ExportPanel';
import Toasts from './Toasts';

/** 原整数平移拼接工作台（0-1 基线功能，整体迁入独立组件以便与 HDR 工作台切换）。 */
export default function StitchConsole() {
  const store = useStitchProject();

  if (!store.booted) {
    return (
      <div className="boot-screen">
        <div className="spinner" />
        <div className="muted">正在恢复 IndexedDB 工程 / 生成代码纹理样本…</div>
      </div>
    );
  }

  const fullValid = !!store.fullRun && store.fullRun.signature === store.signature;
  const narrowValid = !!store.narrowRun && store.narrowRun.signature === `${store.signature}#narrow`;
  const saveDot =
    store.saveState.status === 'saving' ? 'saving' : store.saveState.status === 'error' ? 'error' : '';

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">🧩</span>
          <h1>整数平移拼接台</h1>
          <span className="sub">INTEGER TRANSLATION STITCH CONSOLE</span>
        </div>
        <div className="spacer" />
        <div className="version-chips" title="图像 / 搜索范围 / 候选评分 / 确认合成为相互独立的版本">
          <span className="chip">源版本 v<b>{store.versions.sources}</b></span>
          <span className="chip">范围版本 v<b>{store.versions.config}</b></span>
          <span className="chip">候选版本 v<b>{store.versions.candidates}</b></span>
          <span className="chip">确认版本 v<b>{store.versions.adoption}</b></span>
        </div>
        <div className="save-state">
          <span className={`dot ${saveDot}`} />
          {store.saveState.status === 'saved' && store.saveState.at
            ? `已落盘 IndexedDB · ${new Date(store.saveState.at).toLocaleTimeString()}`
            : store.saveState.status === 'error'
              ? 'IndexedDB 保存失败'
              : '自动保存到 IndexedDB…'}
        </div>
      </header>

      <div className="workspace">
        <SourcePanel store={store} />

        <main className="center-col">
          <Stage store={store} />
          <PositionBar store={store} />
        </main>

        <aside className="panel right-panel">
          <SearchPanel store={store} />

          <section className="card">
            <h2>
              候选热图 <span className="tag">点击格子选偏移 · 颜色=S/n 越低越好 · 灰格重叠不足</span>
            </h2>
            <Heatmap run={store.fullRun} valid={fullValid} selected={store.selected} onPick={store.actions.pickOffset} />
          </section>

          <section className="card">
            <h2>
              5×5 窄窗直接复核 <span className="tag">围绕 FFT 最佳 ±2，逐像素裁决</span>
            </h2>
            <NarrowGrid run={store.narrowRun} selected={store.selected} valid={narrowValid} onPick={store.actions.pickOffset} />
          </section>

          <CandidateInspector store={store} />
          <DiagnosticsPanel store={store} />
          <ExportPanel store={store} />
        </aside>
      </div>

      <Toasts toasts={store.toasts} onDismiss={store.actions.dismissToast} />
    </div>
  );
}
