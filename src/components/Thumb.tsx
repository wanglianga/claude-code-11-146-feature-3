import { useEffect, useRef } from 'react';
import type { RGBAImage } from '../core/types';

/** 把 RGBA 像素绘制到小 Canvas（像素化缩放），用于源缩略图。 */
export default function Thumb({ image, className }: { image: RGBAImage | null; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !image) return;
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const imgData = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
    ctx.putImageData(imgData, 0, 0);
  }, [image]);
  return <canvas ref={ref} className={className} />;
}
