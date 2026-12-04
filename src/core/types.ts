// 核心领域类型：全部坐标以“像素方格左上角”为整数锚点。
// A 图原点固定在世界坐标 (0,0)；B 图左上角候选位置为 (dx,dy)。

/** 不透明 RGBA 图像（像素数据按行优先，每像素 4 字节）。 */
export interface RGBAImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** 8 位灰度图，口径固定为 round((R+G+B)/3)。 */
export interface GrayImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface IntOffset {
  dx: number;
  dy: number;
}

/** 用户给定的有限整数候选矩形（含端点）。 */
export interface SearchRange {
  dxMin: number;
  dxMax: number;
  dyMin: number;
  dyMax: number;
}

export interface SearchConfig extends SearchRange {
  /** 最小重叠像素数；重叠数不足的候选不参与裁决。 */
  minOverlap: number;
}

/** 两图在某个偏移下的真实交叠矩形（世界坐标，半开区间）。 */
export interface OverlapRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  width: number;
  height: number;
  /** 重叠像素总数 = width * height。 */
  count: number;
  /** 交叠区左上角在 A 图内的像素坐标。 */
  aX0: number;
  aY0: number;
  /** 交叠区左上角在 B 图内的像素坐标。 */
  bX0: number;
  bY0: number;
}

export type ScoreEngine = 'direct' | 'fft' | 'fft-recheck';

/** 单个候选偏移的评分单元；不合格候选 ssd 为 null。 */
export interface CandidateCell {
  dx: number;
  dy: number;
  overlap: OverlapRect;
  /** 真实重叠像素数。 */
  n: number;
  /** 是否达到 minOverlap。 */
  eligible: boolean;
  /** SSD 分子 S = Σ 同坐标灰度差平方（精确整数）。 */
  ssd: number | null;
  /** 分数 = S / n（仅用于展示；裁决用整数交叉乘）。 */
  meanSsd: number | null;
  engine?: ScoreEngine;
  /** FFT 相关值取整后的残差 |fft - round(fft)|。 */
  fftResidual?: number | null;
  /** 在合格候选中的名次（0 为最佳）。 */
  rank?: number;
}

export interface FftArrayInfo {
  name: string;
  dtype: string;
  length: number;
  bytes: number;
  note: string;
}

export interface FftDiagnostics {
  lx: number;
  ly: number;
  padRule: string;
  arrays: FftArrayInfo[];
  /** 一次 2D FFT 拆成的 1D 变换调用数（行 + 列）。 */
  fft1dCalls: number;
  /** 蝶形运算估计次数。 */
  butterflyEstimate: number;
  prepMs: number;
  fftMs: number;
  scoreMs: number;
  totalMs: number;
  maxResidual: number;
  residualThreshold: number;
  /** 因取整不可信而回退逐像素直接复核的候选数。 */
  recheckCount: number;
  /** 直接复核实际求值的像素对总数。 */
  recheckPixelPairs: number;
  /** 相关驻留数组单元数 Lx*Ly。 */
  correlationResidentCells: number;
}

export interface SearchDiagnostics {
  engine: 'direct' | 'fft';
  totalPositions: number;
  eligibleCount: number;
  excludedCount: number;
  /** 直接逐候选扫描时实际累加的像素对总数。 */
  pixelPairEvaluations: number;
  timingMs: number;
  fft?: FftDiagnostics;
}

export type SearchRunKind = 'direct-full' | 'fft-full' | 'direct-narrow';

export interface SearchRun {
  id: string;
  kind: SearchRunKind;
  /** 运行启动时所基于的源+范围+最小重叠签名。 */
  signature: string;
  config: SearchConfig;
  /** 窄窗重算时的中心偏移。 */
  center?: IntOffset;
  /** 范围内全部位置（含不合格），按 dy 外层、dx 内层排列。 */
  cells: CandidateCell[];
  /** 合格候选按统一裁决规则排序。 */
  ranked: CandidateCell[];
  best: CandidateCell | null;
  feasibleCount: number;
  totalPositions: number;
  /** 无合格候选时给用户的原因；有最佳时为 null。 */
  reason: string | null;
  diagnostics: SearchDiagnostics;
  createdAt: number;
  cancelled?: boolean;
}

export type PreviewMode = 'average' | 'flicker' | 'difference';

export interface SourceMeta {
  id: string;
  name: string;
  width: number;
  height: number;
  /** 对 RGBA 像素字节的 SHA-256（图像身份，内容寻址）。 */
  fingerprint: string;
  /** 导入的原始 PNG 文件字节 SHA-256（样本无此字段）。 */
  fileSha256?: string;
  origin: 'import' | 'sample';
  sampleId?: string;
  /** 样本对中该源位于 A（固定原点）还是 B（待平移）侧，用于刷新后复原。 */
  sampleSide?: 'A' | 'B';
  /** IndexedDB blobs 仓库中的键（仅导入源保存原始 PNG）。 */
  blobKey?: string;
}

export interface AdoptedPosition {
  dx: number;
  dy: number;
  kind: 'auto' | 'manual';
  runId?: string;
  signature: string;
  at: number;
}

export interface ExportVerifyReport {
  ok: boolean;
  width: number;
  height: number;
  checkedPixels: number;
  mismatches: number;
  firstMismatch?: string;
  note: string;
}

export interface ExportRecord {
  id: string;
  at: number;
  dx: number;
  dy: number;
  width: number;
  height: number;
  pngKey: string;
  manifest: StitchManifest;
  verify?: ExportVerifyReport;
}

export interface StitchManifest {
  format: 'integer-translation-stitch-manifest';
  schemaVersion: 1;
  createdAt: string;
  coordinateSystem: string;
  grayscale: { formula: string; bitDepth: 8 };
  /** 输出 PNG 像素 (0,0) 对应的世界坐标（并集包围盒左上角）。 */
  worldOrigin: { x: number; y: number };
  outputSize: { width: number; height: number };
  offset: IntOffset;
  sources: {
    A: SourceManifestEntry;
    B: SourceManifestEntry;
  };
  compositionRule: string;
  score?: {
    n: number;
    ssdNumerator: number;
    meanSsd: number;
    engine?: ScoreEngine;
    runId?: string;
  };
  exportVerify?: ExportVerifyReport;
}

export interface SourceManifestEntry {
  id: string;
  name: string;
  width: number;
  height: number;
  fingerprint: string;
  fileSha256?: string;
  origin: 'import' | 'sample';
  sampleId?: string;
  placement: { worldX: number; worldY: number; outX: number; outY: number };
}

export interface VersionVector {
  sources: number;
  config: number;
  candidates: number;
  adoption: number;
}
