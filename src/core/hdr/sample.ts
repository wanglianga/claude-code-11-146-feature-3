// 确定性 HDR 样本：同尺寸、同像素对齐的三张 8 位灰度曝光（长 1/8、中 1/32、短 1/128）。
// 场景由虚构线性模型生成：z = clamp(round(255·H·t), 0, 255)，因此保留码值量化造成的真实 H 偏差。
// 四个真值区 H≈0.1 / 0.2 / 10 / 20：左半暗墙（小字）+ 右半明窗（细纹）；
// 另置一块 H=160 的强光源，在三张曝光全部饱和 → 融合后必须为“无资料”。

import type { ExposureFrame, ProtectionPair } from './types';
import { sha256Hex } from '../gray';

export const HDR_SAMPLE_ID = 'hdr-four-zone';
export const SAMPLE_W = 120;
export const SAMPLE_H = 80;

/** 样本固定曝光时间（正有理数）：长 / 中 / 短，覆盖暗墙到明窗。 */
export const SAMPLE_EXPOSURES: { tNumerator: number; tDenominator: number; t: number; name: string }[] = [
  { tNumerator: 1, tDenominator: 8, t: 1 / 8, name: '样本_长曝_t1-8.png' },
  { tNumerator: 1, tDenominator: 32, t: 1 / 32, name: '样本_中曝_t1-32.png' },
  { tNumerator: 1, tDenominator: 128, t: 1 / 128, name: '样本_短曝_t1-128.png' },
];

/** 四个真值区（rect 为半开区间）与可供核查的平坦参考像素。 */
export interface TruthZone {
  key: 'dark-0.1' | 'dark-0.2' | 'bright-10' | 'bright-20';
  truthH: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** 区内不含字/线/补丁的平坦像素（用于量化偏差核查与保护对）。 */
  plainPoint: { x: number; y: number };
}

export const TRUTH_ZONES: TruthZone[] = [
  { key: 'dark-0.1', truthH: 0.1, x0: 0, y0: 0, x1: 60, y1: 40, plainPoint: { x: 8, y: 8 } },
  { key: 'dark-0.2', truthH: 0.2, x0: 0, y0: 40, x1: 60, y1: 80, plainPoint: { x: 8, y: 72 } },
  { key: 'bright-10', truthH: 10, x0: 60, y0: 0, x1: 120, y1: 40, plainPoint: { x: 67, y: 9 } },
  { key: 'bright-20', truthH: 20, x0: 60, y0: 40, x1: 120, y1: 80, plainPoint: { x: 67, y: 71 } },
];

/** 故意全饱和的强光源补丁（三张均 z=255 → 无资料）。 */
export const MISSING_PATCH = { x0: 104, y0: 8, x1: 112, y1: 16, h: 160 };

/** 样本保护对模板（d=0.02）：暗对跨两个暗墙区，亮对跨两个明窗区，均取平坦像素。 */
export function sampleProtectionPairs(at: number): ProtectionPair[] {
  const d01 = TRUTH_ZONES[0].plainPoint;
  const d02 = TRUTH_ZONES[1].plainPoint;
  const b10 = TRUTH_ZONES[2].plainPoint;
  const b20 = TRUTH_ZONES[3].plainPoint;
  return [
    { id: 'pair:dark', a: { ...d01 }, b: { ...d02 }, d: 0.02, createdAt: at },
    { id: 'pair:bright', a: { ...b10 }, b: { ...b20 }, d: 0.02, createdAt: at },
  ];
}

/** 线性传感器码值模型：clamp(round(255·H·t),0,255)。 */
export function linearCode(h: number, t: number): number {
  const z = Math.round(255 * h * t);
  return z <= 0 ? 0 : z >= 255 ? 255 : z;
}

// 5×7 极简点阵字形（只做少量字符，用来在暗墙上刻“小字”）。
const GLYPHS: Record<string, string[]> = {
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
};

