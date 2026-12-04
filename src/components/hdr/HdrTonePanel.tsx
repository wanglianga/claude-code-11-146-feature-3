import { useEffect, useState } from 'react';
import type { HdrStore } from '../../state/useHdrProject';
import type { ToneCurveId } from '../../core/hdr/types';
import { CURVE_LABELS, CURVE_FORMULAS, outputGap } from '../../core/hdr/tone';

const CURVE_IDS: ToneCurveId[] = ['reinhard-normalized', 'log-normalized'];

/** 设计真值级差对照（题目给定四区真值，仅作设计解释；成品级差以实算 H 裁决为准）。 */
function TruthGapRows({ store }: { store: HdrStore }) {
  const w = store.w;
  const rows: { name: string; lo: number; hi: number }[] = [
    { name: '暗墙小字（0.1→0.2）', lo: 0.1, hi: 0.2 },
    { name: '明窗细纹（10→20）', lo: 10, hi: 20 },
  ];
  return (
    <table className="hdr-gap-table">
      <thead>
        <tr><th>两处设计级差（真值口径）</th><th>暗墙</th><th>明窗</th></tr>
      </thead>
      <tbody>
        {CURVE_IDS.map((id) => (
          <tr key={id} className={store.curveId === id ? 'active-row' : ''}>
            <td>{CURVE_LABELS[id].split('（')[0]}</td>
            {rows.map((r) => (
              <td key={r.name} className="mono">
                {w >= r.hi ? outputGap(id, r.lo, r.hi, w).toFixed(5) : '需 W≥20'}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function HdrTonePanel({ store }: { store: HdrStore }) {
  const { fusion, wp, spec, verdicts, pairs, allPairsPass, confirmation, confirmationValid } = store;
  const [wText, setWText] = useState(String(store.w));
  useEffect(() => setWText(String(store.w)), [store.w]);

  const applyW = () => {
    const v = Number(wText);
    // changeW 内部校验：不合规则拒绝并 toast，store.w 不变；输入框始终回退到当前生效 W。
    store.actions.changeW(v);
    setWText(String(store.w));
  };

  return (
    <>
      <section className="card">
        <h2>融合稿（独立高范围数据） <span className="tag">不被显示调色覆盖</span></h2>
        {fusion ? (
          <div className="col small">
            <div className="row wrap">
              <span className="badge recheck">实测 {fusion.measuredCount} px</span>
              <span className="badge" style={{ color: '#ff9f9f' }}>无资料 {fusion.missingCount} px</span>
              <span className="badge mono">minH {fusion.minH?.toFixed(4) ?? '—'}</span>
              <span className="badge mono">maxH {fusion.maxH?.toFixed(4) ?? '—'}</span>
            </div>
            <div className="faint">
              H = Σ wᵢ·(zᵢ/255)/tᵢ / Σ wᵢ，wᵢ=min(zᵢ,255−zᵢ)；无资料位置保持 NaN，绝不补 0。
            </div>
          </div>
        ) : (
          <div className="drop-hint">尚无融合稿。</div>
        )}
      </section>

      <section className="card">
        <h2>全局显示曲线与白点 W <span className="tag">同一条曲线作用于全部实测像素</span></h2>
        <div className="col">
          {CURVE_IDS.map((id) => (
            <button
              key={id}
              className={store.curveId === id ? 'primary small' : 'small'}
              style={{ justifyContent: 'flex-start' }}
              onClick={() => store.actions.changeCurve(id)}
              title={CURVE_FORMULAS[id]}
            >
              {CURVE_LABELS[id]}
            </button>
          ))}
          <div className="faint small mono">{spec ? spec.formula : '白点不合规，曲线未生效'}</div>

          <div className="row hdr-t-edit">
            <span className="small" style={{ whiteSpace: 'nowrap' }}>显示白点 W =</span>
            <input
              type="number"
              min={fusion?.maxH ?? 0.0001}
              step="any"
              value={wText}
              onChange={(e) => setWText(e.target.value)}
              onBlur={applyW}
              onKeyDown={(e) => { if (e.key === 'Enter') applyW(); }}
              aria-label="显示白点 W"
            />
            <button className="tiny" onClick={() => fusion?.maxH && store.actions.changeW(Math.max(fusion.maxH, 1e-6))}>
              取覆盖 maxH
            </button>
          </div>
          <div className={wp.ok ? 'verify-ok small' : 'verify-bad small'}>{wp.reason}</div>

          <TruthGapRows store={store} />
          <div className="faint small">
            设计取舍：Reinhard 归一化暗差更大、高亮更挤；对数归一化高亮层次更多、暗差较小。
            上表为真值口径理论级差；下表保护对级差来自本次实算融合 H，已含码值量化偏差。
          </div>
        </div>
      </section>

      <section className="card">
        <h2>明暗保护对 <span className="tag">H 低者严格更低且差 ≥ d · 禁止局部改曲线</span></h2>
        <div className="col">
          {pairs.length === 0 && <div className="drop-hint">在画布上点“标注保护对”，依次选暗点 A、亮点 B。</div>}
          {pairs.map((p, i) => {
            const v = verdicts[i];
            return (
              <div key={p.id} className={`pair-row ${v?.pass ? 'pass' : 'fail'}`}>
                <div className="row" style={{ alignItems: 'center' }}>
                  <span className={`slot-badge ${p.id.endsWith(':dark') ? 'a' : 'b'}`}>
                    {p.id.endsWith(':dark') ? '暗对' : p.id.endsWith(':bright') ? '亮对' : `对${i + 1}`}
                  </span>
                  <div className="grow small">
                    A({p.a.x},{p.a.y}) → B({p.b.x},{p.b.y})，d=<span className="mono">{p.d}</span>
                    {v && v.bothMeasured && (
                      <>
                        {' '}H <span className="mono">{v.hA.toFixed(4)}→{v.hB.toFixed(4)}</span>；输出差{' '}
                        <span className="mono">{v.actualDiff.toFixed(5)}</span>
                      </>
                    )}
                  </div>
                  <button className="tiny danger" onClick={() => store.actions.removePair(p.id)}>撤销</button>
                </div>
                {v && <div className={`small ${v.pass ? 'verify-ok' : 'verify-bad'}`}>{v.reason}</div>}
              </div>
            );
          })}
          {pairs.length > 0 && (
            <button className="tiny ghost" onClick={store.actions.clearPairs}>清空保护对</button>
          )}

          <button className="good" disabled={!allPairsPass} onClick={store.actions.confirmDisplay}>
            {allPairsPass ? `确认显示（${pairs.length} 对全部合格）` : '所有保护对合格后才能确认'}
          </button>
          {confirmation ? (
            confirmationValid ? (
              <div className="adopt-state valid">
                已确认显示 v{store.versions.confirmation}：暗对级差 {confirmation.designGaps.dark?.toFixed(5) ?? '—'}，
                亮对级差 {confirmation.designGaps.bright?.toFixed(5) ?? '—'}
              </div>
            ) : (
              <div className="adopt-state stale">旧确认已失效（曝光/W/曲线/保护对已变），需重新确认，旧结果不回填。</div>
            )
          ) : (
            <div className="faint small">确认显示独立持版；未确认不阻止导出，但导出 JSON 会记录确认状态为 null。</div>
          )}
        </div>
      </section>
    </>
  );
}
