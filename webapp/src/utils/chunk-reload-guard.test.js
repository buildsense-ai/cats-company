import { describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  attemptChunkReload,
  readChunkReloadAt,
  shouldReloadForChunkError,
} from './chunk-reload-guard';

function memoryStore(initial) {
  const values = new Map(initial ? [[...Object.entries(initial)[0]]] : []);
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, value),
    values,
  };
}

describe('chunk reload guard', () => {
  it('allows the first recovery reload', () => {
    expect(shouldReloadForChunkError({ now: 1_000, lastReloadAt: 0 })).toBe(true);
  });

  it('blocks a second reload inside the cooldown and allows it afterwards', () => {
    expect(shouldReloadForChunkError({ now: 1_000 + 1, lastReloadAt: 1_000 })).toBe(false);
    expect(shouldReloadForChunkError({
      now: 1_000 + CHUNK_RELOAD_COOLDOWN_MS,
      lastReloadAt: 1_000,
    })).toBe(true);
  });

  it('records the attempt before reloading so a broken chunk cannot loop', () => {
    const store = memoryStore();
    const reload = vi.fn();
    expect(attemptChunkReload({ store, now: 5_000, reload })).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(readChunkReloadAt(store)).toBe(5_000);
    expect(attemptChunkReload({ store, now: 5_100, reload })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not start an unbounded reload loop when storage is unavailable', () => {
    const store = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    const reload = vi.fn();
    expect(attemptChunkReload({ store, now: 7_000, reload })).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
