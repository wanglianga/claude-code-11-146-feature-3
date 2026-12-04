import type { RGBAImage } from './types';
import { rgbaToGray, sha256Hex } from './gray';

export interface DecodedPng {
  image: RGBAImage;
  gray: ReturnType<typeof rgbaToGray>;
  pixelFingerprint: string;
  fileSha256: string;
}

function canvasToRgba(canvas: HTMLCanvasElement): RGBAImage {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(imageData.data) };
}

/** 解码导入的不透明 PNG 文件为 RGBA，并计算灰度与双重身份哈希。 */
export async function decodePngFile(file: File): Promise<DecodedPng> {
  if (file.type !== 'image/png' && !/\.png$/i.test(file.name)) {
    throw new Error('仅支持导入 PNG 图像（不透明 PNG）');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileSha256 = await sha256Hex(bytes);
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
    ctx.drawImage(bitmap, 0, 0);
    const image = canvasToRgba(canvas);
    const pixelFingerprint = await sha256Hex(image.data);
    return { image, gray: rgbaToGray(image), pixelFingerprint, fileSha256 };
  } finally {
    bitmap.close();
  }
}

/** 从 IndexedDB 取回的 PNG Blob 重新解码（刷新恢复 / 导出重读校验）。 */
export async function decodePngBlob(blob: Blob): Promise<RGBAImage> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
    ctx.drawImage(bitmap, 0, 0);
    return canvasToRgba(canvas);
  } finally {
    bitmap.close();
  }
}

/** 把合成 RGBA 通过 Canvas 编码为无损 PNG Blob。 */
export async function encodePngViaCanvas(image: RGBAImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建 Canvas 2D 上下文');
  const imgData = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
  ctx.putImageData(imgData, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG 编码失败');
  return blob;
}

/** 触发浏览器下载。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
