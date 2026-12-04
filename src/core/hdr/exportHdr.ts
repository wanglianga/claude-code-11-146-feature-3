// HDR 导出：PNG（最近整数 8 位，未测区透明）+ JSON（含原 H、来源权重、曲线、保护对）。
// 显示稿永远从 Float64 原 H 经全局曲线重新映射，禁止拿已调色的显示图反推高范围数据。

import type {
  ConfirmationRecord,
  DisplayImage8,
  ExposureFrame,
  ExposureManifestEntry,
  FusionResult,
  HdrExportManifest,
  ProtectionPair,
  ProtectionVerdict,
  ToneMappedImage,
  ToneCurveSpec,
} from './types';
import { buildValidMask, pixelSourceWeights } from './fusion';
import { quantizationReadback } from './tone';

/** 组装导出 JSON：逐像素保存原浮点 H 与来源权重，未测区 h=null。 */
export function buildHdrManifest(args: {
  frames: ExposureFrame[];
  fusion: FusionResult;
  spec: ToneCurveSpec;
  pairs: ProtectionPair[];
  verdicts: ProtectionVerdict[];
  confirmation: ConfirmationRecord | null;
  readback: ReturnType<typeof quantizationReadback>;
  createdAt: string;
}): HdrExportManifest {
  const { frames, fusion, spec, pairs, verdicts, confirmation, readback, createdAt } = args;
  const frameEntries: ExposureManifestEntry[] = frames.map((f) => {
    const mask = buildValidMask(f);
    return {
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
      validCount: mask.validCount,
      underCount: mask.underCount,
      saturatedCount: mask.saturatedCount,
    };
  });

  const pixels = new Array(fusion.width * fusion.height);
  for (let p = 0; p < pixels.length; p++) {
    const x = p % fusion.width;
    const y = Math.floor(p / fusion.width);
    const measured = fusion.measured[p] === 1;
    pixels[p] = {
      x,
      y,
      measured,
      h: measured ? fusion.h[p] : null,
      weightSum: fusion.weightSum[p],
      sourceCount: fusion.sourceCount[p],
      weights: pixelSourceWeights(fusion, p),
    };
  }

  return {
    format: 'registered-exposure-hdr-manifest',
    schemaVersion: 1,
    createdAt,
    sensorModel:
      '虚构线性传感器：z∈[0,255]，仅 1..254 有效（0=欠曝、255=饱和，不参与反推）；场景值 (z/255)/t；不校正真实相机响应或物体运动。',
    width: fusion.width,
    height: fusion.height,
    frames: frameEntries,
    fusion: {
      groupSignature: fusion.groupSignature,
      rule: '同像素 H = Σ w_i·(z_i/255)/t_i / Σ w_i；所有曝光均无有效值时标 measured=false（无资料，不用 0 补黑）。',
      weightRule: 'w_i = min(z_i, 255-z_i)，仅对有效码值计权。',
      measuredCount: fusion.measuredCount,
      missingCount: fusion.missingCount,
      minH: fusion.minH,
      maxH: fusion.maxH,
      pixels,
    },
    curve: {
      ...spec,
      monotonicNote: '同一条严格单调全局曲线作用于全部实测像素；F(0)=0、F(W)=1；未测区不映射（透明），无局部调整。',
    },
    whitePoint: {
      w: spec.w,
      coversMaxH: fusion.maxH === null || spec.w >= fusion.maxH,
      maxH: fusion.maxH,
    },
    protectionPairs: pairs.map((pair) => ({
      ...pair,
      verdict: verdicts.find((v) => v.pairId === pair.id) ?? null,
    })),
    confirmation,
    quantization: {
      rule: '显示 PNG 灰度 = round(clamp01(F(H))·255) 最近整数；未测区 alpha=0。',
      readbackMaxAbsDiff: readback.maxAbsDiff,
      tolerance: readback.tolerance,
    },
  };
}

/** 通过 Canvas 把 8 位显示稿编码为无损 PNG。 */
export async function encodeDisplayPng(image: DisplayImage8): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('显示稿 PNG 编码失败');
  return blob;
}

/** 重读导出的显示 PNG，并核查量化差 ≤ 1/255、未测区 alpha=0。 */
export async function verifyDisplayPngBlob(blob: Blob, mapped: ToneMappedImage) {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
    ctx.drawImage(bitmap, 0, 0);
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    if (canvas.width !== mapped.width || canvas.height !== mapped.height) {
      throw new Error(`重读 PNG 尺寸 ${canvas.width}×${canvas.height} 与显示稿 ${mapped.width}×${mapped.height} 不一致`);
    }
    const n = mapped.width * mapped.height;
    const gray = new Uint8Array(n);
    const alpha = new Uint8Array(n);
    for (let p = 0; p < n; p++) {
      gray[p] = rgba[p * 4];
      alpha[p] = rgba[p * 4 + 3];
    }
    return quantizationReadback(mapped, gray, alpha);
  } finally {
    bitmap.close();
  }
}
