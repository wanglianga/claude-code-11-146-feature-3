import type { HdrStore } from '../../state/useHdrProject';

function timeText(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function HdrExportPanel({ store }: { store: HdrStore }) {
  const { exporting, exports: records, spec, fusion } = store;
  const canExport = !!fusion && !!spec;

  return (
    <section className="card">
      <h2>导出显示稿与高范围 JSON <span className="tag">PNG 最近整数 8 位 · 未测透明</span></h2>
      <div className="col">
        <div className="small muted">
          PNG 为全局曲线显示稿（灰度 round(F(H)·255)，未测区 alpha=0）；JSON 始终携带原浮点 H、每像素来源权重、
          曲线规格、白点覆盖关系与保护对裁决——显示图永远不能替代原高范围数据。
        </div>
        <button className="primary" disabled={exporting || !canExport} onClick={() => void store.actions.exportDisplay()}>
          {exporting ? '正在编码 PNG / 重读量化核查…' : '导出 PNG + HDR JSON'}
        </button>
        {!canExport && <div className="verify-bad small">融合稿缺失或白点 W 未覆盖全部实测 H，暂不能导出。</div>}

        {records.length > 0 && (
          <div>
            <div className="small" style={{ fontWeight: 700, margin: '6px 0 2px' }}>导出历史（{records.length}）</div>
            {records.map((r) => (
              <div key={r.id} className="export-record">
                <div className="er-head">
                  <span className="mono small">{r.curveId}</span>
                  <span className="mono small muted">W={r.w}</span>
                  <span className="mono small muted">{r.width}×{r.height}</span>
                  <span className="er-time grow">{timeText(r.at)}</span>
                  <span className={r.readbackOk ? 'verify-ok' : 'verify-bad'}>
                    {r.readbackOk ? `✓ 量化差 ${r.readbackMaxAbsDiff.toFixed(5)} ≤ 1/255` : '✗ 重读不合格'}
                  </span>
                </div>
                <div className="row wrap" style={{ marginTop: 6 }}>
                  <button className="tiny" onClick={() => void store.actions.downloadExportPng(r)}>下载 PNG</button>
                  <button className="tiny" onClick={() => store.actions.downloadExportJson(r)}>下载 JSON</button>
                  <button className="tiny ghost" onClick={() => void store.actions.reverifyExport(r.id)}>重读成品核查</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
