import type { RGBAImage, SearchConfig } from './types';
import { rgbaToGray } from './gray';
import { mulberry32 } from './prng';

export interface GeneratedSource {
  name: string;
  image: RGBAImage;
  gray: ReturnType<typeof rgbaToGray>;
}

export interface SamplePair {
  id: string;
  name: string;
  description: string;
  /** 裁片 B 相对 A 固定原点的已知真实平移。 */
  trueOffset: { dx: number; dy: number };
  config: SearchConfig;
  a: GeneratedSource;
  b: GeneratedSource;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function makeCanvasImage(w: number, h: number): RGBAImage {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

function setPx(img: RGBAImage, x: number, y: number, r: number, g: number, b: number, a = 255): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const i = (y * img.width + x) * 4;
  // 源-over 混合，保证生成纹理里的图形有抗锯齿式重叠层次。
  const aa = a / 255;
  if (aa >= 1 || img.data[i + 3] === 0) {
    img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
  } else {
    const da = img.data[i + 3] / 255;
    const outA = aa + da * (1 - aa);
    const inv = 1 - aa;
    img.data[i] = Math.round((r * aa + img.data[i] * da * inv) / outA);
    img.data[i + 1] = Math.round((g * aa + img.data[i + 1] * da * inv) / outA);
    img.data[i + 2] = Math.round((b * aa + img.data[i + 2] * da * inv) / outA);
    img.data[i + 3] = Math.round(outA * 255);
  }
}

function fillRect(img: RGBAImage, r: Rect, color: [number, number, number], alpha = 255): void {
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) setPx(img, x, y, color[0], color[1], color[2], alpha);
  }
}

function fillCircle(img: RGBAImage, cx: number, cy: number, radius: number, color: [number, number, number], alpha = 255): void {
  const r2 = radius * radius;
  for (let y = Math.floor(cy - radius); y <= Math.ceil(cy + radius); y++) {
    for (let x = Math.floor(cx - radius); x <= Math.ceil(cx + radius); x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) setPx(img, x, y, color[0], color[1], color[2], alpha);
    }
  }
}

function drawLine(img: RGBAImage, x0: number, y0: number, x1: number, y1: number, color: [number, number, number], thick = 1, alpha = 255): void {
  // 粗线用多段 Bresenham + 半径膨胀。
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const x = Math.round(x0 + (x1 - x0) * t);
    const y = Math.round(y0 + (y1 - y0) * t);
    const rad = Math.floor(thick / 2);
    for (let oy = -rad; oy <= rad; oy++) {
      for (let ox = -rad; ox <= rad; ox++) {
        if (ox * ox + oy * oy <= rad * rad + 0.5) setPx(img, x + ox, y + oy, color[0], color[1], color[2], alpha);
      }
    }
  }
}

/**
 * 生成一张富特征确定性纹理：渐变底 + 随机色块/圆/线 + 规则标记十字 + 细颗粒噪声。
 * 两张裁片都从同一纹理按已知世界矩形裁剪，因此真值偏移处灰度差严格为 0。
 */
