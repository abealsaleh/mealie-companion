import { vi } from 'vitest';

export function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => h.toLowerCase() === 'content-type' ? 'application/json' : null },
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
  };
}

export function mockFetch(handler) {
  const fn = vi.fn(async (url, opts) => handler(url, opts));
  globalThis.fetch = fn;
  return fn;
}

// Runs fn under fake timers so api() retry backoff elapses instantly
export async function withFakeTimers(fn) {
  vi.useFakeTimers();
  try {
    const result = fn();
    result.catch(() => {});
    await vi.runAllTimersAsync();
    return await result;
  } finally {
    vi.useRealTimers();
  }
}

// Mock fetch that holds each response `delayMs` and tracks the most requests in flight at once
export function mockFetchConcurrency(handler, delayMs = 5) {
  const stats = { inFlight: 0, maxInFlight: 0 };
  const fn = mockFetch(async (url, opts) => {
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    await new Promise(r => setTimeout(r, delayMs));
    stats.inFlight--;
    return handler(url, opts);
  });
  return { fn, stats };
}
