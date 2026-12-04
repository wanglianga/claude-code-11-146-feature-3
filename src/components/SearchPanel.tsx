import { useEffect, useState } from 'react';
import type { SearchConfig } from '../core/types';
import type { StitchStore } from '../state/useStitchProject';

interface FormState {
  dxMin: string; dxMax: string; dyMin: string; dyMax: string; minOverlap: string;
}

function toForm(c: SearchConfig): FormState {
  return {
    dxMin: String(c.dxMin), dxMax: String(c.dxMax),
    dyMin: String(c.dyMin), dyMax: String(c.dyMax),
    minOverlap: String(c.minOverlap),
  };
}

export default function SearchPanel({ store }: { store: StitchStore }) {
  const { config, search, fullRun, signature } = store;
  const [form, setForm] = useState<FormState>(() => toForm(config));

  // 外部配置变化（恢复工程 / 载入样本 / 应用预设）时同步表单。
  useEffect(() => {
    setForm(toForm(config));
  }, [config]);

  const set = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const parse = (): SearchConfig | null => {
    const nums = {
      dxMin: Number(form.dxMin), dxMax: Number(form.dxMax),
      dyMin: Number(form.dyMin), dyMax: Number(form.dyMax),
      minOverlap: Number(form.minOverlap),
    };
    if (Object.values(nums).some((v) => !Number.isFinite(v))) return null;
    return nums;
  };

  const apply = (): boolean => {
    const cfg = parse();
    if (!cfg) return false;
    return store.actions.commitConfig(cfg);
  };

  const applyPreset = (lo: number, hi: number, minOverlap?: number) => {
    const cfg: SearchConfig = {
      dxMin: lo, dxMax: hi, dyMin: lo, dyMax: hi,
      minOverlap: minOverlap ?? config.minOverlap,
    };
    setForm(toForm(cfg));
    store.actions.commitConfig(cfg);
  };

  const fullValid = !!fullRun && fullRun.signature === signature;
  const pct = search.total > 0 ? Math.min(100, Math.round((search.done / search.total) * 100)) : 0;
  const busy = search.active;

  return (
    <section className="card">
      <h2>
        搜索参数与配准
        <span className="tag">有限整数矩形 · 最小重叠由你指定</span>
      </h2>

      <div className="range-grid">
        <div className="field">
          <label>dx 最小（B 左上）</label>
          <input type="number" step={1} value={form.dxMin} onChange={set('dxMin')} />
        </div>
        <div className="field">
          <label>dx 最大</label>
          <input type="number" step={1} value={form.dxMax} onChange={set('dxMax')} />
        </div>
        <div className="field">
          <label>dy 最小</label>
          <input type="number" step={1} value={form.dyMin} onChange={set('dyMin')} />
        </div>
        <div className="field">
          <label>dy 最大</label>
          <input type="number" step={1} value={form.dyMax} onChange={set('dyMax')} />
        </div>
      </div>
      <div className="field" style={{ marginTop: 8 }}>
        <label>最小重叠像素数 n（不足者不参与裁决，防止单像素巧合胜出）</label>
        <input type="number" step={1} min={1} value={form.minOverlap} onChange={set('minOverlap')} />
      </div>

      <div className="preset-row">
        <button className="tiny" onClick={() => applyPreset(-80, 80)} disabled={busy}>每轴 −80..80（标准）</button>
        <button className="tiny" onClick={() => applyPreset(-20, 20)} disabled={busy}>每轴 −20..20</button>
        <button className="tiny" onClick={() => applyPreset(-8, 8)} disabled={busy}>每轴 −8..8</button>
        <button className="tiny" onClick={apply} disabled={busy}>应用范围</button>
      </div>

      <div className="search-actions">
        <button
          className="primary"
          disabled={busy || !store.sources.A || !store.sources.B}
          onClick={() => {
            if (apply()) void store.actions.runPipeline();
          }}
          title="同一图对：先在当前范围用 FFT 全范围找偏移，再围绕最佳做 5×5 直接像素重算；最终裁决与直接参考一致"
        >
          {busy && search.mode === 'pipeline' ? '自动对齐进行中…' : '① 自动对齐：FFT 全范围 + 5×5 直接复核'}
        </button>
        <div className="row">
          <button className="grow" disabled={busy || !store.sources.A || !store.sources.B} onClick={() => { if (apply()) void store.actions.runFftFull(); }}>
            仅 FFT 全范围
          </button>
          <button className="grow" disabled={busy || !store.sources.A || !store.sources.B} onClick={() => { if (apply()) void store.actions.runDirectFull(); }}>
            直接全范围参考扫描
          </button>
          <button disabled={busy || !store.sources.A || !store.sources.B} onClick={() => void store.actions.runNarrow()}>
            5×5 窄窗
          </button>
        </div>
        {busy && (
          <button className="danger" onClick={store.actions.cancelSearch}>
            取消搜索（只停搜索，不删原图）
          </button>
        )}
      </div>

      <div className="progress-wrap">
        <div className="progress-bar">
          <div className="progress-fill" style={{ width: `${busy ? pct : search.phase === 'done' ? 100 : 0}%` }} />
        </div>
        <div className="progress-msg">{search.message}</div>
      </div>

      {search.agreement && (
        <div className={`status-box ${search.agreement.agree ? 'done' : 'no-candidate'}`}>
          FFT 全范围最佳 ({search.agreement.fft.dx}, {search.agreement.fft.dy}) 与 5×5 直接裁决
          ({search.agreement.narrow.dx}, {search.agreement.narrow.dy})
          {search.agreement.agree ? ' 一致 ✓' : ' 不一致，以直接裁决为准'}
        </div>
      )}
      {!search.agreement && search.phase !== 'done' && search.phase !== 'cancelled' && search.phase !== 'error' && search.phase !== 'no-candidate' && (
        <div className="status-box done">{search.message}</div>
      )}
      {(search.phase === 'done' || search.phase === 'no-candidate' || search.phase === 'error' || search.phase === 'cancelled') && search.message && (
        <div className={`status-box ${search.phase === 'done' ? 'done' : search.phase === 'cancelled' ? 'cancelled' : search.phase === 'error' ? 'error' : 'no-candidate'}`}>
          {search.message}
        </div>
      )}

      {fullRun && !fullValid && (
        <div className="stale-banner">
          最近一次候选基于旧的源/范围签名，已失效；旧结果不会覆盖你的拖动位置，请用当前参数重新搜索。
        </div>
      )}
    </section>
  );
}