function makeFeatureTexture(w: number, h: number, seed: number): RGBAImage {
  const img = makeCanvasImage(w, h);
  const rnd = mulberry32(seed);

  // 底色：对角渐变（暖灰到青灰），保证大面积也有缓慢变化。
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (x / w) * 0.55 + (y / h) * 0.45;
      const r = Math.round(196 - 70 * t + 18 * Math.sin((x + y) / 90));
      const g = Math.round(188 - 40 * t + 14 * Math.cos(x / 130));
      const b = Math.round(170 + 30 * t + 10 * Math.sin(y / 70));
      const i = (y * w + x) * 4;
      img.data[i] = Math.max(0, Math.min(255, r));
      img.data[i + 1] = Math.max(0, Math.min(255, g));
      img.data[i + 2] = Math.max(0, Math.min(255, b));
      img.data[i + 3] = 255;
    }
  }

  const palette: [number, number, number][] = [
    [214, 69, 65], [240, 178, 60], [46, 134, 222], [38, 166, 154],
    [124, 77, 200], [233, 84, 140], [60, 64, 72], [245, 240, 230],
  ];

  // 随机实心矩形与圆（半透明叠加，制造丰富边缘）。
  for (let i = 0; i < 46; i++) {
    const color = palette[Math.floor(rnd() * palette.length)];
    if (rnd() < 0.5) {
      const rw = 24 + Math.floor(rnd() * 150);
      const rh = 18 + Math.floor(rnd() * 120);
      fillRect(img, { x: Math.floor(rnd() * (w - rw)), y: Math.floor(rnd() * (h - rh)), w: rw, h: rh }, color, 150 + Math.floor(rnd() * 105));
    } else {
      const rad = 8 + Math.floor(rnd() * 46);
      fillCircle(img, Math.floor(rnd() * w), Math.floor(rnd() * h), rad, color, 150 + Math.floor(rnd() * 105));
    }
  }

  // 随机折线（高对比线条，便于视觉检查接缝）。
  for (let i = 0; i < 26; i++) {
    const color = palette[Math.floor(rnd() * palette.length)];
    const x0 = Math.floor(rnd() * w);
    const y0 = Math.floor(rnd() * h);
    const x1 = Math.floor(rnd() * w);
    const y1 = Math.floor(rnd() * h);
    drawLine(img, x0, y0, x1, y1, color, 1 + Math.floor(rnd() * 3), 220);
  }

  // 规则标记十字网格（间距 64），每个十字带深色芯与浅色边，形成强相关峰。
  for (let cy = 32; cy < h; cy += 64) {
    for (let cx = 32; cx < w; cx += 64) {
      drawLine(img, cx - 9, cy, cx + 9, cy, [30, 30, 34], 5, 255);
      drawLine(img, cx, cy - 9, cx, cy + 9, [30, 30, 34], 5, 255);
      drawLine(img, cx - 7, cy, cx + 7, cy, [250, 250, 245], 2, 255);
      drawLine(img, cx, cy - 7, cx, cy + 7, [250, 250, 245], 2, 255);
      fillCircle(img, cx, cy, 2.2, [20, 20, 24], 255);
    }
  }

  // 确定性细颗粒噪声（±10），保证灰度唯一性格外高。
  for (let p = 0; p < w * h; p++) {
    const n = Math.round((rnd() - 0.5) * 20);
    const i = p * 4;
    img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + n));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + n));
  }
  return img;
}

/** 从大纹理按世界矩形裁剪出一张源图（逐像素拷贝，不做任何缩放）。 */
function cropTexture(tex: RGBAImage, r: Rect, name: string): GeneratedSource {
  const out = makeCanvasImage(r.w, r.h);
  for (let y = 0; y < r.h; y++) {
    const srcRow = (r.y + y) * tex.width + r.x;
    const dstRow = y * r.w;
    for (let x = 0; x < r.w; x++) {
      const si = (srcRow + x) * 4;
      const di = (dstRow + x) * 4;
      out.data[di] = tex.data[si];
      out.data[di + 1] = tex.data[si + 1];
      out.data[di + 2] = tex.data[si + 2];
      out.data[di + 3] = 255;
    }
  }
  return { name, image: out, gray: rgbaToGray(out) };
}

function solidImage(w: number, h: number, color: [number, number, number], name: string): GeneratedSource {
  const img = makeCanvasImage(w, h);
  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    img.data[i] = color[0];
    img.data[i + 1] = color[1];
    img.data[i + 2] = color[2];
    img.data[i + 3] = 255;
  }
  return { name, image: img, gray: rgbaToGray(img) };
}

const DEFAULT_CONFIG: SearchConfig = {
  dxMin: -80,
  dxMax: 80,
  dyMin: -80,
  dyMax: 80,
  minOverlap: 64,
};

let cache: Map<string, SamplePair> | null = null;

