import { useState } from 'react';
import type { StitchStore } from '../state/useStitchProject';

/** 画布下方的整数位移微调与确认条。 */
export default function PositionBar({ store }: { store: StitchStore }) {
  const { draft, adopted, adoptedValid, versions } = store;
  const [step, setStep] = useState(1);

  const nudge = (dx: number, dy: number) => store.actions.updateDraft({ dx: draft.dx + dx, dy: draft.dy + dy });

  return (
    <div className="position-bar">
      <div className="offset-readout" aria-label="当前位移">
        <span className="dx">dx {draft.dx >= 0 ? '+' : ''}{draft.dx}</span>
        {'  '}
        <span className="dy">dy {draft.dy >= 0 ? '+' : ''}{draft.dy}</span>
      </div>

      <div className="nudge-group" title="dx 微调">
        <button onClick={() => nudge(-step, 0)} aria-label="dx 减">−</button>
        <input
          className="step-input"
          type="number"
          min={1}
          value={step}
          onChange={(e) => setStep(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
          aria-label="步进像素"
        />
        <button onClick={() => nudge(step, 0)} aria-label="dx 加">+</button>
      </div>
      <div className="nudge-group" title="dy 微调">
        <button onClick={() => nudge(0, -step)} aria-label="dy 减">−</button>
        <button onClick={() => nudge(0, step)} aria-label="dy 加">+</button>
      </div>

      <button className="small" onClick={() => store.actions.updateDraft({ dx: 0, dy: 0 })}>
        归零
      </button>

      <div className="grow" />

      <div className={`adopt-state ${adopted ? (adoptedValid ? 'valid' : 'stale') : ''}`}>
        {adopted ? (
          adoptedValid ? (
            <>
              已确认{adopted.kind === 'auto' ? '自动' : '手动'}位置 ({adopted.dx}, {adopted.dy}) · 确认版本 v{versions.adoption}
            </>
          ) : (
            <>确认位置 ({adopted.dx}, {adopted.dy}) 已随源/范围变更失效，请重新确认</>
          )
        ) : (
          '尚未确认；拖动或点选热图后可确认'
        )}
      </div>

      <button className="good" onClick={() => store.actions.adoptDraft('auto')} title="把当前画布位置按自动最佳身份确认（若与最佳一致则记为自动）">
        确认采用自动最佳
      </button>
      <button onClick={() => store.actions.adoptDraft('manual')}>确认采用当前手动位置</button>
    </div>
  );
}
