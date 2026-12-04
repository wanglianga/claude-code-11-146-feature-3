import { useEffect, useState } from 'react';
import StitchConsole from './components/StitchConsole';
import HdrConsole from './components/hdr/HdrConsole';

type WorkbenchMode = 'stitch' | 'hdr';
const MODE_KEY = 'workbench-mode';

export default function App() {
  const [mode, setMode] = useState<WorkbenchMode>(() => {
    const saved = window.localStorage.getItem(MODE_KEY);
    return saved === 'hdr' || saved === 'stitch' ? saved : 'stitch';
  });

  useEffect(() => {
    window.localStorage.setItem(MODE_KEY, mode);
  }, [mode]);

  return (
    <div className="workbench-shell">
      <div className="mode-switch-top" role="tablist" aria-label="工作台切换">
        <button
          role="tab"
          aria-selected={mode === 'stitch'}
          className={mode === 'stitch' ? 'active' : ''}
          onClick={() => setMode('stitch')}
          title="两张同平面图的整数平移配准与合成"
        >
          🧩 整数平移拼接台
        </button>
        <button
          role="tab"
          aria-selected={mode === 'hdr'}
          className={mode === 'hdr' ? 'active' : ''}
          onClick={() => setMode('hdr')}
          title="同尺寸像素对齐曝光组的高范围融合与显示稿"
        >
          🌗 注册曝光融合台
        </button>
        <span className="grow" />
        <span className="faint small">两个工作台工程独立持版、独立落盘 IndexedDB，互不回填</span>
      </div>
      {mode === 'stitch' ? <StitchConsole /> : <HdrConsole />}
    </div>
  );
}
