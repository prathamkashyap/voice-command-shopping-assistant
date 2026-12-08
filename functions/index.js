const { onRequest } = require('firebase-functions/v2/https');
const { logger } = require('firebase-functions/v2');
const { OpenAI } = require('openai');
const { Anthropic } = require('@anthropic-ai/sdk');

const MAX_PARSE_TEXT_LENGTH = 500;
const MAX_ERROR_BATCH_SIZE = 20;
const MAX_ERROR_BODY_BYTES = 32768;
const RATE_WINDOW_MS = 60_000;
const MAX_LLM_PER_CALLER_PER_MIN = 10;
const MAX_LLM_PER_IP_PER_MIN = 20;
const MAX_ERRORS_PER_IP_PER_MIN = 20;
const PROVIDER_TIMEOUT_MS = 8000;

const rateBuckets = new Map();

function checkRateLimit(key, limit, windowMs = RATE_WINDOW_MS, now = Date.now()) {
  const cutoff = now - windowMs;
  const timestamps = (rateBuckets.get(key) || []).filter((ts) => ts > cutoff);
  if (timestamps.length >= limit) {
    rateBuckets.set(key, timestamps);
    return false;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  return true;
}

function getClientIp(req) {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim().slice(0, 64);
  }
  const fwd = req.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function isJsonRequest(req) {
  if (typeof req.is === 'function') {
    return Boolean(req.is('application/json'));
  }
  const ct = String(req.headers?.['content-type'] || '').toLowerCase();
  return ct.includes('application/json');
}

function sanitizeControlChars(value, maxLen = 500) {
  return String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function redactSensitiveText(value, maxLen = 500) {
  const clean = sanitizeControlChars(value, maxLen);
  return clean
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]')
    .replace(/([?&](?:token|key|apiKey|auth|code|secret)=)[^&\s]+/gi, '$1[REDACTED]')
    .slice(0, maxLen);
}

async function verifyFirebaseBearerToken(req) {
  const authHeader = String(req.headers?.authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const admin = require('firebase-admin/app');
  const { getAuth } = require('firebase-admin/auth');
  if (admin.getApps().length === 0) {
    admin.initializeApp();
  }
  return getAuth().verifyIdToken(token);
}

const SYSTEM_PROMPT = `You are a shopping assistant command parser. Parse the user's natural language command into a structured intent.

Supported actions:
- "add": Add item(s) to shopping list
- "remove": Remove item(s) from shopping list
- "modify": Change quantity/unit of existing item(s)
- "search": Search product catalog with filters
- "multi": Multiple different actions in one command (e.g., "add milk and remove bread")

For each item, extract:
- item: the product name (string)
- quantity: number (default 1 if not specified)
- unit: unit of measure if specified (bottle, pack, kg, etc.)

For search, also extract filters:
- query: what to search for
- maxPrice: maximum price (number)
- brand: brand name
- isOrganic: boolean
- category: product category

Return ONLY valid JSON matching this schema:
{
  "action": "add|remove|modify|search|multi",
  "items": [
    { "item": "string", "quantity": number|null, "unit": "string|null" }
  ],
  "operations": [
    { "action": "add|remove|modify", "item": "string", "quantity": number|null, "unit": "string|null" }
  ],
  "searchFilters": {
    "query": "string",
    "maxPrice": number|null,
    "brand": "string|null",
    "isOrganic": boolean,
    "category": "string|null"
  }
}

For action "multi", include "operations" with the correct action for each item, and keep "items" as the flattened item list.`;

function getLLMClient() {
  const provider = process.env.LLM_PROVIDER || 'openai';
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  const apiKey = process.env.LLM_API_KEY;

  if (!apiKey) {
    throw new Error('LLM_API_KEY not configured');
  }

  if (provider === 'anthropic') {
    return {
      provider: 'anthropic',
      model,
      client: new Anthropic({ apiKey })
    };
  }

  return {
    provider: 'openai',
    model,
    client: new OpenAI({ apiKey })
  };
}

function validateIntentSchema(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid intent payload');
  }
  if (!parsed.action || !['add', 'remove', 'modify', 'search', 'multi'].includes(parsed.action)) {
    throw new Error('Invalid or missing action');
  }

  if (parsed.action === 'search') {
    if (!parsed.searchFilters || typeof parsed.searchFilters.query !== 'string') {
      throw new Error('Search requires searchFilters.query');
    }
    return;
  }

  const hasItems = Array.isArray(parsed.items) && parsed.items.length > 0;
  const hasOperations = Array.isArray(parsed.operations) && parsed.operations.length > 0;

  if (parsed.action === 'multi') {
    if (!hasItems && !hasOperations) {
      throw new Error('Multi requires items or operations');
    }
  } else if (!hasItems) {
    throw new Error('Non-search actions require at least one item');
  }

  const validateItemShape = (item, label) => {
    if (!item.item || typeof item.item !== 'string') {
      throw new Error(`Each ${label} must have a string item name`);
    }
    if (item.quantity !== null && item.quantity !== undefined && (!Number.isFinite(item.quantity) || item.quantity <= 0)) {
      throw new Error(`${label} quantity must be a positive finite number or null`);
    }
    if (item.unit !== null && item.unit !== undefined && typeof item.unit !== 'string') {
      throw new Error(`${label} unit must be a string or null`);
    }
  };

  if (hasItems) {
    for (const item of parsed.items) {
      validateItemShape(item, 'item');
    }
  }

  if (hasOperations) {
    for (const operation of parsed.operations) {
      if (!operation.action || !['add', 'remove', 'modify'].includes(operation.action)) {
        throw new Error('Each operation must have action add, remove, or modify');
      }
      validateItemShape(operation, 'operation');
    }
  }
}

async function callOpenAI(client, model, prompt, signal) {
  const completion = await client.chat.completions.create(
    {
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt }
      ],
      response_format: { type: 'json_object' },
      temperature: 0,
      max_tokens: 300
    },
    { signal }
  );
  return completion.choices[0].message.content;
}

