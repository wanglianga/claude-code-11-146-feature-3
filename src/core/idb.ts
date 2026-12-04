// 极小的 IndexedDB 封装：工程文档存 kv 仓库，原始/导出 PNG 二进制存 blobs 仓库。
// 纯浏览器模块（测试与核心算法不依赖它）。

const DB_NAME = 'integer-stitch-console';
const DB_VERSION = 1;
const KV_STORE = 'kv';
const BLOB_STORE = 'blobs';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
      if (!db.objectStoreNames.contains(BLOB_STORE)) db.createObjectStore(BLOB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const t = db.transaction(store, mode);
        const req = run(t.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return tx<T | undefined>(KV_STORE, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await tx(KV_STORE, 'readwrite', (s) => s.put(value, key));
}

export async function kvDelete(key: string): Promise<void> {
  await tx(KV_STORE, 'readwrite', (s) => s.delete(key));
}

export async function blobPut(key: string, blob: Blob): Promise<void> {
  await tx(BLOB_STORE, 'readwrite', (s) => s.put(blob, key));
}

export async function blobGet(key: string): Promise<Blob | undefined> {
  return tx<Blob | undefined>(BLOB_STORE, 'readonly', (s) => s.get(key) as IDBRequest<Blob | undefined>);
}

export const PROJECT_KEY = 'project:v1';
