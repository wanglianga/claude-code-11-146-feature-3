import type { ExportVerifyReport } from './types';
import { decodePngBlob } from './browserMedia';
import { compareRgba, composeUnion } from './compose';
import type { RuntimeSource } from './runtime';

/**
 * 导出后重读成品 PNG，按清单中的偏移重新合成期望像素并逐像素核对
 * （尺寸、世界原点隐含在合成包围盒中；PNG 为无损编码）。
 */
export async function verifyExportBlob(
  pngBlob: Blob,
  a: RuntimeSource,
  b: RuntimeSource,
  dx: number,
  dy: number,
): Promise<ExportVerifyReport> {
  const decoded = await decodePngBlob(pngBlob);
  const expected = composeUnion(a.image, b.image, dx, dy);
  const diff = compareRgba(expected.image, decoded);
  return {
    ok: diff.ok,
    width: diff.width,
    height: diff.height,
    checkedPixels: diff.checkedPixels,
    mismatches: diff.mismatches,
    firstMismatch: diff.firstMismatch
      ? `(${diff.firstMismatch.x},${diff.firstMismatch.y}) expected ${diff.firstMismatch.expected.join(',')} actual ${diff.firstMismatch.actual.join(',')}`
      : undefined,
    note: diff.ok
      ? `重读 PNG ${diff.width}×${diff.height}，${diff.checkedPixels} 像素 RGBA 与规则合成结果完全一致（含透明空洞）。`
      : `重读 PNG 与规则合成存在 ${diff.mismatches} 个像素通道不一致。`,
  };
}
