import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdoptedPosition,
  ExportRecord,
  IntOffset,
  PreviewMode,
  SearchConfig,
  SearchRun,
  SourceMeta,
  VersionVector,
} from '../core/types';
import type { RuntimeSource } from '../core/runtime';
import { rgbaToGray, sha256Hex } from '../core/gray';
import { configSignature, validateConfig } from '../core/geometry';
import { CancelToken, SearchCancelledError, directSearch, yieldToUi } from '../core/directSearch';
import { fftSearch } from '../core/fftSearch';
import { composeUnion } from '../core/compose';
import { getSamplePair } from '../core/samples';
import { uid } from '../core/prng';
import { PROJECT_KEY, blobGet, blobPut, kvGet, kvSet } from '../core/idb';
import { decodePngBlob, decodePngFile, downloadBlob, encodePngViaCanvas } from '../core/browserMedia';
import { buildManifest, manifestFileName } from '../core/manifest';
import { verifyExportBlob } from '../core/exportVerify';
import type { PersistedProject, SaveState, SearchUiState, ToastItem } from './types';

function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

async function runtimeFromSample(
  gen: { name: string; image: RuntimeSource['image']; gray: RuntimeSource['gray'] },
  sampleId: string,
  side: 'A' | 'B',
): Promise<RuntimeSource> {
  const fingerprint = await sha256Hex(gen.image.data);
  const meta: SourceMeta = {
    id: `img_${fingerprint.slice(0, 16)}`,
    name: gen.name,
    width: gen.image.width,
    height: gen.image.height,
    fingerprint,
    origin: 'sample',
    sampleId,
    sampleSide: side,
  };
  return { meta, image: gen.image, gray: gen.gray };
}

async function restoreSource(meta: SourceMeta): Promise<RuntimeSource | null> {
  if (meta.origin === 'sample' && meta.sampleId) {
    const pair = getSamplePair(meta.sampleId);
    const gen = meta.sampleSide === 'B' ? pair.b : pair.a;
    return { meta, image: gen.image, gray: gen.gray };
  }
  if (meta.blobKey) {
    const blob = await blobGet(meta.blobKey);
    if (!blob) return null;
    const image = await decodePngBlob(blob);
    return { meta, image, gray: rgbaToGray(image), pngBlob: blob };
  }
  return null;
}

const IDLE_SEARCH: SearchUiState = {
  active: false,
  mode: null,
  phase: '',
  done: 0,
  total: 0,
  message: '尚未运行搜索。可先载入内置样本，或导入两张 PNG 后设置范围。',
  agreement: null,
};

const INITIAL_VERSIONS: VersionVector = { sources: 0, config: 0, candidates: 0, adoption: 0 };

