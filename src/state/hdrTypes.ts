import type {
  ConfirmationRecord,
  ExposureFrame,
  HdrExportManifest,
  HdrVersionVector,
  ProtectionPair,
  ToneCurveId,
} from '../core/hdr/types';

/** 落盘的帧元数据（像素本身不入库：样本确定性再生，导入帧从 blobs 中的原 PNG 解码）。 */
export type PersistedFrameMeta = Pick<
  ExposureFrame,
  'id' | 'name' | 'width' | 'height' | 't' | 'tNumerator' | 'tDenominator' | 'fingerprint' | 'origin' | 'sampleId' | 'blobKey'
>;

export interface HdrExportRecord {
  id: string;
  at: number;
  width: number;
  height: number;
  pngKey: string;
  groupSignature: string;
  curveId: ToneCurveId;
  w: number;
  readbackOk: boolean;
  readbackMaxAbsDiff: number;
  manifest: HdrExportManifest;
}

/** HDR 工程文档：与拼接工程使用相互独立的 kv 键；融合 H 不持久化，启动时由原灰度确定性重算。 */
export interface PersistedHdrProject {
  schema: 1;
  frames: PersistedFrameMeta[];
  curveId: ToneCurveId;
  w: number;
  pairs: ProtectionPair[];
  confirmation: ConfirmationRecord | null;
  exports: HdrExportRecord[];
  versions: HdrVersionVector;
  savedAt: number;
}
