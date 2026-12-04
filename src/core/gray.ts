import type { GrayImage, RGBAImage } from './types';

/**
 * 题目指定的 8 位灰度口径：
 *   gray = round((R + G + B) / 3)
 * 输入为不透明 PNG 解码出的 RGBA；alpha 不参与灰度（导入口径为不透明 PNG）。
 * 由于 R+G+B 为整数且除以 3 的小数部分只可能是 .0/.333/.667，不存在 .5 舍入歧义。
 */
export function rgbaToGray(src: RGBAImage): GrayImage {
  const { width, height, data } = src;
  const gray = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) {
    const sum = data[i] + data[i + 1] + data[i + 2];
    gray[p] = Math.round(sum / 3);
  }
  return { width, height, data: gray };
}

/** 计算 RGBA 像素字节的 SHA-256（内容身份）。浏览器与 Node 22 均有 globalThis.crypto.subtle。 */
export async function sha256Hex(data: Uint8Array | ArrayBuffer): Promise<string> {
  const buf = data instanceof ArrayBuffer ? data : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