export function useStitchProject() {
  const [booted, setBooted] = useState(false);
  const [sources, setSources] = useState<{ A: RuntimeSource | null; B: RuntimeSource | null }>({ A: null, B: null });
  const [config, setConfig] = useState<SearchConfig>({ dxMin: -80, dxMax: 80, dyMin: -80, dyMax: 80, minOverlap: 64 });
  const [draft, setDraft] = useState<IntOffset>({ dx: 0, dy: 0 });
  const [selected, setSelected] = useState<IntOffset | null>(null);
  const [adopted, setAdopted] = useState<AdoptedPosition | null>(null);
  const [fullRun, setFullRun] = useState<SearchRun | null>(null);
  const [narrowRun, setNarrowRun] = useState<SearchRun | null>(null);
  const [exports, setExports] = useState<ExportRecord[]>([]);
  const [versions, setVersions] = useState<VersionVector>(INITIAL_VERSIONS);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('average');
  const [search, setSearch] = useState<SearchUiState>(IDLE_SEARCH);
  const [exporting, setExporting] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // 异步动作读取最新状态的镜像；世代号用于丢弃过期搜索结果，取消令牌用于中止。
  const stateRef = useRef({ sources, config, draft, selected, adopted, fullRun, narrowRun, exports, versions, previewMode });
  stateRef.current = { sources, config, draft, selected, adopted, fullRun, narrowRun, exports, versions, previewMode };
  const sourcesRef = useRef(sources);
  sourcesRef.current = sources;
  const configRef = useRef(config);
  configRef.current = config;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const draftVersionRef = useRef(0);
  const genRef = useRef(0);
  const cancelRef = useRef<CancelToken | null>(null);
  const exportingRef = useRef(false);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((text: string, kind: ToastItem['kind'] = 'info') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-4), { id, text, kind }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 6000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const currentSignature = useCallback((cfg: SearchConfig = configRef.current): string => {
    const s = sourcesRef.current;
    return configSignature(s.A?.meta.fingerprint ?? 'none', s.B?.meta.fingerprint ?? 'none', cfg);
  }, []);

  const updateDraft = useCallback((next: IntOffset) => {
    const dx = Math.round(next.dx);
    const dy = Math.round(next.dy);
    draftRef.current = { dx, dy };
    draftVersionRef.current += 1;
    setDraft({ dx, dy });
  }, []);

  /* ---------------- 启动：恢复 IndexedDB 工程或载入默认样本 ---------------- */

  const runPipelineRef = useRef<(cfg?: SearchConfig) => Promise<void>>(async () => {});

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const doc = await kvGet<PersistedProject>(PROJECT_KEY);
        if (!alive) return;
        if (doc && doc.sources.A && doc.sources.B) {
          const [A, B] = await Promise.all([restoreSource(doc.sources.A), restoreSource(doc.sources.B)]);
          if (!alive || !A || !B) return;
          sourcesRef.current = { A, B };
          setSources({ A, B });
          configRef.current = doc.config;
          setConfig(doc.config);
          draftRef.current = doc.draft;
          setDraft(doc.draft);
          setSelected(doc.selected ?? null);
          setAdopted(doc.adopted ?? null);
          setFullRun(doc.fullRun ?? null);
          setNarrowRun(doc.narrowRun ?? null);
          setExports(doc.exports ?? []);
          setVersions(doc.versions ?? INITIAL_VERSIONS);
          setPreviewMode(doc.previewMode ?? 'average');
          setBooted(true);
          if (!doc.fullRun) void runPipelineRef.current(doc.config);
        } else {
          const pair = getSamplePair('texture-main');
          const [A, B] = await Promise.all([
            runtimeFromSample(pair.a, 'texture-main', 'A'),
            runtimeFromSample(pair.b, 'texture-main', 'B'),
          ]);
          if (!alive) return;
          sourcesRef.current = { A, B };
          setSources({ A, B });
          configRef.current = { ...pair.config };
          setConfig({ ...pair.config });
          draftRef.current = { dx: 0, dy: 0 };
          setDraft({ dx: 0, dy: 0 });
          setVersions({ sources: 1, config: 1, candidates: 0, adoption: 0 });
          setBooted(true);
          void runPipelineRef.current({ ...pair.config });
        }
      } catch (e) {
        if (alive) {
          pushToast(`工程恢复失败：${errMsg(e)}`, 'error');
          setBooted(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [pushToast]);

  /* ---------------- 自动保存到 IndexedDB（防抖 + 页面隐藏兜底） ---------------- */

  const buildDoc = useCallback((): PersistedProject => {
    const s = stateRef.current;
    return {
      schema: 1,
      sources: { A: s.sources.A?.meta ?? null, B: s.sources.B?.meta ?? null },
      config: s.config,
      draft: s.draft,
      selected,
      adopted: s.adopted,
      fullRun: s.fullRun,
      narrowRun: s.narrowRun,
      exports: s.exports,
      versions: s.versions,
      previewMode: s.previewMode,
      savedAt: Date.now(),
    };
  }, [selected]);

  useEffect(() => {
    if (!booted) return;
    setSaveState({ status: 'saving' });
    const t = window.setTimeout(() => {
      kvSet(PROJECT_KEY, buildDoc())
        .then(() => setSaveState({ status: 'saved', at: Date.now() }))
        .catch(() => setSaveState({ status: 'error' }));
    }, 400);
    return () => window.clearTimeout(t);
  }, [booted, buildDoc, sources, config, draft, selected, adopted, fullRun, narrowRun, exports, versions, previewMode]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        void kvSet(PROJECT_KEY, buildDoc()).catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [buildDoc]);

  /* ---------------- 搜索编排 ---------------- */

  const beginGeneration = useCallback((mode: SearchUiState['mode']): { gen: number; token: CancelToken } => {
    const gen = ++genRef.current;
    cancelRef.current?.cancel();
    const token = new CancelToken();
    cancelRef.current = token;
    setSearch({ active: true, mode, phase: 'prepare', done: 0, total: 1, message: '准备搜索…', agreement: null });
    return { gen, token };
  }, []);

  const finishSearch = useCallback((patch: Partial<SearchUiState>) => {
    setSearch((prev) => ({ ...prev, active: false, ...patch }));
  }, []);

  const handleSearchError = useCallback(
    (e: unknown, gen: number, token: CancelToken) => {
      if (gen !== genRef.current) return;
      if (e instanceof SearchCancelledError) {
        finishSearch({ phase: 'cancelled', message: '已取消搜索：搜索已停止，两张原图与已有候选均保留。' });
        pushToast('搜索已取消（未删除原图）', 'info');
      } else {
        finishSearch({ phase: 'error', message: `搜索失败：${errMsg(e)}` });
        pushToast(`搜索失败：${errMsg(e)}`, 'error');
      }
      if (cancelRef.current === token) cancelRef.current = null;
    },
    [finishSearch, pushToast],
  );

  /** 标准流程：同一图对先全范围 FFT（−80..80 或用户范围），再围绕最佳做 5×5 直接复核。 */
  const runPipeline = useCallback(
    async (cfgOverride?: SearchConfig) => {
      // 用同步 ref 读取源：启动/换源时 setState 与 ref 更新同批发生，不能依赖渲染镜像。
      const sourcesNow = sourcesRef.current;
      if (!sourcesNow.A || !sourcesNow.B) {
        pushToast('请先载入 A、B 两张图像', 'error');
        return;
      }
      const cfg = cfgOverride ?? configRef.current;
      const sig = configSignature(sourcesNow.A.meta.fingerprint, sourcesNow.B.meta.fingerprint, cfg);
      const { gen, token } = beginGeneration('pipeline');
      const draftVerStart = draftVersionRef.current;
      try {
        const fftRun = await fftSearch({
          a: sourcesNow.A.gray,
          b: sourcesNow.B.gray,
          config: cfg,
          signature: sig,
          token,
          onProgress: (p) =>
            setSearch((prev) => ({
              ...prev,
              phase: p.phase,
              done: p.done,
              total: p.total,
              message: `FFT 全范围搜索 · ${p.phase} ${p.done}/${p.total}`,
            })),
        });
        if (gen !== genRef.current) return;
        setFullRun(fftRun);
        setVersions((v) => ({ ...v, candidates: v.candidates + 1 }));

        if (!fftRun.best) {
          finishSearch({
            phase: 'no-candidate',
            done: fftRun.totalPositions,
            total: fftRun.totalPositions,
            message: fftRun.reason ?? '无合格候选',
          });
          pushToast(fftRun.reason ?? '无合格候选', 'error');
          if (cancelRef.current === token) cancelRef.current = null;
          return;
        }

        const center = { dx: fftRun.best.dx, dy: fftRun.best.dy };
        const narrowCfg: SearchConfig = {
          dxMin: center.dx - 2,
          dxMax: center.dx + 2,
          dyMin: center.dy - 2,
          dyMax: center.dy + 2,
          minOverlap: cfg.minOverlap,
        };
        setSearch((prev) => ({ ...prev, phase: 'narrow', done: 0, total: 25, message: `5×5 窄窗直接复核（中心 ${center.dx}, ${center.dy}）…` }));
        const narrowRun = await directSearch({
          a: sourcesNow.A.gray,
          b: sourcesNow.B.gray,
          config: narrowCfg,
          kind: 'direct-narrow',
          signature: `${sig}#narrow`,
          center,
          token,
          onProgress: (p) =>
            setSearch((prev) => ({ ...prev, done: p.done, total: p.total, message: `5×5 窄窗直接复核 ${p.done}/${p.total}` })),
        });
        if (gen !== genRef.current) return;
        setNarrowRun(narrowRun);
        setVersions((v) => ({ ...v, candidates: v.candidates + 1 }));

        const winner = narrowRun.best ?? fftRun.best;
        const agree = !!narrowRun.best && narrowRun.best.dx === fftRun.best.dx && narrowRun.best.dy === fftRun.best.dy;
        setSelected({ dx: winner.dx, dy: winner.dy });
        // 搜索期间用户若已拖动，绝不覆盖新位置。
        if (draftVersionRef.current === draftVerStart) updateDraft({ dx: winner.dx, dy: winner.dy });

        finishSearch({
          phase: 'done',
          done: 1,
          total: 1,
          agreement: { fft: center, narrow: { dx: winner.dx, dy: winner.dy }, agree },
          message: `自动对齐完成：FFT 全范围最佳 (${fftRun.best.dx},${fftRun.best.dy})；5×5 直接裁决 (${winner.dx},${winner.dy})${agree ? '，两者裁决一致' : '，以窄窗直接裁决为准'}。可拖动微调后确认。`,
        });
        pushToast(`自动对齐完成：(${winner.dx}, ${winner.dy})`, 'success');
      } catch (e) {
        handleSearchError(e, gen, token);
        return;
      }
      if (cancelRef.current === token) cancelRef.current = null;
    },
    [beginGeneration, finishSearch, handleSearchError, pushToast, updateDraft],
  );
  runPipelineRef.current = runPipeline;

  const runDirectFull = useCallback(async () => {
    const sourcesNow = sourcesRef.current;
    if (!sourcesNow.A || !sourcesNow.B) {
      pushToast('请先载入 A、B 两张图像', 'error');
      return;
    }
    const cfg = configRef.current;
    const sig = currentSignature(cfg);
    const { gen, token } = beginGeneration('direct');
    const draftVerStart = draftVersionRef.current;
    try {
      const run = await directSearch({
        a: sourcesNow.A.gray,
        b: sourcesNow.B.gray,
        config: cfg,
        kind: 'direct-full',
        signature: sig,
        token,
        onProgress: (p) =>
          setSearch((prev) => ({ ...prev, phase: 'direct-scan', done: p.done, total: p.total, message: `逐候选直接参考扫描 ${p.done}/${p.total}（已求值 ${p.pixelPairs.toLocaleString()} 像素对）` })),
      });
      if (gen !== genRef.current) return;
      setFullRun(run);
      setVersions((v) => ({ ...v, candidates: v.candidates + 1 }));
      if (run.best) {
        setSelected({ dx: run.best.dx, dy: run.best.dy });
        if (draftVersionRef.current === draftVerStart) updateDraft({ dx: run.best.dx, dy: run.best.dy });
        finishSearch({ phase: 'done', message: `直接参考扫描完成：最佳 (${run.best.dx},${run.best.dy})，分数 ${run.best.meanSsd?.toFixed(3)}（SSD ${run.best.ssd}/${run.best.n}）。` });
        pushToast(`直接参考裁决：(${run.best.dx}, ${run.best.dy})`, 'success');
      } else {
        finishSearch({ phase: 'no-candidate', message: run.reason ?? '无合格候选' });
        pushToast(run.reason ?? '无合格候选', 'error');
      }
    } catch (e) {
      handleSearchError(e, gen, token);
      return;
    }
    if (cancelRef.current === token) cancelRef.current = null;
  }, [beginGeneration, currentSignature, finishSearch, handleSearchError, pushToast, updateDraft]);

  const runFftFull = useCallback(async () => {
    const sourcesNow = sourcesRef.current;
    if (!sourcesNow.A || !sourcesNow.B) {
      pushToast('请先载入 A、B 两张图像', 'error');
      return;
    }
    const cfg = configRef.current;
    const sig = currentSignature(cfg);
    const { gen, token } = beginGeneration('fft');
    const draftVerStart = draftVersionRef.current;
    try {
      const run = await fftSearch({
        a: sourcesNow.A.gray,
        b: sourcesNow.B.gray,
        config: cfg,
        signature: sig,
        token,
        onProgress: (p) =>
          setSearch((prev) => ({ ...prev, phase: p.phase, done: p.done, total: p.total, message: `FFT 全范围搜索 · ${p.phase} ${p.done}/${p.total}` })),
      });
      if (gen !== genRef.current) return;
      setFullRun(run);
      setVersions((v) => ({ ...v, candidates: v.candidates + 1 }));
      if (run.best) {
        setSelected({ dx: run.best.dx, dy: run.best.dy });
        if (draftVersionRef.current === draftVerStart) updateDraft({ dx: run.best.dx, dy: run.best.dy });
        finishSearch({ phase: 'done', message: `FFT 搜索完成：最佳 (${run.best.dx},${run.best.dy})；可再跑 5×5 直接窄窗复核。` });
        pushToast(`FFT 最佳：(${run.best.dx}, ${run.best.dy})`, 'success');
      } else {
        finishSearch({ phase: 'no-candidate', message: run.reason ?? '无合格候选' });
        pushToast(run.reason ?? '无合格候选', 'error');
      }
    } catch (e) {
      handleSearchError(e, gen, token);
      return;
    }
    if (cancelRef.current === token) cancelRef.current = null;
  }, [beginGeneration, currentSignature, finishSearch, handleSearchError, pushToast, updateDraft]);

  const runNarrow = useCallback(
    async (centerOverride?: IntOffset) => {
      const s = stateRef.current;
      const sourcesNow = sourcesRef.current;
      if (!sourcesNow.A || !sourcesNow.B) {
        pushToast('请先载入 A、B 两张图像', 'error');
        return;
      }
      const center = centerOverride ?? s.selected ?? s.fullRun?.best ?? s.draft;
      const cfg = configRef.current;
      const narrowCfg: SearchConfig = {
        dxMin: center.dx - 2,
        dxMax: center.dx + 2,
        dyMin: center.dy - 2,
        dyMax: center.dy + 2,
        minOverlap: cfg.minOverlap,
      };
      const { gen, token } = beginGeneration('narrow');
      const draftVerStart = draftVersionRef.current;
      try {
        const run = await directSearch({
          a: sourcesNow.A.gray,
          b: sourcesNow.B.gray,
          config: narrowCfg,
          kind: 'direct-narrow',
          signature: `${currentSignature(cfg)}#narrow`,
          center,
          token,
          onProgress: (p) => setSearch((prev) => ({ ...prev, done: p.done, total: p.total, message: `5×5 窄窗直接复核 ${p.done}/${p.total}` })),
        });
        if (gen !== genRef.current) return;
        setNarrowRun(run);
        setVersions((v) => ({ ...v, candidates: v.candidates + 1 }));
        if (run.best) {
          setSelected({ dx: run.best.dx, dy: run.best.dy });
          if (draftVersionRef.current === draftVerStart) updateDraft({ dx: run.best.dx, dy: run.best.dy });
          finishSearch({ phase: 'done', message: `5×5 窄窗裁决：(${run.best.dx},${run.best.dy})。` });
          pushToast(`窄窗裁决：(${run.best.dx}, ${run.best.dy})`, 'success');
        } else {
          finishSearch({ phase: 'no-candidate', message: run.reason ?? '窄窗内无合格候选' });
          pushToast(run.reason ?? '窄窗内无合格候选', 'error');
        }
      } catch (e) {
        handleSearchError(e, gen, token);
        return;
      }
      if (cancelRef.current === token) cancelRef.current = null;
    },
    [beginGeneration, currentSignature, finishSearch, handleSearchError, pushToast, updateDraft],
  );

  const cancelSearch = useCallback(() => {
    cancelRef.current?.cancel();
  }, []);

  /** 源或范围变更：作废旧搜索世代并取消在途计算，旧结果不得再提交或覆盖拖动位置。 */
  const invalidateSearch = useCallback((message: string) => {
    genRef.current += 1;
    cancelRef.current?.cancel();
    cancelRef.current = null;
    setSearch({ active: false, mode: null, phase: 'invalidated', done: 0, total: 0, message, agreement: null });
  }, []);

  /* ---------------- 源与范围版本 ---------------- */

  const commitConfig = useCallback(
    (next: SearchConfig): boolean => {
      try {
        const c = validateConfig(next);
        configRef.current = c;
        setConfig(c);
        setVersions((v) => ({ ...v, config: v.config + 1 }));
        invalidateSearch('搜索范围已变更：旧候选已失效，请用新范围重新搜索。');
        return true;
      } catch (e) {
        pushToast('范围无效：' + errMsg(e), 'error');
        return false;
      }
    },
    [invalidateSearch, pushToast],
  );

  const loadSample = useCallback(
    async (sampleId: string) => {
      invalidateSearch('已切换样本：旧候选已失效，正在运行新样本的自动对齐…');
      try {
        const pair = getSamplePair(sampleId);
        const [A, B] = await Promise.all([
          runtimeFromSample(pair.a, sampleId, 'A'),
          runtimeFromSample(pair.b, sampleId, 'B'),
        ]);
        sourcesRef.current = { A, B };
        setSources({ A, B });
        const cfg = { ...pair.config };
        configRef.current = cfg;
        setConfig(cfg);
        draftRef.current = { dx: 0, dy: 0 };
        draftVersionRef.current += 1;
        setDraft({ dx: 0, dy: 0 });
        setSelected(null);
        setVersions((v) => ({ ...v, sources: v.sources + 1, config: v.config + 1 }));
        pushToast(`已载入样本：${pair.name}`, 'success');
        void runPipelineRef.current(cfg);
      } catch (e) {
        pushToast('样本载入失败：' + errMsg(e), 'error');
      }
    },
    [invalidateSearch, pushToast],
  );

  const importSource = useCallback(
    async (slot: 'A' | 'B', file: File) => {
      try {
        const decoded = await decodePngFile(file);
        const meta: SourceMeta = {
          id: `img_${decoded.pixelFingerprint.slice(0, 16)}`,
          name: file.name,
          width: decoded.image.width,
          height: decoded.image.height,
          fingerprint: decoded.pixelFingerprint,
          fileSha256: decoded.fileSha256,
          origin: 'import',
          blobKey: `src:${slot}`,
        };
        await blobPut(`src:${slot}`, file);
        const rt: RuntimeSource = { meta, image: decoded.image, gray: decoded.gray, pngBlob: file };
        const next = { ...sourcesRef.current, [slot]: rt };
        sourcesRef.current = next;
        setSources(next);
        setVersions((v) => ({ ...v, sources: v.sources + 1 }));
        invalidateSearch(`${slot} 源已更换：旧候选已失效，请重新搜索；未修改任何源文件。`);
        pushToast(`${slot} 源已导入：${file.name}（${meta.width}×${meta.height}），原文件未修改`, 'success');
      } catch (e) {
        pushToast('导入失败：' + errMsg(e), 'error');
      }
    },
    [invalidateSearch, pushToast],
  );

  const pickOffset = useCallback(
    (o: IntOffset) => {
      setSelected({ dx: o.dx, dy: o.dy });
      updateDraft(o);
    },
    [updateDraft],
  );

  const adoptDraft = useCallback(
    (kind?: 'auto' | 'manual') => {
      const d = draftRef.current;
      const s = stateRef.current;
      const best = s.fullRun?.best ?? s.narrowRun?.best;
      const resolvedKind = kind ?? (best && best.dx === d.dx && best.dy === d.dy ? 'auto' : 'manual');
      const adoptedPos: AdoptedPosition = {
        dx: d.dx,
        dy: d.dy,
        kind: resolvedKind,
        runId: s.narrowRun?.id ?? s.fullRun?.id,
        signature: currentSignature(),
        at: Date.now(),
      };
      setAdopted(adoptedPos);
      setVersions((v) => ({ ...v, adoption: v.adoption + 1 }));
      pushToast(`已确认采用${resolvedKind === 'auto' ? '自动最佳' : '当前手动'}位置 (${d.dx}, ${d.dy})`, 'success');
    },
    [currentSignature, pushToast],
  );

  /* ---------------- 导出（快照偏移；导出期间可继续拖动）与重读校验 ---------------- */

  const exportCurrent = useCallback(async () => {
    const s = stateRef.current;
    if (!s.sources.A || !s.sources.B) {
      pushToast('缺少 A/B 图像，无法导出', 'error');
      return;
    }
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    // 关键：在点击瞬间快照偏移与源；后续拖动只改 draft，不影响本次导出。
    const snap = { ...draftRef.current };
    const A = s.sources.A;
    const B = s.sources.B;
    const recId = uid('exp');
    try {
      await yieldToUi();
      const comp = composeUnion(A.image, B.image, snap.dx, snap.dy);
      const pngBlob = await encodePngViaCanvas(comp.image);
      const pngKey = `${recId}.png`;
      await blobPut(pngKey, pngBlob);

      const sig = currentSignature();
      const best = s.narrowRun?.best ?? s.fullRun?.best;
      const isAuto = !!best && best.dx === snap.dx && best.dy === snap.dy;
      const adoptedPos: AdoptedPosition = {
        dx: snap.dx,
        dy: snap.dy,
        kind: isAuto ? 'auto' : 'manual',
        runId: s.narrowRun?.id ?? s.fullRun?.id,
        signature: sig,
        at: Date.now(),
      };

      const verify = await verifyExportBlob(pngBlob, A, B, snap.dx, snap.dy);
      const score =
        best && best.dx === snap.dx && best.dy === snap.dy && best.ssd !== null
          ? {
              n: best.n,
              ssdNumerator: best.ssd,
              meanSsd: best.meanSsd ?? best.ssd / best.n,
              engine: best.engine,
              runId: s.narrowRun?.id ?? s.fullRun?.id,
            }
          : undefined;
      const manifest = buildManifest({
        composition: comp,
        aMeta: A.meta,
        bMeta: B.meta,
        offset: snap,
        adopted: adoptedPos,
        score,
        verify,
      });
      const jsonBlob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
      const names = manifestFileName(A.meta.name.replace(/\.png$/i, ''), snap.dx, snap.dy);
      downloadBlob(pngBlob, names.png);
      await new Promise((r) => window.setTimeout(r, 200));
      downloadBlob(jsonBlob, names.json);

      const record: ExportRecord = {
        id: recId,
        at: Date.now(),
        dx: snap.dx,
        dy: snap.dy,
        width: comp.width,
        height: comp.height,
        pngKey,
        manifest,
        verify,
      };
      setExports((prev) => [record, ...prev].slice(0, 20));
      setAdopted(adoptedPos);
      setVersions((v) => ({ ...v, adoption: v.adoption + 1 }));
      pushToast(
        verify.ok
          ? `导出完成：${comp.width}×${comp.height} PNG + JSON；重读 ${verify.checkedPixels.toLocaleString()} 像素全部一致`
          : `导出完成，但重读校验发现 ${verify.mismatches} 处差异，请查看记录`,
        verify.ok ? 'success' : 'error',
      );
    } catch (e) {
      pushToast('导出失败：' + errMsg(e), 'error');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }, [currentSignature, pushToast]);

  const downloadExportPng = useCallback(
    async (rec: ExportRecord) => {
      const blob = await blobGet(rec.pngKey);
      if (!blob) {
        pushToast('导出的 PNG 不在 IndexedDB 中（可能已被浏览器清理）', 'error');
        return;
      }
      downloadBlob(blob, `stitch_dx${rec.dx}_dy${rec.dy}_${rec.width}x${rec.height}.png`);
    },
    [pushToast],
  );

  const downloadExportJson = useCallback((rec: ExportRecord) => {
    const blob = new Blob([JSON.stringify(rec.manifest, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `stitch_dx${rec.dx}_dy${rec.dy}.json`);
  }, []);

  const reverifyExport = useCallback(
    async (recId: string) => {
      const rec = stateRef.current.exports.find((r) => r.id === recId);
      const s = stateRef.current;
      if (!rec || !s.sources.A || !s.sources.B) return;
      if (s.sources.A.meta.fingerprint !== rec.manifest.sources.A.fingerprint || s.sources.B.meta.fingerprint !== rec.manifest.sources.B.fingerprint) {
        pushToast('当前源与该导出记录的图像身份不一致，无法用当前源重读核对', 'error');
        return;
      }
      try {
        const blob = await blobGet(rec.pngKey);
        if (!blob) throw new Error('PNG 二进制缺失');
        const verify = await verifyExportBlob(blob, s.sources.A, s.sources.B, rec.dx, rec.dy);
        setExports((prev) => prev.map((r) => (r.id === recId ? { ...r, verify, manifest: { ...r.manifest, exportVerify: verify } } : r)));
        pushToast(verify.ok ? '重读校验通过：成品像素与规则合成完全一致' : '重读校验发现差异', verify.ok ? 'success' : 'error');
      } catch (e) {
        pushToast('重读校验失败：' + errMsg(e), 'error');
      }
    },
    [pushToast],
  );

  const signature = sources.A && sources.B ? currentSignature() : '';
  const adoptedValid = !!adopted && adopted.signature === signature;

  return {
    booted,
    sources,
    config,
    draft,
    selected,
    adopted,
    adoptedValid,
    fullRun,
    narrowRun,
    exports,
    versions,
    previewMode,
    search,
    exporting,
    saveState,
    toasts,
    signature,
    actions: {
      setPreviewMode,
      updateDraft,
      pickOffset,
      setSelected,
      commitConfig,
      loadSample,
      importSource,
      runPipeline,
      runDirectFull,
      runFftFull,
      runNarrow,
      cancelSearch,
      adoptDraft,
      exportCurrent,
      downloadExportPng,
      downloadExportJson,
      reverifyExport,
      dismissToast,
    },
  };
}

export type StitchStore = ReturnType<typeof useStitchProject>;
