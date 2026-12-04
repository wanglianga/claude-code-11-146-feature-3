import type { StitchStore } from '../state/useStitchProject';

function timeText(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

export default function ExportPanel({ store }: { store: StitchStore }) {
  const { exporting, exports: records, adopted, adoptedValid, draft } = store;
  const hasSources = !!store.sources.A && !!store.sources.B;

  return (
    <section className="card">
      <h2>
        确认合成与导出 <span className="tag">PNG + 身份/偏移/原点 JSON</span>
      </h2>

      <div className="col">
        <div className="small muted">
          导出位置取点击瞬间的画布快照 <b className="mono">({draft.dx}, {draft.dy})</b>；
          编码与落盘期间你仍可继续拖动，拖动不会改变本次导出内容。输出为两图并集整数包围盒，
          重叠 RGB 逐通道平均四舍五入，空洞透明。
        </div>

        {adopted && (
          <div className={`adopt-state ${adoptedValid ? 'valid' : 'stale'}`}>
            当前确认记录：{adopted.kind === 'auto' ? '自动最佳' : '手动位置'} ({adopted.dx}, {adopted.dy})
            {!adoptedValid && '（签名已过期，导出将按当前画布快照重新确认）'}
          </div>
        )}

        <button className="primary" disabled={exporting || !hasSources} onClick={() => void store.actions.exportCurrent()}>
          {exporting ? '正在合成 / 编码 / 重读校验…（可继续拖动）' : '导出 PNG 与 JSON'}
        </button>
        <div className="faint small">
          JSON 含两源图像身份（内容 SHA-256、原始 PNG SHA-256、尺寸、样本 id）、整数偏移、世界原点、
          输出尺寸、合成规则与评分；PNG 与 JSON 同时写入 IndexedDB 历史，刷新后可重新下载/重读。
        </div>

        {records.length > 0 && (
          <div>
            <div className="small" style={{ fontWeight: 700, margin: '6px 0 2px' }}>导出历史（{records.length}）</div>
            {records.map((r) => (
              <div key={r.id} className="export-record">
                <div className="er-head">
                  <span className="mono">({r.dx >= 0 ? '+' : ''}{r.dx}, {r.dy >= 0 ? '+' : ''}{r.dy})</span>
                  <span className="mono small muted">{r.width}×{r.height}</span>
                  <span className="er-time grow">{timeText(r.at)}</span>
                  {r.verify ? (
                    <span className={r.verify.ok ? 'verify-ok' : 'verify-bad'} title={r.verify.note}>
                      {r.verify.ok ? `✓ 重读 ${r.verify.checkedPixels.toLocaleString()} px 一致` : `✗ ${r.verify.mismatches} 差异`}
                    </span>
                  ) : (
                    <span className="badge">未校验</span>
                  )}
                </div>
                <div className="row wrap" style={{ marginTop: 6 }}>
                  <button className="tiny" onClick={() => void store.actions.downloadExportPng(r)}>下载 PNG</button>
                  <button className="tiny" onClick={() => store.actions.downloadExportJson(r)}>下载 JSON</button>
                  <button className="tiny ghost" onClick={() => void store.actions.reverifyExport(r.id)}>重读成品校验</button>
                </div>
                {r.verify && !r.verify.ok && r.verify.firstMismatch && (
                  <div className="verify-bad small" style={{ marginTop: 4 }}>{r.verify.firstMismatch}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
