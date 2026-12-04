import type { GrayImage, RGBAImage, SourceMeta } from './types';

/** 运行时源：身份元数据 + 解码像素 + 灰度；导入源附带原始 PNG Blob（存 IndexedDB）。 */
export interface RuntimeSource {
  meta: SourceMeta;
  image: RGBAImage;
  gray: GrayImage;
  pngBlob?: Blob;
}
