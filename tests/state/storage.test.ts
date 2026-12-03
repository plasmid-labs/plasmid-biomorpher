import { describe, expect, it } from 'vitest';
import { captureSettings } from '../../src/io/stateSerializer';
import { SNAPSHOT_STORAGE_KEY, STUDIO_VERSION, createDefaultState } from '../../src/state/studioState';
import {
  MAX_SHELF_SNAPSHOTS,
  buildShelfPack,
  readShelf,
  writeShelf,
  type SavedSnapshot,
  type ShelfStorage,
} from '../../src/state/storage';

function createMemoryStorage(initial: Record<string, string> = {}): ShelfStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      data.set(key, value);
    },
  };
}

function makeSnapshot(index: number): SavedSnapshot {
  const state = createDefaultState();
  state.anatomy.age = 20 + index;
  return {
    id: `snap-${index}`,
    name: `Profile ${index}`,
    savedAt: '2026-12-03T00:00:00.000Z',
    settings: captureSettings(state, { theta: 0, phi: 1.5, radius: 3.6, target: [0, 0, 0] }),
  };
}

describe('shelf storage', () => {
  it('returns empty array when storage is empty, corrupt, or non-array', () => {
    expect(readShelf(createMemoryStorage())).toEqual([]);
    expect(readShelf(createMemoryStorage({ [SNAPSHOT_STORAGE_KEY]: '{not-json' }))).toEqual([]);
    expect(readShelf(createMemoryStorage({ [SNAPSHOT_STORAGE_KEY]: '{"a":1}' }))).toEqual([]);
    expect(
      readShelf({
        getItem() {
          throw new Error('blocked');
        },
        setItem() {},
      }),
    ).toEqual([]);
  });

  it('writes and reads snapshots under SNAPSHOT_STORAGE_KEY capped at 24', () => {
    const storage = createMemoryStorage();
    const list = Array.from({ length: 30 }, (_, idx) => makeSnapshot(idx));

    const written = writeShelf(storage, list);
    expect(written).toHaveLength(MAX_SHELF_SNAPSHOTS);
    expect(written[0]?.id).toBe('snap-0');
    expect(written[23]?.id).toBe('snap-23');

    const raw = storage.data.get(SNAPSHOT_STORAGE_KEY);
    expect(raw).toBeDefined();
    const readBack = readShelf(storage);
    expect(readBack).toEqual(written);
  });

  it('builds settings pack JSON matching v3.7 format', () => {
    const snaps = [makeSnapshot(1), makeSnapshot(2)];
    const packText = buildShelfPack(snaps);
    expect(packText).toBe(
      JSON.stringify(
        {
          app: 'BioMorph3D',
          version: STUDIO_VERSION,
          snapshots: snaps,
        },
        null,
        2,
      ),
    );
  });
});
