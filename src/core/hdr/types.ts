// 高范围曝光融合（HDR 注册曝光组）领域类型。
// 口径：本题虚构线性传感器；8 位灰度码值 z∈[0,255]，仅 1..254 为有效样本，
// 0=欠曝、255=饱和，均不参与反推。不校正真实相机响应或物体运动。

/** 一张已注册曝光：同尺寸、同像素对齐的 8 位灰度图 + 正有理曝光时间 t。 */
export interface ExposureFrame {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 正有理曝光时间（数值上为有限正数；分子/分母保留有理口径）。 */
  t: number;
  tNumerator: number;
  tDenominator: number;
  /** 8 位灰度码值，行优先。 */
  gray: Uint8Array;
  /** 图像像素身份（灰度字节 SHA-256，样本可确定性再生）。 */
  fingerprint: string;
  origin: 'sample' | 'import';
  /** 内置样本 id（导入帧无此字段）。 */
  sampleId?: string;
  /** 导入帧在 IndexedDB blobs 仓库中的原始 PNG 键。 */
  blobKey?: string;
}

/** 单张曝光的有效掩码：true 表示码值 1..254（参与反推）。 */
export interface ValidMask {
  width: number;
  height: number;
  data: Uint8Array; // 0/1
  /** 有效像素数。 */
  validCount: number;
  /** 欠曝（z=0）与饱和（z=255）计数。 */
  underCount: number;
  saturatedCount: number;
}

/**
 * 融合稿（独立高范围数据，绝不因显示调色被覆盖）。
 * 每个像素：有有效样本时 H=加权平均场景值；无任何有效样本时 measured=false（无资料）。
 */
export interface FusionResult {
  width: number;
  height: number;
  /** 浮点融合场景值 H；无资料位置为 NaN。 */
  h: Float64Array;
  /** 该像素是否有实测（false=无资料，禁止用 0 补黑冒充实测）。 */
  measured: Uint8Array;
  /** 融合该像素所用有效样本的权重之和（无资料为 0）。 */
  weightSum: Float64Array;
  /** 融合该像素的有效曝光数。 */
  sourceCount: Uint16Array;
  /** 实测像素数。 */
  measuredCount: number;
  /** 无资料像素数。 */
  missingCount: number;
  /** 实测 H 的最大值（无实测时为 null）；白点 W 必须覆盖它。 */
  maxH: number | null;
  minH: number | null;
  /** 每像素每张曝光的来源权重（无效样本权重记 0），行优先 [p][frame]。 */
  sourceWeights: Float64Array;
  /** 融合所基于的曝光组身份（帧 id + t + 指纹签名）。 */
  groupSignature: string;
  frameIds: string[];
  createdAt: number;
}

export type ToneCurveId = 'reinhard-normalized' | 'log-normalized';

export interface ToneCurveSpec {
  id: ToneCurveId;
  /** 显示白点 W：正数且不小于所有有效 H。 */
  w: number;
  /** 可验证的全局曲线公式文本。 */
  formula: string;
}

/** 曲线映射结果：输出 0..1；未测区为 NaN（显示透明）。 */
export interface ToneMappedImage {
  width: number;
  height: number;
  /** 0..1 浮点显示值，无资料为 NaN。 */
  values: Float64Array;
  measured: Uint8Array;
  spec: ToneCurveSpec;
  /** 映射所基于的融合稿签名。 */
  fusionSignature: string;
}

/** 用户标注的明暗参考像素对（a 应为较暗点）。 */
export interface ProtectionPair {
  id: string;
  /** 较暗参考像素。 */
  a: { x: number; y: number };
  /** 较亮参考像素。 */
  b: { x: number; y: number };
  /** 最小输出差 d（0<d<=1）。 */
  d: number;
  createdAt: number;
}

export interface ProtectionVerdict {
  pairId: string;
  /** 两点是否都有实测 H。 */
  bothMeasured: boolean;
  hA: number;
  hB: number;
  /** H 低者是否严格更低（要求 hA<hB；反向时不合格）。 */
  orderOk: boolean;
  outA: number;
  outB: number;
  /** 实际输出级差 outB-outA（无资料时为 NaN）。 */
  actualDiff: number;
  d: number;
  /** 严格更低且差不小于 d。 */
  pass: boolean;
  reason: string;
}

/** 确认显示（独立持版；所有保护对合格才允许确认）。 */
export interface ConfirmationRecord {
  id: string;
  at: number;
  groupSignature: string;
  fusionSignature: string;
  curve: ToneCurveSpec;
  pairIds: string[];
  verdicts: ProtectionVerdict[];
  allPass: boolean;
  /** 确认时两处设计级差（暗对/亮对代表值，来自实际映射，非生成真值）。 */
  designGaps: { dark: number | null; bright: number | null };
}

/** 8 位显示稿：最近整数映射；未测区 alpha=0 透明。 */
export interface DisplayImage8 {
  width: number;
  height: number;
  /** RGBA 字节；实测区灰度=round(clamp01(v)*255)、alpha=255；未测区 alpha=0。 */
  rgba: Uint8ClampedArray;
}

/** 导出 JSON 中单帧描述。 */
export interface ExposureManifestEntry {
  id: string;
  name: string;
  width: number;
  height: number;
  t: number;
  tNumerator: number;
  tDenominator: number;
  fingerprint: string;
  origin: 'sample' | 'import';
  sampleId?: string;
  validCount: number;
  underCount: number;
  saturatedCount: number;
}

/** 导出 JSON：含原 H、权重、曲线、保护对（显示图不能替代原高范围数据）。 */
export interface HdrExportManifest {
  format: 'registered-exposure-hdr-manifest';
  schemaVersion: 1;
  createdAt: string;
  sensorModel: string;
  width: number;
  height: number;
  frames: ExposureManifestEntry[];
  fusion: {
    groupSignature: string;
    rule: string;
    weightRule: string;
    measuredCount: number;
    missingCount: number;
    minH: number | null;
    maxH: number | null;
    /** 每个像素一条：{x,y,h,measured,weightSum,sourceCount,weights:[]}；无资料 h=null。 */
    pixels: Array<{
      x: number;
      y: number;
      measured: boolean;
      h: number | null;
      weightSum: number;
      sourceCount: number;
      weights: number[];
    }>;
  };
  curve: ToneCurveSpec & { monotonicNote: string };
  whitePoint: { w: number; coversMaxH: boolean; maxH: number | null };
  protectionPairs: Array<ProtectionPair & { verdict: ProtectionVerdict | null }>;
  confirmation: ConfirmationRecord | null;
  quantization: { rule: string; readbackMaxAbsDiff: number; tolerance: number };
}

/** 四个独立版本：曝光组 / 融合稿 / 曲线规格 / 确认显示。 */
export interface HdrVersionVector {
  group: number;
  fusion: number;
  curve: number;
  confirmation: number;
}
