import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockFetch, jsonResponse, withFakeTimers, mockFetchConcurrency } from './fetch-mock.js';
import { MAX_CONCURRENT_WRITES, RETRY_DELAYS_MS } from '../../js/constants.js';
import { FOOD_SEARCH, SHOPPING_LIST_DETAIL, RECIPE_SEARCH, makeIng } from '../fixtures/data.js';

let api, searchAndSortFoods, findOrCreateFood, findRecipeByName, fetchListItems, addIngredientsToList, accessToken;

beforeEach(async () => {
  vi.resetModules();
  localStorage.setItem('mealie_access_token', 'test-token');
  const signalsModule = await import('../../js/signals.js');
  accessToken = signalsModule.accessToken;
  accessToken.value = 'test-token';
  const apiModule = await import('../../js/api.js');
  api = apiModule.api;
  searchAndSortFoods = apiModule.searchAndSortFoods;
  findOrCreateFood = apiModule.findOrCreateFood;
  findRecipeByName = apiModule.findRecipeByName;
  fetchListItems = apiModule.fetchListItems;
  addIngredientsToList = apiModule.addIngredientsToList;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('api()', () => {
  it('sends GET with auth header', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ ok: true }));
    await api('/test');
    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, opts] = fetchFn.mock.calls[0];
    expect(url).toBe('/api/test');
    expect(opts.headers.Authorization).toBe('Bearer test-token');
  });

  it('sends POST with JSON body', async () => {
    const fetchFn = mockFetch(() => jsonResponse({ id: 1 }));
    await api('/items', { method: 'POST', body: { name: 'test' } });
    const [, opts] = fetchFn.mock.calls[0];
    expect(opts.method).toBe('POST');
    expect(opts.body).toBe(JSON.stringify({ name: 'test' }));
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('throws on non-ok response', async () => {
    mockFetch(() => ({
      ok: false,
      status: 404,
      headers: { get: () => null },
      text: () => Promise.resolve('Not found'),
    }));
    await expect(api('/missing')).rejects.toThrow('API 404: Not found');
  });
});

describe('api() write queue', () => {
  const fire = (n, method) => Promise.allSettled([...Array(n)].map((_, i) => api(`/items/${i}`, { method })));

  it(`keeps at most ${MAX_CONCURRENT_WRITES} writes in flight (regression: QueuePool 500s)`, async () => {
    const { fn, stats } = mockFetchConcurrency(() => jsonResponse({}));
    const results = await fire(10, 'POST');
    expect(results.every(r => r.status === 'fulfilled')).toBe(true);
    expect(fn).toHaveBeenCalledTimes(10);
    expect(stats.maxInFlight).toBe(MAX_CONCURRENT_WRITES);
  });

  it('shares the cap across write methods', async () => {
    const { stats } = mockFetchConcurrency(() => jsonResponse({}));
    await Promise.all(['POST', 'PUT', 'PATCH', 'DELETE', 'put'].map(method => fire(2, method)));
    expect(stats.maxInFlight).toBe(MAX_CONCURRENT_WRITES);
  });

  it('does not queue reads', async () => {
    const { stats } = mockFetchConcurrency(() => jsonResponse({}));
    await fire(10, 'GET');
    expect(stats.maxInFlight).toBe(10);
  });

  it('frees slots when writes fail', async () => {
    mockFetchConcurrency(() => jsonResponse({ detail: 'bad' }, 400));
    const failed = await fire(MAX_CONCURRENT_WRITES + 2, 'POST');
    expect(failed.every(r => r.status === 'rejected')).toBe(true);
    mockFetchConcurrency(() => jsonResponse({ id: 1 }));
    await expect(api('/items', { method: 'POST' })).resolves.toEqual({ id: 1 });
  });
});

