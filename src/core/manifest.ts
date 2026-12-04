import type {
  AdoptedPosition,
  ExportVerifyReport,
  SourceMeta,
  StitchManifest,
} from './types';
import type { CompositionResult } from './compose';

export function buildManifest(args: {
  composition: CompositionResult;
  aMeta: SourceMeta;
  bMeta: SourceMeta;
  offset: { dx: number; dy: number };
  adopted?: AdoptedPosition | null;
  score?: StitchManifest['score'];
  verify?: ExportVerifyReport;
  createdAt?: string;
}): StitchManifest {
  const { composition: c, aMeta, bMeta, offset } = args;
  return {
    format: 'integer-translation-stitch-manifest',
    schemaVersion: 1,
    createdAt: args.createdAt ?? new Date().toISOString(),
    coordinateSystem:
      '像素方格左上角为整数锚点；A 图原点固定为世界 (0,0)；B 左上角世界坐标即 (dx,dy)；输出 PNG 像素 (0,0) 对应 worldOrigin。',
    grayscale: { formula: 'round((R+G+B)/3)', bitDepth: 8 },
    worldOrigin: { ...c.origin },
    outputSize: { width: c.width, height: c.height },
    offset: { ...offset },
    sources: {
      A: {
        id: aMeta.id,
        name: aMeta.name,
        width: aMeta.width,
        height: aMeta.height,
        fingerprint: aMeta.fingerprint,
        fileSha256: aMeta.fileSha256,
        origin: aMeta.origin,
        sampleId: aMeta.sampleId,
        placement: { worldX: 0, worldY: 0, outX: c.aPlacement.outX, outY: c.aPlacement.outY },
      },
      B: {
        id: bMeta.id,
        name: bMeta.name,
        width: bMeta.width,
        height: bMeta.height,
        fingerprint: bMeta.fingerprint,
        fileSha256: bMeta.fileSha256,
        origin: bMeta.origin,
        sampleId: bMeta.sampleId,
        placement: {
          worldX: offset.dx,
          worldY: offset.dy,
          outX: c.bPlacement.outX,
          outY: c.bPlacement.outY,
        },
      },
    },
    compositionRule:
      '输出为两图并集整数包围盒；非重叠区域沿用各自原始 RGB；重叠区域逐通道 round((A+B)/2)；两图均未覆盖的空洞 alpha=0 透明；两源文件不修改。',
    score: args.score,
    exportVerify: args.verify,
  };
}

export function manifestFileName(base: string, dx: number, dy: number): { png: string; json: string } {
  const safe = base.replace(/[^\w.-]+/g, '_').slice(0, 40) || 'stitch';
  const tag = `dx${dx >= 0 ? '+' : ''}${dx}_dy${dy >= 0 ? '+' : ''}${dy}`;
  return { png: `${safe}_${tag}.png`, json: `${safe}_${tag}.json` };
}
