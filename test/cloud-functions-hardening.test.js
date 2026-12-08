import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { ErrorTracker } from '../public/js/error-tracker.js';

const require = createRequire(import.meta.url);
const fn = require('../functions/index.js');
const { handleParseIntent, handleLogErrors, rateBuckets } = fn._internal;

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    end() {
      return this;
    },
  };
}

describe('Cloud Function & ErrorTracker Hardening', () => {
  beforeEach(() => {
    rateBuckets.clear();
    delete process.env.ENABLE_CLOUD_LLM;
    delete process.env.FUNCTIONS_EMULATOR;
    delete process.env.MOCK_LLM;
  });

  it('blocks Cloud LLM when ENABLE_CLOUD_LLM is disabled and enforces auth + rate limits when enabled', async () => {
    let providerCalls = 0;
    const deps = {
      verifyToken: async (req) => (req.headers.authorization === 'Bearer valid-token' ? { uid: 'uid-1' } : null),
      getLLMClient: () => ({
        provider: 'openai',
        model: 'gpt-4o-mini',
        client: {
          chat: {
            completions: {
              create: async () => {
                providerCalls += 1;
                return { choices: [{ message: { content: JSON.stringify({ action: 'add', items: [{ item: 'milk', quantity: 1, unit: null }], searchFilters: null }) } }] };
              },
            },
          },
        },
      }),
    };

    // 1. Disabled by default -> 503, zero provider calls
    const resDisabled = createMockRes();
    await handleParseIntent(
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: { text: 'add milk' }, ip: '1.2.3.4' },
      resDisabled,
      deps
    );
    assert.equal(resDisabled.statusCode, 503);
    assert.equal(resDisabled.body.error, 'CLOUD_LLM_DISABLED');
    assert.equal(providerCalls, 0);

    // 2. Enabled -> rejects non-JSON (415) and missing bearer token (401)
    process.env.ENABLE_CLOUD_LLM = 'true';
    const resCt = createMockRes();
    await handleParseIntent(
      { method: 'POST', headers: { 'content-type': 'text/plain' }, body: { text: 'add milk' }, ip: '1.2.3.4' },
      resCt,
      deps
    );
    assert.equal(resCt.statusCode, 415);

    const resUnauth = createMockRes();
    await handleParseIntent(
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: { text: 'add milk' }, ip: '1.2.3.4' },
      resUnauth,
      deps
    );
    assert.equal(resUnauth.statusCode, 401);

    // 3. Valid token succeeds up to per-caller quota (10/min), then returns 429
    for (let i = 0; i < 10; i += 1) {
      const okRes = createMockRes();
      await handleParseIntent(
        { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer valid-token' }, body: { text: 'add milk' }, ip: '1.2.3.4' },
        okRes,
        deps
      );
      assert.equal(okRes.statusCode, 200);
    }
    const limitedRes = createMockRes();
    await handleParseIntent(
      { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer valid-token' }, body: { text: 'add milk' }, ip: '1.2.3.4' },
      limitedRes,
      deps
    );
    assert.equal(limitedRes.statusCode, 429);
    assert.equal(providerCalls, 10);
  });

  it('sanitizes, redacts, and rate-limits logErrors payloads', async () => {
    const logged = [];
    const deps = { log: (entry) => logged.push(entry) };

    const resOversize = createMockRes();
    await handleLogErrors(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { errors: [{ message: 'x'.repeat(35000) }] },
        ip: '5.6.7.8',
      },
      resOversize,
      deps
    );
    assert.equal(resOversize.statusCode, 413);

    const resValid = createMockRes();
    await handleLogErrors(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: {
          sessionId: 'bad session id with spaces!!',
          userId: 'user_123',
          errors: [{ message: 'Failed\n\rBearer secretToken12345 ?token=abc123 AIzaSyFakeKey1234567890', name: 'TypeError' }],
        },
        ip: '5.6.7.8',
      },
      resValid,
      deps
    );
    assert.equal(resValid.statusCode, 204);
    assert.equal(logged[0].sessionId, null);
    assert.equal(logged[0].userId, 'user_123');
    assert.match(logged[0].errors[0].message, /Bearer \[REDACTED\]/);
    assert.match(logged[0].errors[0].message, /\[REDACTED_KEY\]/);
    assert.ok(!logged[0].errors[0].message.includes('secretToken12345'));
  });

  it('preserves ErrorTracker queue when sendBeacon returns false and strips URL query strings', async () => {
    const store = new Map();
    global.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    global.window = {
      location: { origin: 'https://example.test', pathname: '/app', href: 'https://example.test/app?token=secret' },
      innerWidth: 1280,
      innerHeight: 720,
      addEventListener: () => {},
    };
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'node-test',
        sendBeacon: () => false,
      },
    });

    try {
      const tracker = new ErrorTracker({ autoInit: false });
      tracker.captureException(new Error('Boom'));
      assert.equal(tracker.queue.length, 1);
      assert.equal(tracker.queue[0].context.url, 'https://example.test/app');

      await tracker.flush(true);
      assert.equal(tracker.queue.length, 1, 'queue must not be cleared when sendBeacon returns false');
    } finally {
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
      else delete globalThis.navigator;
    }
  });
});