function buildSceneRadiance(): Float64Array {
  const n = SAMPLE_W * SAMPLE_H;
  const h = new Float64Array(n);
  const zoneOf = (x: number, y: number): TruthZone =>
    TRUTH_ZONES.find((z) => x >= z.x0 && x < z.x1 && y >= z.y0 && y < z.y1)!;
  for (let y = 0; y < SAMPLE_H; y++) {
    for (let x = 0; x < SAMPLE_W; x++) {
      h[y * SAMPLE_W + x] = zoneOf(x, y).truthH;
    }
  }

  // 暗墙小字：在两个暗区各写两行字，笔画比基底更亮（暗墙 H 低，亮字可读）。
  const writeText = (text: string, ox: number, oy: number, gain: number) => {
    let cx = ox;
    for (const ch of text) {
      const g = GLYPHS[ch];
      if (!g) {
        cx += 6;
        continue;
      }
      for (let gy = 0; gy < 7; gy++) {
        for (let gx = 0; gx < 5; gx++) {
          if (g[gy][gx] !== '1') continue;
          const x = cx + gx;
          const y = oy + gy;
          if (x < 0 || y < 0 || x >= SAMPLE_W || y >= SAMPLE_H) continue;
          const p = y * SAMPLE_W + x;
          h[p] = h[p] * gain; // 局部提亮，仍远小于明窗 H
        }
      }
      cx += 6;
    }
  };
  writeText('HDR', 10, 14, 1.6); // 0.1 区：笔画 H≈0.16
  writeText('WALL', 34, 26, 1.6);
  writeText('DARK', 10, 54, 1.6); // 0.2 区：笔画 H≈0.32
  writeText('WALL', 34, 66, 1.6);

  // 明窗细纹：1px 横竖暗线（H×0.87），只压暗不提亮，保证实测 maxH 不超过真值 20。
  for (let x = 64; x < 120; x += 6) {
    for (let y = 0; y < SAMPLE_H; y++) h[y * SAMPLE_W + x] *= 0.87;
  }
  for (let y = 6; y < SAMPLE_H; y += 6) {
    for (let x = 60; x < 120; x++) h[y * SAMPLE_W + x] *= 0.87;
  }

  // 强光源补丁：三曝全饱和的无资料区。
  for (let y = MISSING_PATCH.y0; y < MISSING_PATCH.y1; y++) {
    for (let x = MISSING_PATCH.x0; x < MISSING_PATCH.x1; x++) {
      h[y * SAMPLE_W + x] = MISSING_PATCH.h;
    }
  }
  return h;
}

export interface HdrSampleScene {
  id: string;
  width: number;
  height: number;
  /** 生成用真实辐射度 H（仅样本侧可见，融合不直接读它）。 */
  radiance: Float64Array;
  /** 三张确定性灰度曝光。 */
  grays: Uint8Array[];
  zones: TruthZone[];
  missingPatch: typeof MISSING_PATCH;
}

let sceneCache: HdrSampleScene | null = null;

/** 生成确定性样本场景与三张曝光灰度（同步、可重复）。 */
export function getHdrSampleScene(): HdrSampleScene {
  if (sceneCache) return sceneCache;
  const radiance = buildSceneRadiance();
  const grays = SAMPLE_EXPOSURES.map((e) => {
    const g = new Uint8Array(SAMPLE_W * SAMPLE_H);
    for (let p = 0; p < g.length; p++) g[p] = linearCode(radiance[p], e.t);
    return g;
  });
  sceneCache = {
    id: HDR_SAMPLE_ID,
    width: SAMPLE_W,
    height: SAMPLE_H,
    radiance,
    grays,
    zones: TRUTH_ZONES,
    missingPatch: MISSING_PATCH,
  };
  return sceneCache;
}

/** 把样本灰度物化为带身份指纹的曝光帧（异步：指纹走 SHA-256）。 */
export async function materializeSampleFrames(): Promise<ExposureFrame[]> {
  const scene = getHdrSampleScene();
  return Promise.all(
    SAMPLE_EXPOSURES.map(async (e, i): Promise<ExposureFrame> => {
      const gray = scene.grays[i];
      const fingerprint = await sha256Hex(gray);
      return {
        id: `hdr_${fingerprint.slice(0, 16)}`,
        name: e.name,
        width: SAMPLE_W,
        height: SAMPLE_H,
        t: e.t,
        tNumerator: e.tNumerator,
        tDenominator: e.tDenominator,
        gray,
        fingerprint,
        origin: 'sample',
        sampleId: HDR_SAMPLE_ID,
      };
    }),
  );
}

/** 灰度转不透明 RGBA（缩略图/掩码可视化用）。 */
export function grayToRgba(gray: Uint8Array, w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    rgba[i] = gray[p];
    rgba[i + 1] = gray[p];
    rgba[i + 2] = gray[p];
    rgba[i + 3] = 255;
  }
  return rgba;
}
