export const PLAN_DAYS = 8;
export const MEAL_ORDER = ['breakfast', 'lunch', 'dinner', 'side', 'snack', 'dessert', 'drink'];
export const MEAL_ICONS = {
  breakfast: 'sunrise', lunch: 'sun', dinner: 'moon', side: 'salad',
  snack: 'cookie', dessert: 'cake-slice', drink: 'cup-soda',
};
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const SHOPPING_UNITS = new Set(['can', 'jar', 'bunch', 'head', 'pack', 'clove', 'sprig', 'bag']);
export const SK = {
  TOKEN: 'mealie_access_token',
  ACTIVE_LIST: 'mealie_active_list',
  ACTIVE_TAB: 'mealie_active_tab',
  REMEMBER: 'mealie_remember',
  CACHE_LISTS: 'mealie_cache_lists',
  CACHE_LIST_ITEMS: 'mealie_cache_list_items',
  CACHE_LABELS: 'mealie_cache_labels',
  CACHE_UNITS: 'mealie_cache_units',
  CACHE_MEAL_PLAN: 'mealie_cache_meal_plan',
};

// Mealie's DB pool is 15 connections shared by every client (this app, Mealie's UI, the MagicMirror),
// and one write can hold 2-3 of them. Exhausting it freezes Mealie and fails requests with 500s.
export const MAX_CONCURRENT_WRITES = 3;
export const RETRY_STATUSES = new Set([500, 502, 503, 504]);
export const RETRY_DELAYS_MS = [1000, 2000, 4000];
