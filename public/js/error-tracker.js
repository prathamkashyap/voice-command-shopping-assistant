const ERROR_QUEUE_KEY = 'voice_shopping_errors';
const MAX_QUEUE_SIZE = 50;
const FLUSH_INTERVAL = 30000; // 30 seconds

export class ErrorTracker {
  constructor(options = {}) {
    this.endpoint = options.endpoint || '/api/errors';
    this.enabled = options.enabled !== false;
    this.queue = [];
    this.flushTimer = null;
    this.sessionId = this.generateSessionId();
    this.userId = null;
    this.appVersion = '1.0.0';

    if (options.autoInit !== false) {
      this.init();
    }
  }

  init() {
    this.loadQueue();

    if (typeof window !== 'undefined') {
      window.addEventListener('error', (event) => {
        this.captureException(event.error, {
          type: 'unhandled_error',
          filename: event.filename,
          lineno: event.lineno,
          colno: event.colno
        });
      });

      window.addEventListener('unhandledrejection', (event) => {
        this.captureException(event.reason, {
          type: 'unhandled_rejection'
        });
      });

      window.addEventListener('beforeunload', () => this.flush(true));
    }

    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL);
    if (typeof this.flushTimer?.unref === 'function') {
      this.flushTimer.unref();
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          this.flush();
        }
      });
    }
  }

  generateSessionId() {
    return 'session_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
  }

  setUserId(userId) {
    this.userId = userId;
  }

  captureException(error, context = {}) {
    if (!this.enabled) return;

    const safeUrl = typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : '';

    const errorData = {
      id: 'err_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
      timestamp: Date.now(),
      sessionId: this.sessionId,
      userId: this.userId,
      appVersion: this.appVersion,
      message: error?.message || String(error),
      stack: error?.stack || null,
      name: error?.name || 'Error',
      context: {
        ...context,
        url: safeUrl,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        viewport: {
          width: typeof window !== 'undefined' ? window.innerWidth : 0,
          height: typeof window !== 'undefined' ? window.innerHeight : 0
        }
      }
    };

    this.queue.push(errorData);

    if (this.queue.length > MAX_QUEUE_SIZE) {
      this.queue = this.queue.slice(-MAX_QUEUE_SIZE);
    }

    this.saveQueue();
    console.error('[ErrorTracker]', errorData.message, errorData);
  }

  captureMessage(message, level = 'info', context = {}) {
    if (!this.enabled) return;

    const safeUrl = typeof window !== 'undefined' && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : '';

    const logData = {
      id: 'log_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
      timestamp: Date.now(),
      sessionId: this.sessionId,
      userId: this.userId,
      level,
      message,
      context: {
        ...context,
        url: safeUrl
      }
    };

    this.queue.push(logData);

    if (this.queue.length > MAX_QUEUE_SIZE) {
      this.queue = this.queue.slice(-MAX_QUEUE_SIZE);
    }

    this.saveQueue();
    console[level](`[ErrorTracker]`, message, context);
  }

  loadQueue() {
    try {
      const stored = globalThis.localStorage?.getItem(ERROR_QUEUE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        this.queue = Array.isArray(parsed) ? parsed : [];
      }
    } catch (e) {
      console.warn('[ErrorTracker] Failed to load queue:', e);
      this.queue = [];
    }
  }

  saveQueue() {
    try {
      globalThis.localStorage?.setItem(ERROR_QUEUE_KEY, JSON.stringify(this.queue));
    } catch (e) {
      console.warn('[ErrorTracker] Failed to save queue:', e);
    }
  }

  async flush(sync = false) {
    if (!this.enabled || this.queue.length === 0) return;

    const payload = [...this.queue];
    const body = JSON.stringify({
      errors: payload,
      sessionId: this.sessionId,
      userId: this.userId
    });

    try {
      if (sync && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        const blob = typeof Blob !== 'undefined'
          ? new Blob([body], { type: 'application/json' })
          : body;
        const sent = navigator.sendBeacon(this.endpoint, blob);
        if (!sent) {
          throw new Error('sendBeacon returned false');
        }
        this.queue = this.queue.slice(payload.length);
        this.saveQueue();
      } else {
        const response = await fetch(this.endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body
        });
        if (!response.ok) {
          throw new Error(`Error reporting endpoint returned ${response.status}`);
        }
        this.queue = this.queue.slice(payload.length);
        this.saveQueue();
      }
    } catch (error) {
      console.warn('[ErrorTracker] Flush failed:', error);
    }
  }

  destroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }
    this.flush(true);
  }
}

export const errorTracker = new ErrorTracker({
  endpoint: '/api/errors',
  enabled: true
});

export function captureException(error, context) {
  errorTracker.captureException(error, context);
}

export function captureMessage(message, level, context) {
  errorTracker.captureMessage(message, level, context);
}