/** 生成全部内置样本对（确定性，可重复；刷新后身份指纹一致）。 */
export function getSamplePairs(): Map<string, SamplePair> {
  if (cache) return cache;
  cache = new Map();

  // 1) 主纹理对：A 460×320，B 380×280，已知平移 (+37,-23)（一正一负）。
  {
    const tex = makeFeatureTexture(900, 700, 20261204);
    const aRect: Rect = { x: 140, y: 110, w: 460, h: 320 };
    const dx = 37;
    const dy = -23;
    const bRect: Rect = { x: aRect.x + dx, y: aRect.y + dy, w: 380, h: 280 };
    const a = cropTexture(tex, aRect, '样本A_主纹理_460x320.png');
    const b = cropTexture(tex, bRect, '样本B_已知平移+37-23_380x280.png');
    cache.set('texture-main', {
      id: 'texture-main',
      name: '主纹理对（真值 +37, −23）',
      description: '代码生成富特征纹理的两张不同尺寸裁片，B 相对 A 的已知整数平移为 (+37,−23)，默认在每轴 −80..80 全范围搜索。',
      trueOffset: { dx, dy },
      config: { ...DEFAULT_CONFIG },
      a, b,
    });
  }

  // 2) 负位移对：A 420×300，B 360×240，真值 (−41,+29)。
  {
    const tex = makeFeatureTexture(860, 640, 77123);
    const aRect: Rect = { x: 120, y: 120, w: 420, h: 300 };
    const dx = -41;
    const dy = 29;
    const bRect: Rect = { x: aRect.x + dx, y: aRect.y + dy, w: 360, h: 240 };
    const a = cropTexture(tex, aRect, '样本A_负位移_420x300.png');
    const b = cropTexture(tex, bRect, '样本B_已知平移-41+29_360x240.png');
    cache.set('negative-shift', {
      id: 'negative-shift',
      name: '负位移对（真值 −41, +29）',
      description: '验证负 dx 与正 dy 方向；B 左上角落在 A 原点左下方，交叠区位于 A 的右下部分。',
      trueOffset: { dx, dy },
      config: { ...DEFAULT_CONFIG },
      a, b,
    });
  }

  // 3) 不同尺寸对：大 A 520×360，小 B 200×160 完全位于 A 内，真值 (+15,+12)。
  {
    const tex = makeFeatureTexture(900, 620, 998877);
    const aRect: Rect = { x: 100, y: 90, w: 520, h: 360 };
    const dx = 15;
    const dy = 12;
    const bRect: Rect = { x: aRect.x + dx, y: aRect.y + dy, w: 200, h: 160 };
    const a = cropTexture(tex, aRect, '样本A_大尺寸_520x360.png');
    const b = cropTexture(tex, bRect, '样本B_小裁片_200x160.png');
    cache.set('different-size', {
      id: 'different-size',
      name: '不同尺寸对（真值 +15, +12）',
      description: 'B 明显小于 A 且真值处完全落在 A 内部；验证尺寸不对称时的交叠计数与合成。',
      trueOffset: { dx, dy },
      config: { ...DEFAULT_CONFIG },
      a, b,
    });
  }

  // 4) 纯色多解对：两块同色纯灰，所有合格偏移 SSD 均为 0，按平局规则裁决到 (0,0)。
  {
    const a = solidImage(300, 240, [128, 128, 128], '样本A_纯灰300x240.png');
    const b = solidImage(220, 180, [128, 128, 128], '样本B_纯灰220x180.png');
    cache.set('solid-multi', {
      id: 'solid-multi',
      name: '纯色多解对（规则裁决 (0,0)）',
      description: '两图为同一纯灰色：任意足够重叠的偏移分数都为 0；严格按“重叠更大 → 曼哈顿距离更小 → dx/dy 升序”裁决，对称范围下最佳为 (0,0)。',
      trueOffset: { dx: 0, dy: 0 },
      config: { ...DEFAULT_CONFIG, minOverlap: 64 },
      a, b,
    });
  }

  return cache;
}

export function getSamplePair(id: string): SamplePair {
  const p = getSamplePairs().get(id);
  if (!p) throw new Error(`未知内置样本：${id}`);
  return p;
}
