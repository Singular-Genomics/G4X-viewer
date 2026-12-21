import { describe, expect, it, vi } from 'vitest';
import { LRUCacheStore } from './LRUCacheStore';

describe('local Zarr reads', () => {
  it('keeps recently revisited tiles when panning beyond the cache capacity', async () => {
    const get = vi.fn(async (key: string) => new TextEncoder().encode(key));
    const store = new LRUCacheStore({ get }, 2);
    for (const key of ['a', 'b', 'a', 'c', 'a', 'b']) {
      expect(new TextDecoder().decode(await store.get(key))).toBe(key);
    }
    expect(get.mock.calls.flat()).toEqual(['a', 'b', 'c', 'b']);
  });

  it('caches missing metadata but retries a failed disk read', async () => {
    const get = vi.fn().mockRejectedValueOnce(new Error('Read failed')).mockResolvedValue(undefined);
    const store = new LRUCacheStore({ get });
    await expect(store.get('/.zattrs')).rejects.toThrow('Read failed');
    expect(await store.get('/.zattrs')).toBeUndefined();
    expect(await store.get('/.zattrs')).toBeUndefined();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