async function callAnthropic(client, model, prompt, signal) {
  const response = await client.messages.create(
    {
      model,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 300,
      temperature: 0
    },
    { signal }
  );
  const textBlock = response.content.find(b => b.type === 'text');
  return textBlock ? textBlock.text : '';
}

async function handleParseIntent(req, res, deps = {}) {
  const requestId = crypto.randomUUID();
  const startTime = Date.now();

  if (req.method !== 'POST') {
    logger.warn({ requestId, event: 'parse_intent_error', error: 'METHOD_NOT_ALLOWED' });
    return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use POST' });
  }

  if (!isJsonRequest(req)) {
    return res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' });
  }

  const { text, locale } = req.body ?? {};
  const mockMode = process.env.FUNCTIONS_EMULATOR === 'true' || process.env.MOCK_LLM === 'true';
  const cloudLlmEnabled = process.env.ENABLE_CLOUD_LLM === 'true';

  if (typeof text !== 'string' || !text.trim() || text.trim().length > MAX_PARSE_TEXT_LENGTH) {
    logger.warn({ requestId, event: 'parse_intent_error', error: 'INVALID_REQUEST', latencyMs: Date.now() - startTime });
    return res.status(400).json({ error: 'INVALID_REQUEST', message: `Text must be 1-${MAX_PARSE_TEXT_LENGTH} characters` });
  }

  const safeLocale = typeof locale === 'string' && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(locale) ? locale : 'en-US';
  const clientIp = getClientIp(req);

  try {
    let parsed;

    if (mockMode) {
      const { CommandParser } = await import('./command-parser.mjs');
      const parser = new CommandParser();
      try {
        parsed = parser.parseIntent(text);
      } catch (error) {
        return res.status(400).json({ error: 'CLARIFICATION_REQUIRED', message: error.message });
      }
    } else {
      // Deterministic local rules remain primary; Cloud LLM requires explicit feature gate.
      if (!cloudLlmEnabled) {
        return res.status(503).json({
          error: 'CLOUD_LLM_DISABLED',
          message: 'Cloud LLM fallback is disabled; use local deterministic parsing.'
        });
      }

      const verifier = deps.verifyToken || verifyFirebaseBearerToken;
      let decoded;
      try {
        decoded = await verifier(req);
      } catch {
        decoded = null;
      }
      if (!decoded?.uid) {
        return res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Valid Firebase ID token is required for Cloud LLM access.'
        });
      }

      const now = deps.now ? deps.now() : Date.now();
      const allowedIp = checkRateLimit(`llm:ip:${clientIp}`, MAX_LLM_PER_IP_PER_MIN, RATE_WINDOW_MS, now);
      const allowedUid = checkRateLimit(`llm:uid:${decoded.uid}`, MAX_LLM_PER_CALLER_PER_MIN, RATE_WINDOW_MS, now);
      if (!allowedIp || !allowedUid) {
        return res.status(429).json({ error: 'RATE_LIMITED', message: 'LLM rate limit exceeded' });
      }

      const { provider, model, client } = (deps.getLLMClient || getLLMClient)();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

      let rawResponse;
      try {
        if (provider === 'anthropic') {
          rawResponse = await callAnthropic(client, model, text.trim(), controller.signal);
        } else {
          rawResponse = await callOpenAI(client, model, text.trim(), controller.signal);
        }
      } finally {
        clearTimeout(timer);
      }

      try {
        parsed = JSON.parse(rawResponse);
      } catch {
        logger.error({ requestId, event: 'parse_intent_failure', error: 'INVALID_JSON', latencyMs: Date.now() - startTime });
        return res.status(500).json({ error: 'INVALID_RESPONSE', message: 'LLM returned invalid JSON' });
      }
    }

    try {
      validateIntentSchema(parsed);
    } catch (e) {
      logger.error({ requestId, event: 'parse_intent_failure', error: 'INVALID_SCHEMA', latencyMs: Date.now() - startTime });
      return res.status(500).json({ error: 'INVALID_RESPONSE', message: e.message });
    }

    const intent = {
      ...parsed,
      originalText: text,
      source: mockMode ? 'rule' : 'llm',
      confidence: parsed.confidence ?? 0.85
    };

    logger.info({
      requestId,
      event: 'parse_intent_success',
      latencyMs: Date.now() - startTime,
      locale: safeLocale,
      action: intent.action,
      itemCount: intent.items?.length || 0,
      provider: mockMode ? 'mock' : (process.env.LLM_PROVIDER || 'openai'),
      model: mockMode ? 'local-rules' : (process.env.LLM_MODEL || 'gpt-4o-mini')
    });

    return res.json({ intent });
  } catch (error) {
    const latencyMs = Date.now() - startTime;
    logger.error({ requestId, event: 'parse_intent_failure', error: redactSensitiveText(error.message, 200), latencyMs });

    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'GATEWAY_TIMEOUT', message: 'LLM provider timed out' });
    }
    if (error.message.includes('rate limit') || error.message.includes('429')) {
      return res.status(429).json({ error: 'RATE_LIMITED', message: 'LLM rate limit exceeded' });
    }
    if (error.message.includes('API key') || error.message.includes('auth') || error.message.includes('not configured')) {
      return res.status(503).json({ error: 'UNAVAILABLE', message: 'LLM service not configured' });
    }

    return res.status(500).json({ error: 'UNAVAILABLE', message: 'LLM service temporarily unavailable' });
  }
}

