import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConfirmationRecord,
  ExposureFrame,
  FusionResult,
  HdrVersionVector,
  ProtectionPair,
  ProtectionVerdict,
  ToneCurveId,
  ToneCurveSpec,
  ValidMask,
} from '../core/hdr/types';
import { buildGroupSignature, buildValidMask, fuseExposureGroup } from '../core/hdr/fusion';
import {
  applyToneCurve,
  buildConfirmation,
  checkWhitePoint,
  evaluatePairs,
  makeCurveSpec,
  mapToDisplay8,
} from '../core/hdr/tone';
import {
  HDR_SAMPLE_ID,
  materializeSampleFrames,
} from '../core/hdr/sample';
import { buildHdrManifest, encodeDisplayPng, verifyDisplayPngBlob } from '../core/hdr/exportHdr';
import { rgbaToGray, sha256Hex } from '../core/gray';
import { decodePngFile, decodePngBlob, downloadBlob } from '../core/browserMedia';
import { blobGet, blobPut, kvGet, kvSet } from '../core/idb';
import { uid } from '../core/prng';
import type { HdrExportRecord, PersistedFrameMeta, PersistedHdrProject } from './hdrTypes';
import type { SaveState, ToastItem } from './types';

const HDR_PROJECT_KEY = 'hdr-project:v1';
const INITIAL_VERSIONS: HdrVersionVector = { group: 0, fusion: 0, curve: 0, confirmation: 0 };

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 给任意 H 取一个覆盖它的显示白点（样本场景固定设计值 20）。 */
function coveringW(maxH: number | null, fallback = 1): number {
  if (maxH === null) return fallback;
  return Math.max(maxH, fallback);
}

