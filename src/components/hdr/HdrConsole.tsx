import { useHdrProject } from '../../state/useHdrProject';
import { HDR_SAMPLE_ID, sampleProtectionPairs } from '../../core/hdr/sample';
import HdrExposurePanel from './HdrExposurePanel';
import HdrStage from './HdrStage';
import HdrTonePanel from './HdrTonePanel';
import HdrExportPanel from './HdrExportPanel';
import Toasts from '../Toasts';

/** 注册曝光融合工作台：曝光组 / 融合稿 / 曲线规格 / 确认显示四个独立版本。 */
export default function HdrConsole() {
  const store = useHdrProject();

  if (!store.booted) {
    return (
      <div className="boot-screen">
        <div className="spinner" />
        <div className="muted">正在恢复 HDR 工程 / 生成确定性曝光样本…</div>
      </div>
    );
  }

  const saveDot =
    store.saveState.status === 'saving' ? 'saving' : store.saveState.status === 'error' ? 'error' : '';
  const isSampleGroup = store.frames[0]?.sampleId === HDR_SAMPLE_ID;

  const loadSamplePairs = () => {
    const t = Date.now();
    for (const p of sampleProtectionPairs(t)) {
      store.actions.addPair({ ...p.a }, { ...p.b }, p.d);
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">🌗</span>
          <h1>注册曝光融合台</h1>
          <span className="sub">REGISTERED EXPOSURE HDR CONSOLE</span>
        </div>
        <div className="spacer" />
        <div className="version-chips" title="曝光组 / 融合稿 / 曲线规格 / 确认显示为相互独立的版本">
          <span className="chip">曝光组 v<b>{store.versions.group}</b></span>
          <span className="chip">融合稿 v<b>{store.versions.fusion}</b></span>
          <span className="chip">曲线规格 v<b>{store.versions.curve}</b></span>
          <span className="chip">确认显示 v<b>{store.versions.confirmation}</b></span>
        </div>
        <div className="save-state">
          <span className={`dot ${saveDot}`} />
          {store.saveState.status === 'saved' && store.saveState.at
            ? `HDR 工程已落盘 · ${new Date(store.saveState.at).toLocaleTimeString()}`
            : store.saveState.status === 'error'
              ? 'IndexedDB 保存失败'
              : '自动保存到 IndexedDB…'}
        </div>
      </header>

      <div className="workspace">
        <HdrExposurePanel store={store} />

        <main className="center-col">
          <HdrStage store={store} />
          {isSampleGroup && store.pairs.length === 0 && (
            <div className="card hdr-sample-pairs">
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="grow small">
                  样本验收快捷操作：一键载入暗对 (8,8)→(8,72) 与亮对 (67,9)→(67,71)，d=0.02，
                  随后可在右侧切换两条曲线核对级差并确认。
                </div>
                <button className="good small" onClick={loadSamplePairs}>载入样本保护对</button>
              </div>
            </div>
          )}
        </main>

        <aside className="panel right-panel">
          <HdrTonePanel store={store} />
          <HdrExportPanel store={store} />
        </aside>
      </div>

      <Toasts toasts={store.toasts} onDismiss={store.actions.dismissToast} />
    </div>
  );
}
