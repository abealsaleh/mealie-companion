import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mockFetch, jsonResponse } from './fetch-mock.js';
import { AUTH_TOKEN } from '../fixtures/data.js';

let tryRefreshToken, accessToken;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  ({ accessToken } = await import('../../js/signals.js'));
  ({ tryRefreshToken } = await import('../../js/auth.js'));
  accessToken.value = 'old-token';
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('tryRefreshToken()', () => {
  it('refreshes with POST (regression: Mealie v3.25 removed GET /api/auth/refresh)', async () => {
    // Mealie >= v3.25 answers GET with 405
    mockFetch((url, opts) => opts?.method === 'POST'
      ? jsonResponse(AUTH_TOKEN)
      : jsonResponse({ detail: 'Method Not Allowed' }, 405));
    expect(await tryRefreshToken()).toBe(true);
    expect(accessToken.value).toBe(AUTH_TOKEN.access_token);
  });

  it('sends the current token', async () => {
    const fetchFn = mockFetch(() => jsonResponse(AUTH_TOKEN));
    await tryRefreshToken();
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe('Bearer old-token');
  });

  it('returns false when the server rejects the token', async () => {
    mockFetch(() => jsonResponse({ detail: 'Unauthorized' }, 401));
    expect(await tryRefreshToken()).toBe(false);
    expect(accessToken.value).toBe('old-token');
  });
});