export function useHdrProject() {
  const [booted, setBooted] = useState(false);
  const [frames, setFrames] = useState<ExposureFrame[]>([]);
  const [curveId, setCurveId] = useState<ToneCurveId>('reinhard-normalized');
  const [w, setW] = useState<number>(20);
  const [pairs, setPairs] = useState<ProtectionPair[]>([]);
  const [confirmation, setConfirmation] = useState<ConfirmationRecord | null>(null);
  const [exports, setExports] = useState<HdrExportRecord[]>([]);
  const [versions, setVersions] = useState<HdrVersionVector>(INITIAL_VERSIONS);
  const [saveState, setSaveState] = useState<SaveState>({ status: 'idle' });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [exporting, setExporting] = useState(false);
  const [inspect, setInspect] = useState<{ x: number; y: number } | null>(null);

  const framesRef = useRef(frames);
  framesRef.current = frames;
  const toastIdRef = useRef(0);
  const exportingRef = useRef(false);

  const pushToast = useCallback((text: string, kind: ToastItem['kind'] = 'info') => {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev.slice(-4), { id, text, kind }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 7000);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  /* ---------------- 派生：融合稿、掩码、曲线、裁决（H 永远是独立高范围数据） ---------------- */

  const groupSignature = useMemo(() => buildGroupSignature(frames), [frames]);
  const fusion: FusionResult | null = useMemo(
    () => (frames.length ? fuseExposureGroup(frames, 0) : null),
    [frames],
  );
  const masks: ValidMask[] = useMemo(() => frames.map(buildValidMask), [frames]);

  const wp = useMemo(() => (fusion ? checkWhitePoint(w, fusion) : { ok: false, reason: '尚无融合稿' }), [fusion, w]);
  const spec: ToneCurveSpec | null = useMemo(() => (wp.ok && fusion ? makeCurveSpec(curveId, w) : null), [curveId, w, wp.ok, fusion]);
  const mapped = useMemo(() => (fusion && spec ? applyToneCurve(fusion, spec) : null), [fusion, spec]);
  const verdicts: ProtectionVerdict[] = useMemo(
    () => (fusion && spec ? evaluatePairs(pairs, fusion, spec) : []),
    [fusion, spec, pairs],
  );
  const allPairsPass = pairs.length > 0 && verdicts.every((v) => v.pass);
  // 确认记录仍与当前融合+曲线+保护对一致才有效（旧结果不能回填新图/新 W）。
  const confirmationValid =
    !!confirmation &&
    !!fusion &&
    !!spec &&
    confirmation.fusionSignature === fusion.groupSignature &&
    confirmation.curve.id === spec.id &&
    confirmation.curve.w === spec.w &&
    confirmation.pairIds.length === pairs.length &&
    confirmation.pairIds.every((id) => pairs.some((p) => p.id === id));

  /* ---------------- 启动：恢复独立 HDR 工程，否则载入确定性样本 ---------------- */

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const doc = await kvGet<PersistedHdrProject>(HDR_PROJECT_KEY);
        if (!alive) return;
        if (doc && doc.frames.length > 0) {
          const restored: ExposureFrame[] = [];
          for (const meta of doc.frames) {
            if (meta.origin === 'sample' && meta.sampleId === HDR_SAMPLE_ID) {
              const sample = await materializeSampleFrames();
              const hit = sample.find((f) => f.fingerprint === meta.fingerprint);
              if (hit) restored.push(hit);
            } else if (meta.blobKey) {
              const blob = await blobGet(meta.blobKey);
              if (!blob) continue;
              const rgba = await decodePngBlob(blob);
              const gray = rgbaToGray(rgba).data;
              restored.push({ ...meta, gray });
            }
          }
          if (!alive) return;
          if (restored.length === 0) throw new Error('工程帧均无法恢复（样本/Blob 缺失）');
          setFrames(restored);
          setCurveId(doc.curveId);
          setW(doc.w);
          setPairs(doc.pairs ?? []);
          setExports(doc.exports ?? []);
          setVersions(doc.versions ?? INITIAL_VERSIONS);
          // 恢复后按当前融合与曲线重新裁决，过期确认直接丢弃。
          setConfirmation(null);
          setBooted(true);
        } else {
          const sampleFrames = await materializeSampleFrames();
          if (!alive) return;
          setFrames(sampleFrames);
          setW(20);
          setVersions({ group: 1, fusion: 1, curve: 1, confirmation: 0 });
          setBooted(true);
        }
      } catch (e) {
        if (alive) {
          pushToast(`HDR 工程恢复失败：${errMsg(e)}，已回退到内置样本`, 'error');
          const sampleFrames = await materializeSampleFrames().catch(() => []);
          if (alive && sampleFrames.length) {
            setFrames(sampleFrames);
            setW(20);
            setVersions({ group: 1, fusion: 1, curve: 1, confirmation: 0 });
          }
          setBooted(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [pushToast]);

  /* ---------------- 自动保存（独立 kv，防抖 + 隐藏兜底） ---------------- */

  const buildDoc = useCallback((): PersistedHdrProject => {
    const metas: PersistedFrameMeta[] = framesRef.current.map((f) => ({
      id: f.id,
      name: f.name,
      width: f.width,
      height: f.height,
      t: f.t,
      tNumerator: f.tNumerator,
      tDenominator: f.tDenominator,
      fingerprint: f.fingerprint,
      origin: f.origin,
      sampleId: f.sampleId,
      blobKey: f.blobKey,
    }));
    return {
      schema: 1,
      frames: metas,
      curveId,
      w,
      pairs,
      confirmation,
      exports,
      versions,
      savedAt: Date.now(),
    };
  }, [curveId, w, pairs, confirmation, exports, versions]);

  useEffect(() => {
    if (!booted) return;
    setSaveState({ status: 'saving' });
    const t = window.setTimeout(() => {
      kvSet(HDR_PROJECT_KEY, buildDoc())
        .then(() => setSaveState({ status: 'saved', at: Date.now() }))
        .catch(() => setSaveState({ status: 'error' }));
    }, 400);
    return () => window.clearTimeout(t);
  }, [booted, buildDoc]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void kvSet(HDR_PROJECT_KEY, buildDoc()).catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [buildDoc]);

  /* ---------------- 版本规则辅助 ---------------- */

  /** 曝光组变更：旧融合稿与确认显示全部作废，曲线资格按新 maxH 重判。 */
  const invalidateForGroup = useCallback((nextFrames: ExposureFrame[]) => {
    setConfirmation(null);
    setVersions((v) => ({ group: v.group + 1, fusion: v.fusion + 1, curve: v.curve + 1, confirmation: v.confirmation + 1 }));
    const probe = nextFrames.length ? fuseExposureGroup(nextFrames, 0) : null;
    setW((prevW) => (probe && probe.maxH !== null && prevW < probe.maxH ? coveringW(probe.maxH) : prevW));
  }, []);

  /** 曲线/W 变更：曲线规格与确认显示升版，融合 H 不动。 */
  const invalidateCurve = useCallback(() => {
    setConfirmation(null);
    setVersions((v) => ({ ...v, curve: v.curve + 1, confirmation: v.confirmation + 1 }));
  }, []);

  /** 保护对变更/确认：只升确认显示版本，曝光组、融合稿、曲线规格均不动。 */
  const bumpConfirmation = useCallback(() => {
    setConfirmation(null);
    setVersions((v) => ({ ...v, confirmation: v.confirmation + 1 }));
  }, []);

  /* ---------------- 曝光组动作 ---------------- */

  const loadSample = useCallback(async () => {
    try {
      const sampleFrames = await materializeSampleFrames();
      setFrames(sampleFrames);
      setW(20);
      setConfirmation(null);
      setInspect(null);
      setVersions((v) => ({ group: v.group + 1, fusion: v.fusion + 1, curve: v.curve + 1, confirmation: v.confirmation + 1 }));
      pushToast('已载入确定性四区曝光样本（长 1/8、中 1/32、短 1/128；含一处三曝全饱和无资料区）', 'success');
    } catch (e) {
      pushToast('样本载入失败：' + errMsg(e), 'error');
    }
  }, [pushToast]);

  const importFrame = useCallback(
    async (file: File, tNumerator: number, tDenominator: number) => {
      try {
        if (!(tNumerator > 0) || !(tDenominator > 0) || !Number.isInteger(tNumerator) || !Number.isInteger(tDenominator)) {
          throw new Error('曝光时间必须为正整数分子/分母（正有理数）');
        }
        const decoded = await decodePngFile(file);
        const gray = rgbaToGray(decoded.image).data;
        const current = framesRef.current;
        if (current.length > 0) {
          const base = current[0];
          if (decoded.image.width !== base.width || decoded.image.height !== base.height) {
            throw new Error(`尺寸不一致：导入图 ${decoded.image.width}×${decoded.image.height}，组基准 ${base.width}×${base.height}（本模式要求同尺寸像素对齐）`);
          }
        }
        const fingerprint = await sha256Hex(gray);
        if (current.some((f) => f.fingerprint === fingerprint && f.tNumerator === tNumerator && f.tDenominator === tDenominator)) {
          throw new Error('相同像素与曝光时间的帧已在组内');
        }
        const id = `hdr_${fingerprint.slice(0, 16)}`;
        const blobKey = `hdr-src:${id}`;
        await blobPut(blobKey, file);
        const frame: ExposureFrame = {
          id,
          name: file.name,
          width: decoded.image.width,
          height: decoded.image.height,
          t: tNumerator / tDenominator,
          tNumerator,
          tDenominator,
          gray,
          fingerprint,
          origin: 'import',
          blobKey,
        };
        const next = [...current, frame];
        setFrames(next);
        invalidateForGroup(next);
        pushToast(`已加入曝光：${file.name}（${frame.width}×${frame.height}，t=${tNumerator}/${tDenominator}）；已按新组重融合`, 'success');
      } catch (e) {
        pushToast('曝光导入失败：' + errMsg(e), 'error');
      }
    },
    [invalidateForGroup, pushToast],
  );

  const removeFrame = useCallback(
    (id: string) => {
      const next = framesRef.current.filter((f) => f.id !== id);
      setFrames(next);
      invalidateForGroup(next);
      pushToast('已移除一张曝光并按当前组重融合', 'info');
    },
    [invalidateForGroup, pushToast],
  );

  const setFrameExposure = useCallback(
    (id: string, tNumerator: number, tDenominator: number) => {
      if (!(tNumerator > 0) || !(tDenominator > 0) || !Number.isInteger(tNumerator) || !Number.isInteger(tDenominator)) {
        pushToast('曝光时间必须为正整数分子/分母', 'error');
        return;
      }
      const next = framesRef.current.map((f) =>
        f.id === id ? { ...f, tNumerator, tDenominator, t: tNumerator / tDenominator } : f,
      );
      setFrames(next);
      invalidateForGroup(next);
      pushToast(`曝光时间改为 t=${tNumerator}/${tDenominator}，已重融合（原 H 不回填）`, 'info');
    },
    [invalidateForGroup, pushToast],
  );

  const clearGroup = useCallback(() => {
    setFrames([]);
    setConfirmation(null);
    setInspect(null);
    setVersions((v) => ({ group: v.group + 1, fusion: v.fusion + 1, curve: v.curve + 1, confirmation: v.confirmation + 1 }));
    pushToast('已清空曝光组：融合稿、显示稿与确认全部作废', 'info');
  }, [pushToast]);

  /* ---------------- 曲线与白点（只重映射，不触碰 H） ---------------- */

  const changeCurve = useCallback(
    (nextCurve: ToneCurveId) => {
      if (nextCurve === curveId) return;
      setCurveId(nextCurve);
      invalidateCurve();
      pushToast('已切换全局曲线并重新映射，原浮点 H 不变', 'info');
    },
    [curveId, invalidateCurve, pushToast],
  );

  const changeW = useCallback(
    (next: number) => {
      if (!(next > 0) || !Number.isFinite(next)) {
        pushToast('白点 W 必须为正有限数', 'error');
        return;
      }
      if (fusion && fusion.maxH !== null && next < fusion.maxH) {
        pushToast(`W=${next} 不能覆盖实际融合 maxH=${fusion.maxH.toFixed(4)}，已拒绝（不会偷偷裁切高亮）`, 'error');
        return;
      }
      setW(next);
      invalidateCurve();
      pushToast(`白点改为 W=${next}：仅重新映射与保护资格，融合 H 不变`, 'info');
    },
    [fusion, invalidateCurve, pushToast],
  );

  /* ---------------- 保护对 ---------------- */

  const addPair = useCallback(
    (a: { x: number; y: number }, b: { x: number; y: number }, d: number) => {
      if (!fusion) {
        pushToast('尚无融合稿，无法标注保护对', 'error');
        return;
      }
      if (!(d > 0) || d > 1) {
        pushToast('最小输出差 d 必须在 (0,1] 内', 'error');
        return;
      }
      for (const pt of [a, b]) {
        if (pt.x < 0 || pt.y < 0 || pt.x >= fusion.width || pt.y >= fusion.height) {
          pushToast(`保护对像素越界：(${pt.x},${pt.y})`, 'error');
          return;
        }
      }
      const pair: ProtectionPair = { id: uid('pair'), a: { ...a }, b: { ...b }, d, createdAt: Date.now() };
      setPairs((prev) => [...prev, pair]);
      bumpConfirmation();
    },
    [fusion, bumpConfirmation, pushToast],
  );

  const removePair = useCallback(
    (id: string) => {
      setPairs((prev) => prev.filter((p) => p.id !== id));
      bumpConfirmation();
      pushToast('已撤销一个保护对，需全部合格后重新确认', 'info');
    },
    [bumpConfirmation, pushToast],
  );

  const clearPairs = useCallback(() => {
    if (pairs.length === 0) return;
    setPairs([]);
    bumpConfirmation();
  }, [pairs.length, bumpConfirmation]);

  /* ---------------- 确认显示（所有保护对合格才确认） ---------------- */

  const confirmDisplay = useCallback(() => {
    if (!fusion || !spec) {
      pushToast('融合稿或白点不合规，无法确认', 'error');
      return;
    }
    if (pairs.length === 0) {
      pushToast('至少标注一个明暗保护对且全部合格后才能确认', 'error');
      return;
    }
    const record = buildConfirmation({ fusion, spec, pairs, at: Date.now(), id: uid('cfm') });
    if (!record.allPass) {
      const bad = record.verdicts.filter((v) => !v.pass).map((v) => v.reason).join('；');
      pushToast(`确认被拒绝：存在不合格保护对（${bad}）`, 'error');
      return;
    }
    setConfirmation(record);
    setVersions((v) => ({ ...v, confirmation: v.confirmation + 1 }));
    pushToast(
      `确认显示通过：${pairs.length} 个保护对全部合格；暗对级差 ${record.designGaps.dark?.toFixed(5) ?? '—'}、亮对级差 ${record.designGaps.bright?.toFixed(5) ?? '—'}`,
      'success',
    );
  }, [fusion, spec, pairs, pushToast]);

  /* ---------------- 导出 PNG + JSON（含原 H/权重/曲线/保护对）与重读核查 ---------------- */

  const exportDisplay = useCallback(async () => {
    const s = { fusion: framesRef.current.length ? fusion : null, spec, mapped, pairs };
    if (!s.fusion || !s.spec || !s.mapped) {
      pushToast('融合稿或白点不合规，无法导出', 'error');
      return;
    }
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    const recId = uid('hdrexp');
    try {
      const display8 = mapToDisplay8(s.mapped);
      const pngBlob = await encodeDisplayPng(display8);
      const pngKey = `${recId}.png`;
      await blobPut(pngKey, pngBlob);
      const readback = await verifyDisplayPngBlob(pngBlob, s.mapped);
      const currentVerdicts = evaluatePairs(s.pairs, s.fusion, s.spec);
      const record = confirmationValid ? confirmation : null;
      const manifest = buildHdrManifest({
        frames: framesRef.current,
        fusion: s.fusion,
        spec: s.spec,
        pairs: s.pairs,
        verdicts: currentVerdicts,
        confirmation: record,
        readback,
        createdAt: new Date().toISOString(),
      });
      const jsonBlob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
      const base = `hdr_${s.spec.id}_W${s.spec.w}`.replace(/[^\w.-]+/g, '_');
      downloadBlob(pngBlob, `${base}.png`);
      await new Promise((r) => window.setTimeout(r, 200));
      downloadBlob(jsonBlob, `${base}.json`);

      const exportRecord: HdrExportRecord = {
        id: recId,
        at: Date.now(),
        width: s.fusion.width,
        height: s.fusion.height,
        pngKey,
        groupSignature: s.fusion.groupSignature,
        curveId: s.spec.id,
        w: s.spec.w,
        readbackOk: readback.ok,
        readbackMaxAbsDiff: readback.maxAbsDiff,
        manifest,
      };
      setExports((prev) => [exportRecord, ...prev].slice(0, 20));
      pushToast(
        readback.ok
          ? `导出完成：PNG + 含原 H/权重/曲线/保护对的 JSON；重读最大量化差 ${readback.maxAbsDiff.toFixed(6)} ≤ 1/255`
          : `导出完成但重读核查未过：${readback.firstBad}`,
        readback.ok ? 'success' : 'error',
      );
    } catch (e) {
      pushToast('HDR 导出失败：' + errMsg(e), 'error');
    } finally {
      exportingRef.current = false;
      setExporting(false);
    }
  }, [fusion, spec, mapped, pairs, confirmation, confirmationValid, pushToast]);

  const downloadExportPng = useCallback(
    async (rec: HdrExportRecord) => {
      const blob = await blobGet(rec.pngKey);
      if (!blob) {
        pushToast('导出的 PNG 不在 IndexedDB 中', 'error');
        return;
      }
      downloadBlob(blob, `hdr_${rec.curveId}_W${rec.w}.png`);
    },
    [pushToast],
  );

  const downloadExportJson = useCallback((rec: HdrExportRecord) => {
    const blob = new Blob([JSON.stringify(rec.manifest, null, 2)], { type: 'application/json' });
    downloadBlob(blob, `hdr_${rec.curveId}_W${rec.w}.json`);
  }, []);

  const reverifyExport = useCallback(
    async (recId: string) => {
      const rec = exports.find((r) => r.id === recId);
      if (!rec || !mapped) return;
      if (rec.groupSignature !== groupSignature) {
        pushToast('该导出来自旧曝光组，当前融合已变更，不能用显示图替代原高范围数据重读', 'error');
        return;
      }
      const blob = await blobGet(rec.pngKey);
      if (!blob) {
        pushToast('PNG 二进制缺失', 'error');
        return;
      }
      try {
        const readback = await verifyDisplayPngBlob(blob, mapped);
        setExports((prev) =>
          prev.map((r) =>
            r.id === recId
              ? { ...r, readbackOk: readback.ok, readbackMaxAbsDiff: readback.maxAbsDiff, manifest: { ...r.manifest, quantization: { ...r.manifest.quantization, readbackMaxAbsDiff: readback.maxAbsDiff } } }
              : r,
          ),
        );
        pushToast(readback.ok ? `重读核查通过：最大量化差 ${readback.maxAbsDiff.toFixed(6)} ≤ 1/255` : `重读不合格：${readback.firstBad}`, readback.ok ? 'success' : 'error');
      } catch (e) {
        pushToast('重读核查失败：' + errMsg(e), 'error');
      }
    },
    [exports, mapped, groupSignature, pushToast],
  );

  return {
    booted,
    frames,
    masks,
    fusion,
    groupSignature,
    curveId,
    w,
    wp,
    spec,
    mapped,
    pairs,
    verdicts,
    allPairsPass,
    confirmation,
    confirmationValid,
    exports,
    versions,
    saveState,
    toasts,
    exporting,
    inspect,
    actions: {
      setInspect,
      loadSample,
      importFrame,
      removeFrame,
      setFrameExposure,
      clearGroup,
      changeCurve,
      changeW,
      addPair,
      removePair,
      clearPairs,
      confirmDisplay,
      exportDisplay,
      downloadExportPng,
      downloadExportJson,
      reverifyExport,
      dismissToast,
    },
  };
}

export type HdrStore = ReturnType<typeof useHdrProject>;
