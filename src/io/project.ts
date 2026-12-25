import type { MaterialSettings } from '../core/materials';
import type { ModelData } from '../core/Model';
import type { GeoReferenceData } from '../geo/GeoReference';
import type { SheetData, sheetFromLegacyUnderlay } from '../view/SheetManager';
import type { AxisOrder } from '../view/PointCloudManager';
import type { RenderSettings } from '../view/Presentation';
import type { SceneData } from '../view/Scenes';

export const PROJECT_EXT = '.3dcad';

/** プロジェクトファイル（.3dcad、旧 .3dcad.json）の中身 */
export interface ProjectFile {
  app: '3DCAD';
  version: 1;
  savedAt: string;
  model: ModelData;
  geo: GeoReferenceData;
  /** 図面シート（平面図・立面図・断面図） */
  sheets?: SheetData[];
  /** 旧形式の下図（読み込み時に図面シートへ変換） */
  underlays?: Parameters<typeof sheetFromLegacyUnderlay>[0][];
  /** 点群はサイズが大きいので参照情報のみ保存（開くときに再読み込み） */
  pointClouds: { name: string; georeferenced: boolean; axisOrder: AxisOrder; count: number }[];
  camera?: { position: number[]; target: number[] };
  /** 保存した視点（プレゼン用） */
  scenes?: SceneData[];
  /** プレゼン表示の設定 */
  render?: Partial<RenderSettings>;
  /** 材料の色の変更・自分で作った材料 */
  materials?: MaterialSettings;
  /** プロジェクト名（自動保存から戻すとき用） */
  name?: string;
}

export function parseProject(text: string): ProjectFile {
  const data = JSON.parse(text) as ProjectFile;
  if (data.app !== '3DCAD' || !data.model) throw new Error('3DCAD のプロジェクトファイルではありません');
  return data;
}

// ---------------------------------------------------------------------------
// ブラウザ内の自動保存（IndexedDB）
// ---------------------------------------------------------------------------

const DB_NAME = '3dcad';
const STORE = 'autosave';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAutosave(p: ProjectFile): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(p, 'current');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function loadAutosave(): Promise<ProjectFile | null> {
  try {
    const db = await openDb();
    const res = await new Promise<ProjectFile | null>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get('current');
      req.onsuccess = () => resolve((req.result as ProjectFile) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return res;
  } catch {
    return null;
  }
}

export async function clearAutosave(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete('current');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
    db.close();
  } catch {
    /* 無視 */
  }
}

/** プロジェクトファイルの中身を読む。gzip で縮めた .3dcad もそのまま開ける */
export async function readProjectText(file: Blob): Promise<string> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (head[0] !== 0x1f || head[1] !== 0x8b) return file.text();
  return new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}
