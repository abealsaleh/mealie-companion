import { accessToken } from './signals.js';
import { partitionIngredientsForList, isBuyable, shoppingQty, mergeIntoItem } from './utils.js';

// Callbacks set by main.js to break circular deps
let _tryRefresh = null;
let _onUnauthorized = null;

export function setApiCallbacks({ tryRefresh, onUnauthorized }) {
  _tryRefresh = tryRefresh;
  _onUnauthorized = onUnauthorized;
}

export async function api(path, opts = {}) {
  const doFetch = () => fetch('/api' + path, {
    ...opts,
    headers: {
      'Authorization': 'Bearer ' + accessToken.value,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });

  const parseResponse = async (resp) => {
    if (!resp.ok) {
      const text = await resp.text();
      throw new Error(`API ${resp.status}: ${text}`);
    }
    const ct = resp.headers.get('content-type');
    return ct && ct.includes('application/json') ? resp.json() : resp.text();
  };

  let resp = await doFetch();
  if (resp.status === 401) {
    const refreshed = _tryRefresh ? await _tryRefresh() : false;
    if (refreshed) {
      resp = await doFetch();
      return parseResponse(resp);
    }
    _onUnauthorized?.();
    throw new Error('API 401: Unauthorized');
  }
  return parseResponse(resp);
}

export async function fetchListItems(listId) {
  const data = await api(`/households/shopping/lists/${listId}`);
  return data.listItems || [];
}

export async function searchAndSortFoods(query, limit = 8) {
  const data = await api(`/foods?search=${encodeURIComponent(query)}&perPage=25&page=1`);
  const foods = data.items || [];
  const q = query.toLowerCase();
  foods.sort((a, b) => {
    const aName = a.name.toLowerCase(), bName = b.name.toLowerCase();
    const aExact = aName === q, bExact = bName === q;
    if (aExact !== bExact) return aExact ? -1 : 1;
    const aPre = aName.startsWith(q), bPre = bName.startsWith(q);
    if (aPre !== bPre) return aPre ? -1 : 1;
    return aName.localeCompare(bName);
  });
  return foods.slice(0, limit);
}

function findExactByName(items, name) {
  const q = name.trim().toLowerCase();
  return items.find(i => i.name.trim().toLowerCase() === q) || null;
}

// perPage=-1: on SQLite, Mealie returns search hits unordered, so a capped page can miss the exact match
async function searchExact(resource, name) {
  const data = await api(`/${resource}?search=${encodeURIComponent(name)}&perPage=-1`);
  return findExactByName(data.items || [], name);
}

export function findRecipeByName(name) {
  return searchExact('recipes', name);
}

export async function findOrCreateFood(name, labelId = null) {
  try {
    const exact = await searchExact('foods', name);
    if (exact) return exact;
    const body = { name };
    if (labelId) body.labelId = labelId;
    return await api('/foods', { method: 'POST', body });
  } catch (e) {
    return null;
  }
}

function itemCreateBody(listId, ing) {
  const body = { shoppingListId: listId, checked: false };
  if (ing.foodId) body.foodId = ing.foodId;
  else body.note = ing.name;
  if (isBuyable(ing)) {
    body.quantity = shoppingQty(ing);
    body.unitId = ing.unitId;
  }
  if (ing.ingNote) body.note = ing.ingNote;
  return body;
}

// Sends bodies as one bulk request; returns how many items failed
async function sendBulk(path, method, bodies) {
  if (!bodies.length) return 0;
  try {
    await api(path, { method, body: bodies });
    return 0;
  } catch {
    return bodies.length;
  }
}

// Adds recipe ingredients to a list, merging with existingItems. Requests go out one at a time,
// with bulk endpoints: parallel writes exhaust Mealie's DB connection pool on SQLite (HTTP 500s).
// Returns the number of items that failed.
export async function addIngredientsToList(listId, items, existingItems) {
  const foodIds = {};
  const missing = [...new Set(items.filter(i => !i.foodId).map(i => i.name.toLowerCase()))];
  for (const name of missing) {
    const food = await findOrCreateFood(name);
    if (food?.id) foodIds[name] = food.id;
  }
  const resolved = items.map(ing => ({ ...ing, foodId: ing.foodId || foodIds[ing.name.toLowerCase()] || '' }));

  const { toCreate, toUpdate } = partitionIngredientsForList(resolved, existingItems);
  const createFailed = await sendBulk('/households/shopping/items/create-bulk', 'POST',
    toCreate.map(ing => itemCreateBody(listId, ing)));
  const updateFailed = await sendBulk('/households/shopping/items', 'PUT',
    toUpdate.map(({ ing, existing }) => mergeIntoItem(existing, shoppingQty(ing))));
  return createFailed + updateFailed;
}