describe('api() retry', () => {
  // Responds with each status in turn; a null entry throws a network error
  function mockSequence(...statuses) {
    let i = 0;
    return mockFetch(() => {
      const status = statuses[Math.min(i++, statuses.length - 1)];
      if (status === null) throw new TypeError('Failed to fetch');
      return jsonResponse({ status }, status);
    });
  }

  it.each([500, 502, 503, 504])('retries a %i and returns the later success', async (status) => {
    const fetchFn = mockSequence(status, 201);
    await expect(withFakeTimers(() => api('/items', { method: 'POST' }))).resolves.toEqual({ status: 201 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('retries network errors', async () => {
    const fetchFn = mockSequence(null, null, 200);
    await expect(withFakeTimers(() => api('/foods'))).resolves.toEqual({ status: 200 });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('does not retry 4xx', async () => {
    const fetchFn = mockSequence(400, 200);
    await expect(withFakeTimers(() => api('/foods', { method: 'POST' }))).rejects.toThrow('API 400');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it(`gives up after ${RETRY_DELAYS_MS.length} retries`, async () => {
    const fetchFn = mockSequence(500);
    await expect(withFakeTimers(() => api('/items', { method: 'POST' }))).rejects.toThrow('API 500');
    expect(fetchFn).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
  });

  it('rethrows the network error after the last retry', async () => {
    mockSequence(null);
    await expect(withFakeTimers(() => api('/foods'))).rejects.toThrow('Failed to fetch');
  });

  it('backs off before retrying', async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = mockSequence(500, 200);
      const result = api('/foods');
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] * 0.7);
      expect(fetchFn).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] * 0.6);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      await expect(result).resolves.toEqual({ status: 200 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the write slot during backoff', async () => {
    vi.useFakeTimers();
    try {
      let failFirst = true;
      const fetchFn = mockFetch((url) => {
        if (url.endsWith('/flaky') && failFirst) { failFirst = false; return jsonResponse({}, 500); }
        return jsonResponse({});
      });
      const flaky = api('/flaky', { method: 'POST' });
      await vi.advanceTimersByTimeAsync(0);
      // While /flaky waits out its backoff, a full set of other writes can still run
      const others = [...Array(MAX_CONCURRENT_WRITES)].map((_, i) => api(`/w${i}`, { method: 'POST' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchFn).toHaveBeenCalledTimes(1 + MAX_CONCURRENT_WRITES);
      await vi.runAllTimersAsync();
      await Promise.all([flaky, ...others]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('searchAndSortFoods()', () => {
  it('sorts exact -> prefix -> rest', async () => {
    mockFetch(() => jsonResponse(FOOD_SEARCH));
    const results = await searchAndSortFoods('tomato');
    expect(results[0].name).toBe('Tomato');
    expect(results[1].name).toBe('Tomato Paste');
    expect(results[2].name).toBe('Cherry Tomato');
    expect(results[3].name).toBe('Sun-dried Tomato');
  });

  it('respects limit', async () => {
    mockFetch(() => jsonResponse(FOOD_SEARCH));
    const results = await searchAndSortFoods('tomato', 2);
    expect(results).toHaveLength(2);
  });

  it('handles empty results', async () => {
    mockFetch(() => jsonResponse({ items: [] }));
    const results = await searchAndSortFoods('xyz');
    expect(results).toEqual([]);
  });
});

describe('findRecipeByName()', () => {
  it('returns exact match', async () => {
    mockFetch(() => jsonResponse(RECIPE_SEARCH));
    const result = await findRecipeByName('Grilled Chicken');
    expect(result.slug).toBe('grilled-chicken');
  });

  it('matches case-insensitively and ignores surrounding whitespace', async () => {
    mockFetch(() => jsonResponse(RECIPE_SEARCH));
    const result = await findRecipeByName('  grilled CHICKEN ');
    expect(result.slug).toBe('grilled-chicken');
  });

  it('does not match on prefix only', async () => {
    mockFetch(() => jsonResponse(RECIPE_SEARCH));
    expect(await findRecipeByName('Chicken')).toBeNull();
  });

  it('returns null when search is empty', async () => {
    mockFetch(() => jsonResponse({ items: [] }));
    expect(await findRecipeByName('Tacos')).toBeNull();
  });
});

describe('findOrCreateFood()', () => {
  it('returns exact match when found', async () => {
    mockFetch(() => jsonResponse(FOOD_SEARCH));
    const result = await findOrCreateFood('Tomato');
    expect(result.id).toBe('food-10');
    expect(result.name).toBe('Tomato');
  });

  it('creates food when no exact match', async () => {
    let callCount = 0;
    mockFetch((url, opts) => {
      callCount++;
      if (callCount === 1) return jsonResponse({ items: [] });
      return jsonResponse({ id: 'food-new', name: 'Kale' });
    });
    const result = await findOrCreateFood('Kale');
    expect(result.name).toBe('Kale');
  });

  it('passes labelId when creating', async () => {
    const fetchFn = mockFetch((url, opts) => {
      if (!opts?.method) return jsonResponse({ items: [] });
      return jsonResponse({ id: 'food-new', name: 'Kale', labelId: 'label-1' });
    });
    await findOrCreateFood('Kale', 'label-1');
    const postCall = fetchFn.mock.calls.find(([, o]) => o?.method === 'POST');
    expect(JSON.parse(postCall[1].body)).toEqual({ name: 'Kale', labelId: 'label-1' });
  });

  it('finds an exact match beyond the first page of search hits (regression: duplicate "Fruit" create)', async () => {
    // Mealie on SQLite returns search hits unordered; the exact match can sit past a capped page
    const hits = [...Array(22)].map((_, i) => ({ id: `food-x${i}`, name: `Fruit thing ${i}` }));
    hits.push({ id: 'food-fruit', name: 'Fruit' });
    const fetchFn = mockFetch((url, opts) => {
      if (opts?.method === 'POST') return jsonResponse({ detail: 'duplicate' }, 400);
      const perPage = Number(new URL(url, 'http://x').searchParams.get('perPage'));
      return jsonResponse({ items: perPage > 0 ? hits.slice(0, perPage) : hits });
    });
    const result = await findOrCreateFood('Fruit');
    expect(result?.id).toBe('food-fruit');
    expect(fetchFn.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
  });

  it('returns null on error', async () => {
    mockFetch(() => { throw new Error('network fail'); });
    const result = await withFakeTimers(() => findOrCreateFood('anything'));
    expect(result).toBeNull();
  });
});

describe('fetchListItems()', () => {
  it('returns the list items for the given list', async () => {
    const fetchFn = mockFetch(() => jsonResponse(SHOPPING_LIST_DETAIL));
    const items = await fetchListItems('list-1');
    expect(fetchFn.mock.calls[0][0]).toContain('/households/shopping/lists/list-1');
    expect(items).toEqual(SHOPPING_LIST_DETAIL.listItems);
  });

  it('returns an empty array when the list has no items field', async () => {
    mockFetch(() => jsonResponse({ id: 'list-2' }));
    expect(await fetchListItems('list-2')).toEqual([]);
  });
});

describe('addIngredientsToList()', () => {
  const existing = SHOPPING_LIST_DETAIL.listItems; // item-1 is food-1 (Chicken Breast)
  const items = [
    makeIng({ foodId: 'food-1', name: 'Chicken Breast' }),
    makeIng({ name: 'Kale' }),
    makeIng({ name: 'kale' }),
    makeIng({ name: 'Saffron' }),
  ];

  // Mock Mealie: food search finds nothing, food POST creates, item writes succeed unless failPaths match
  function mockMealie({ failPaths = [] } = {}) {
    const { fn: fetchFn, stats } = mockFetchConcurrency((url, opts) => {
      const path = url.split('?')[0];
      if (failPaths.some(p => path.endsWith(p) && opts?.method)) return jsonResponse({ detail: 'QueuePool' }, 500);
      if (path.endsWith('/foods') && opts?.method === 'POST') {
        const { name } = JSON.parse(opts.body);
        return jsonResponse({ id: `food-${name}`, name });
      }
      if (path.endsWith('/foods')) return jsonResponse({ items: [] });
      return jsonResponse({});
    });
    const calls = (method, suffix) => fetchFn.mock.calls
      .filter(([u, o]) => o?.method === method && u.split('?')[0].endsWith(suffix));
    return { stats, calls };
  }

  it('never has more than one request in flight (regression: QueuePool 500s)', async () => {
    const { stats } = mockMealie();
    await addIngredientsToList('list-1', items, existing);
    expect(stats.maxInFlight).toBe(1);
  });

  it('creates new items in one bulk request and updates matches in another', async () => {
    const { calls } = mockMealie();
    await addIngredientsToList('list-1', items, existing);

    const creates = calls('POST', '/households/shopping/items/create-bulk');
    expect(creates).toHaveLength(1);
    const created = JSON.parse(creates[0][1].body);
    expect(created.map(b => b.foodId)).toEqual(['food-kale', 'food-kale', 'food-saffron']);
    expect(created.every(b => b.shoppingListId === 'list-1' && b.checked === false)).toBe(true);

    const updates = calls('PUT', '/households/shopping/items');
    expect(updates).toHaveLength(1);
    expect(JSON.parse(updates[0][1].body).map(b => b.id)).toEqual(['item-1']);
  });

  it('sends a unitless count as the quantity, without a unit (regression: 2 apples added as 1)', async () => {
    const { calls } = mockMealie();
    await addIngredientsToList('list-1', [makeIng({ foodId: 'food-apple', name: 'Apple', qty: 2 })], existing);
    const [body] = JSON.parse(calls('POST', '/households/shopping/items/create-bulk')[0][1].body);
    expect(body.quantity).toBe(2);
    expect(body).not.toHaveProperty('unitId');
  });

  it('looks up each missing food name once, case-insensitively', async () => {
    const { calls } = mockMealie();
    await addIngredientsToList('list-1', items, existing);
    expect(calls('POST', '/foods').map(([, o]) => JSON.parse(o.body).name)).toEqual(['kale', 'saffron']);
  });

  it('skips requests with nothing to send', async () => {
    const { calls } = mockMealie();
    await addIngredientsToList('list-1', [items[0]], existing);
    expect(calls('POST', '/households/shopping/items/create-bulk')).toHaveLength(0);
    expect(calls('PUT', '/households/shopping/items')).toHaveLength(1);
  });

  it('counts every item in a failed bulk request as failed', async () => {
    mockMealie({ failPaths: ['/create-bulk'] });
    expect(await withFakeTimers(() => addIngredientsToList('list-1', items, existing))).toBe(3);
  });
});
