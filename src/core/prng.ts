// 确定性伪随机数（mulberry32），保证代码生成纹理可复现、刷新后身份一致。
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 同步 FNV-1a 32 位哈希，用于快速生成短 id / 校验辅助。 */
export function fnv1aHex(data: ArrayLike<number> | Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data[i] & 0xff;
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function uid(prefix = 'id'): string {
  const g = globalThis.crypto;
  if (g && typeof g.randomUUID === 'function') {
    return `${prefix}_${g.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `${prefix}_${Date.now().toString(16)}${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
}
