import type { SearchRun } from '../core/types';
import type { StitchStore } from '../state/useStitchProject';

function mb(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function kindLabel(kind: SearchRun['kind']): string {
  switch (kind) {
    case 'fft-full': return 'FFT 全范围';
    case 'direct-full': return '直接全范围参考';
    case 'direct-narrow': return '5×5 直接窄窗';
  }
}

function RunDiagnostics({ run, title }: { run: SearchRun; title: string }) {
  const d = run.diagnostics;
  const f = d.fft;
  return (
    <div style={{ border: '1px solid var(--border-soft)', borderRadius: 8, padding: 9, marginBottom: 8, background: 'var(--bg-soft)' }}>
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <b style={{ fontSize: 12.5 }}>{title}</b>
        <span className="badge">{kindLabel(run.kind)} · {d.timingMs} ms</span>
      </div>
      <div className="diag-summary" style={{ marginTop: 6 }}>
        <span>位置总数 {d.totalPositions.toLocaleString()} · 合格 {d.eligibleCount.toLocaleString()} · 重叠不足排除 {d.excludedCount.toLocaleString()}</span>
        <span>实际直接求值像素对：<b className="mono">{d.pixelPairEvaluations.toLocaleString()}</b></span>
        {run.best && (
          <span>裁决最佳：<b className="mono">({run.best.dx}, {run.best.dy})</b> · n={run.best.n.toLocaleString()} · S={run.best.ssd?.toLocaleString()}</span>
        )}
      </div>

      {f && (
        <>
          <div className="divider" style={{ margin: '8px 0' }} />
          <div className="diag-summary">
            <span>FFT 准备长度：<b className="mono">Lx={f.lx} × Ly={f.ly}</b>（{f.padRule.split('；')[0]}）</span>
            <span>2D FFT 拆 1D 调用：<b className="mono">{f.fft1dCalls.toLocaleString()}</b> 次 · 蝶形估计 <b className="mono">{f.butterflyEstimate.toLocaleString()}</b> 次</span>
            <span>相关驻留单元：<b className="mono">{f.correlationResidentCells.toLocaleString()}</b>（乘积/积分均在这些数组上求值）</span>
            <span>计时：填充准备 {f.prepMs} ms · FFT 正/逆变换 {f.fftMs} ms（初次成本未省略）· 候选算分 {f.scoreMs} ms · 合计 {f.totalMs} ms</span>
            <span>取整核对：最大残差 <b className="mono">{f.maxResidual}</b>（可信阈值 {f.residualThreshold}）· 不可信直接复核候选 <b className="mono">{f.recheckCount}</b> 个 / {f.recheckPixelPairs.toLocaleString()} 像素对</span>
          </div>
          <details style={{ marginTop: 6 }}>
            <summary className="small muted" style={{ cursor: 'pointer' }}>驻留数组清单（{f.arrays.length} 个 typed array）</summary>
            <div className="diag-details">
              <table className="diag-table">
                <thead>
                  <tr><th>数组</th><th>类型</th><th className="num">长度</th><th className="num">占用</th><th>说明</th></tr>
                </thead>
                <tbody>
                  {f.arrays.map((a) => (
                    <tr key={a.name}>
                      <td>{a.name}</td>
                      <td>{a.dtype}</td>
                      <td className="num">{a.length.toLocaleString()}</td>
                      <td className="num">{mb(a.bytes)}</td>
                      <td className="faint">{a.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

export default function DiagnosticsPanel({ store }: { store: StitchStore }) {
  const { fullRun, narrowRun } = store;
  return (
    <section className="card">
      <h2>
        配准诊断 <span className="tag">像素对 · FFT 长度 · 求值 · 驻留数组</span>
      </h2>
      {!fullRun && !narrowRun && <div className="faint small">运行搜索后在此展示实际计算量与 FFT 准备/驻留细节。</div>}
      {fullRun && <RunDiagnostics run={fullRun} title="全范围搜索（热图数据源）" />}
      {narrowRun && <RunDiagnostics run={narrowRun} title="5×5 窄窗直接重算" />}
      <div className="faint small">
        优化只改变算分工作（FFT 相关 + 平方积分 + 残差复核），候选裁决与逐像素直接参考共用同一整数交叉乘规则；
        测试套件已逐候选比对两种引擎的 SSD 与最终排序。
      </div>
    </section>
  );
}