async function handleLogErrors(req, res, deps = {}) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use POST' });
  }

  if (!isJsonRequest(req)) {
    return res.status(415).json({ error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Content-Type must be application/json' });
  }

  const serializedSize = Buffer.byteLength(JSON.stringify(req.body ?? {}), 'utf8');
  if (serializedSize > MAX_ERROR_BODY_BYTES) {
    return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'Error payload exceeds 32 KB limit' });
  }

  const now = deps.now ? deps.now() : Date.now();
  const clientIp = getClientIp(req);
  if (!checkRateLimit(`err:ip:${clientIp}`, MAX_ERRORS_PER_IP_PER_MIN, RATE_WINDOW_MS, now)) {
    return res.status(429).json({ error: 'RATE_LIMITED', message: 'Too many error reports' });
  }

  const rawErrors = req.body?.errors;
  if (!Array.isArray(rawErrors) || rawErrors.length === 0) {
    return res.status(400).json({ error: 'INVALID_REQUEST', message: 'Missing errors array' });
  }

  const errors = rawErrors.slice(0, MAX_ERROR_BATCH_SIZE);
  const rawSession = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
  const rawUser = typeof req.body?.userId === 'string' ? req.body.userId : '';
  const sessionId = /^[A-Za-z0-9_-]{1,64}$/.test(rawSession) ? rawSession : null;
  const userId = /^[A-Za-z0-9_-]{1,128}$/.test(rawUser) ? rawUser : null;

  const sanitizedErrors = errors.map((error) => ({
    message: redactSensitiveText(error?.message || error || '', 300),
    name: error?.name ? sanitizeControlChars(error.name, 64) : null,
    timestamp: Number.isFinite(error?.timestamp) ? error.timestamp : null
  }));

  (deps.log || logger.warn).call(logger, {
    event: 'client_errors_received',
    count: sanitizedErrors.length,
    sessionId,
    userId,
    errors: sanitizedErrors
  });

  return res.status(204).end();
}

