import type {
  AdoptedPosition,
  ExportRecord,
  PreviewMode,
  SearchConfig,
  SearchRun,
  SourceMeta,
  VersionVector,
} from '../core/types';

/** 落入 IndexedDB 的工程文档（图像像素本身不存这里：导入 PNG 存 blobs，样本可确定性再生）。 */
export interface PersistedProject {
  schema: 1;
  sources: { A: SourceMeta | null; B: SourceMeta | null };
  config: SearchConfig;
  draft: { dx: number; dy: number };
  selected: { dx: number; dy: number } | null;
  adopted: AdoptedPosition | null;
  fullRun: SearchRun | null;
  narrowRun: SearchRun | null;
  exports: ExportRecord[];
  versions: VersionVector;
  previewMode: PreviewMode;
  savedAt: number;
}

export type SearchMode = 'pipeline' | 'direct' | 'fft' | 'narrow';

export interface SearchUiState {
  active: boolean;
  mode: SearchMode | null;
  phase: string;
  done: number;
  total: number;
  message: string;
  agreement: { fft: { dx: number; dy: number }; narrow: { dx: number; dy: number }; agree: boolean } | null;
}

export interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
}

export type SaveState = { status: 'idle' | 'saving' | 'saved' | 'error'; at?: number };
