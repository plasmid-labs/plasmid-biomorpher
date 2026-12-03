// Saved-snapshot shelf persistence and pack export ported from index.html (§12, L3532–L3607, L4153).
import type { StudioSettings } from '../io/stateSerializer';
import { SNAPSHOT_STORAGE_KEY, STUDIO_VERSION } from './studioState';

export const MAX_SHELF_SNAPSHOTS = 24;

export interface SavedSnapshot {
  id: string;
  name: string;
  savedAt: string;
  settings: StudioSettings;
}

export interface ShelfPack {
  app: 'BioMorph3D';
  version: string;
  snapshots: SavedSnapshot[];
}

export type ShelfStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readShelf(storage: ShelfStorage): SavedSnapshot[] {
  try {
    const parsed: unknown = JSON.parse(storage.getItem(SNAPSHOT_STORAGE_KEY) || '[]');
    return Array.isArray(parsed) ? (parsed as SavedSnapshot[]) : [];
  } catch {
    return [];
  }
}

export function writeShelf(storage: ShelfStorage, list: readonly SavedSnapshot[]): SavedSnapshot[] {
  const trimmed = list.slice(0, MAX_SHELF_SNAPSHOTS);
  storage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(trimmed));
  return trimmed;
}

export function buildShelfPack(list: readonly SavedSnapshot[]): string {
  const pack: ShelfPack = {
    app: 'BioMorph3D',
    version: STUDIO_VERSION,
    snapshots: [...list],
  };
  return JSON.stringify(pack, null, 2);
}