exports.parseIntent = onRequest(
  {
    cors: true,
    maxInstances: 10,
    timeoutSeconds: 10,
    invoker: 'public'
  },
  (req, res) => handleParseIntent(req, res)
);

exports.logErrors = onRequest(
  {
    cors: true,
    maxInstances: 5,
    timeoutSeconds: 5,
    invoker: 'public'
  },
  (req, res) => handleLogErrors(req, res)
);

const FALLBACK_EXCHANGE_RATES = {
  USD: 1,
  INR: 84.5,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 152,
};

exports.exchangeRates = onRequest(
  {
    cors: true,
    maxInstances: 5,
    timeoutSeconds: 8,
    invoker: 'public'
  },
  async (req, res) => {
    if (req.method !== 'GET') {
      return res.status(405).json({ error: 'METHOD_NOT_ALLOWED', message: 'Use GET' });
    }

    const today = new Date().toISOString().slice(0, 10);
    const mockMode = process.env.FUNCTIONS_EMULATOR === 'true' || process.env.MOCK_LLM === 'true';

    if (mockMode) {
      res.set('Cache-Control', 'public, max-age=3600');
      return res.json({
        date: today,
        base: 'USD',
        rates: FALLBACK_EXCHANGE_RATES,
        source: 'mock'
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const upstream = await fetch('https://open.er-api.com/v6/latest/USD', {
        signal: controller.signal
      });
      if (!upstream.ok) {
        throw new Error(`Upstream HTTP ${upstream.status}`);
      }
      const payload = await upstream.json();
      const raw = payload?.rates || {};
      const rates = {
        USD: 1,
        INR: Number.isFinite(raw.INR) && raw.INR > 0 ? raw.INR : FALLBACK_EXCHANGE_RATES.INR,
        EUR: Number.isFinite(raw.EUR) && raw.EUR > 0 ? raw.EUR : FALLBACK_EXCHANGE_RATES.EUR,
        GBP: Number.isFinite(raw.GBP) && raw.GBP > 0 ? raw.GBP : FALLBACK_EXCHANGE_RATES.GBP,
        JPY: Number.isFinite(raw.JPY) && raw.JPY > 0 ? raw.JPY : FALLBACK_EXCHANGE_RATES.JPY,
      };
      res.set('Cache-Control', 'public, max-age=3600');
      return res.json({
        date: today,
        base: 'USD',
        rates,
        source: 'open.er-api.com'
      });
    } catch (error) {
      logger.warn({ event: 'exchange_rates_fallback', error: error.message });
      res.set('Cache-Control', 'public, max-age=300');
      return res.json({
        date: today,
        base: 'USD',
        rates: FALLBACK_EXCHANGE_RATES,
        source: 'fallback'
      });
    } finally {
      clearTimeout(timer);
    }
  }
);

exports._internal = {
  checkRateLimit,
  sanitizeControlChars,
  redactSensitiveText,
  validateIntentSchema,
  handleParseIntent,
  handleLogErrors,
  rateBuckets,
};
