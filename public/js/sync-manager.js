import { SyncOutbox } from './sync-outbox.js';
import { PairingManager, normalizePairingRole, readPairedOwner, savePairedOwner } from './pairing-manager.js';

const SYNC_STATE_KEY = 'voice_shopping_sync';
const PENDING_PREFS_PREFIX = 'voice_shopping_pending_prefs_';
const MAX_BATCH_SIZE = 400;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
const RETRYABLE_WRITE_ERRORS = new Set(['aborted', 'deadline-exceeded', 'unavailable']);

const FIREBASE_AUTH_URL = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
const FIREBASE_FIRESTORE_URL = 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const ALLOWED_HISTORY_KEYS = [
  'id', 'itemId', 'productId', 'name', 'category',
  'quantity', 'unit', 'unitPrice', 'estimatedTotal',
  'timestamp', 'basketId', 'status', 'source', 'verified', 'deleted'
];

async function importAuth() {
  return import(FIREBASE_AUTH_URL);
}

async function importFirestore() {
  return import(FIREBASE_FIRESTORE_URL);
}

/**
 * Timestamp comparison strategy:
 * - Local mutations use client-side Date.now() for immediate LWW comparison
 * - Firestore writes use serverTimestamp() which is a sentinel until resolved
 * - When comparing, prefer resolved timestamps over sentinels
 * - If both are sentinels/unresolved, fall back to client timestamps
 * - LWW: higher timestamp wins (newer = higher value)
 */
function isServerTimestampSentinel(value) {
  // Firestore serverTimestamp() returns a FieldValue sentinel object
  // We can detect it by checking for the protobuf internal structure
  return value && typeof value === 'object' && '_methodName' in value;
}

function getTimestampMillis(value) {
  // Convert various timestamp formats to milliseconds
  if (typeof value === 'number') {
    return value;
  }
  if (value && typeof value === 'object') {
    // Firestore Timestamp object
    if (typeof value.toMillis === 'function') {
      return value.toMillis();
    }
    // Server timestamp sentinel - unresolved
    if (isServerTimestampSentinel(value)) {
      return null; // Unresolved sentinel
    }
    // Plain object with toMillis (e.g., from Firestore SDK)
    if (value._seconds !== undefined) {
      return value._seconds * 1000 + Math.floor(value._nanoseconds / 1e6);
    }
  }
  return null;
}

function remoteItem(snapshot) {
  const data = snapshot.data() ?? { deleted: true };
  const millis = getTimestampMillis(data.updatedAt);
  return { ...data, id: snapshot.id, _updatedAtMillis: millis, updatedAt: millis };
}

export class SyncManager {
  constructor({ loadFirestore = importFirestore, loadAuth = importAuth, outbox = new SyncOutbox(), pairingManager = null } = {}) {
    this.loadFirestore = loadFirestore;
    this.loadAuth = loadAuth;
    this.outbox = outbox;
    this.pairingManager = pairingManager || new PairingManager({ loadFirestore });
    this.auth = null;
    this.db = null;
    this.authUid = null;
    this.userId = null;
    this.enabled = false;
    this.syncInProgress = false;
    this.lastSyncTime = null;
    
    // Real-time sync
    this.listener = null;
    this.listenerFailed = false;
    this.remoteConfirmed = false;
    this.remoteItemIds = new Set();
    this.confirmedRemoteItems = new Map();
    this.confirmedRemoteHistory = new Map();
    this.recommendationEngine = null;
    this.session = null;
    this.isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
    this.syncStatusCallbacks = [];
    this.syncStatus = this.isOnline ? 'local-only' : 'offline';
    this.role = 'owner';
    this.roleChangeCallbacks = [];
    this.preferencesChangeCallbacks = [];
    this.revokedCallbacks = [];
    this.confirmedRemotePreferences = null;
    this.lastAppliedPreferencesUpdatedAt = 0;
    
    // Offline queue
    this.offlineQueue = [];
    this.flushPromise = null;
    this.pendingPersistence = new Set();
    this.retryAfterFlush = false;
    this.writeRetry = null;
    this.outboxFailed = false;
  }

  async init(shoppingList = null, recommendationEngine = null) {
    if (shoppingList) {
      this.shoppingList = shoppingList;
    }
    if (recommendationEngine) {
      this.recommendationEngine = recommendationEngine;
    }

    this.disconnect();
    const session = new AbortController();
    this.session = session;

    try {
      this.auth = window.firebaseAuth;
      this.db = window.firebaseDb;
      this.isOnline = navigator.onLine !== false;
      if (!this.auth || !this.db) {
        this._notifySyncStatus(this.isOnline ? 'local-only' : 'offline');
        return false;
      }

      await this.signInAnonymously(session);
      if (session.signal.aborted) return false;
      const { list, queue } = await this.outbox.readAccount(this.userId);
      if (session.signal.aborted) return false;
      this.shoppingList?.enterAccount(this.userId, list);
      this.recommendationEngine?.enterAccount?.(this.userId, list?.history ?? []);
      this.offlineQueue = queue;
      this.enabled = true;
      this.handleRemoteChanges([]);
      this.setupOnlineOfflineListeners(session.signal);

      if (this.isOnline) {
        this._notifySyncStatus('syncing');
        const attached = await this.startRealtimeListener();
        if (!attached && this.isOnline && !session.signal.aborted) {
          this.disconnect();
          this._notifySyncStatus('error');
          return false;
        }
      } else {
        this._notifySyncStatus('offline');
      }
      if (session.signal.aborted) return false;
      this.flushOfflineQueue();
      return true;
    } catch (error) {
      if (!session.signal.aborted) {
        console.warn('Firebase initialization failed:', error.message);
        this.disconnect();
        this._notifySyncStatus('error');
      }
      return false;
    }
  }

  async signInAnonymously(session) {
    const { signInAnonymously, onAuthStateChanged } = await this.loadAuth();
    const { signal } = session;
    if (signal.aborted) throw new Error('Sync session closed');

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Auth timeout')), 10000);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new Error('Sync session closed'));
      }, { once: true });

      let signingIn = false;
      const onError = error => {
        clearTimeout(timer);
        if (signal.aborted) return;
        this.disconnect();
        this._notifySyncStatus('error');
        reject(error);
      };
      const unsubscribe = onAuthStateChanged(this.auth, user => {
        if (signal.aborted) return;
        // Retire this sender before exposing another identity's list.
        if (this.authUid && user?.uid !== this.authUid) {
          onError(new Error('Sync identity changed'));
          return;
        }
        if (user) {
          clearTimeout(timer);
          this.authUid = user.uid;
          this.userId = readPairedOwner(user.uid) || user.uid;
          this._setRole(this.userId === this.authUid ? 'owner' : 'editor');
          resolve(user);
        } else if (!signingIn) {
          signingIn = true;
          signInAnonymously(this.auth).catch(onError);
        }
      }, onError);
      if (signal.aborted) unsubscribe();
      else signal.addEventListener('abort', unsubscribe, { once: true });
    });
  }

  disconnect() {
    this.session?.abort();
    this.session = null;
    this.clearWriteRetry();
    this.stopRealtimeListener();
    this.enabled = false;
    this.authUid = null;
    this.userId = null;
    this.role = 'owner';
    this.listenerFailed = false;
    this.outboxFailed = false;
    this.remoteConfirmed = false;
    this.confirmedRemotePreferences = null;
    this.lastAppliedPreferencesUpdatedAt = 0;
    this.remoteItemIds.clear();
    this.confirmedRemoteItems.clear();
    this.confirmedRemoteHistory.clear();
    this.offlineQueue = [];
    this.pendingPersistence.clear();
    this.recommendationEngine?.leaveAccount?.();
    if (this.shoppingList?.leaveAccount?.()) this.renderList();
    this._notifySyncStatus(this.isOnline ? 'local-only' : 'offline');
  }

  getUserId() {
    return this.userId;
  }

  getAuthUid() {
    return this.authUid;
  }

  getRole() {
    return this.role;
  }

  isReadOnly() {
    return this.enabled && this.role === 'viewer';
  }

  onRoleChange(callback) {
    this.roleChangeCallbacks.push(callback);
    callback(this.role);
    return () => {
      const idx = this.roleChangeCallbacks.indexOf(callback);
      if (idx > -1) this.roleChangeCallbacks.splice(idx, 1);
    };
  }

  _setRole(nextRole) {
    const normalized = nextRole === 'owner' ? 'owner' : normalizePairingRole(nextRole);
    if (this.role === normalized) return;
    this.role = normalized;
    this.roleChangeCallbacks.forEach(cb => cb(this.role));
  }

  onPreferencesChange(callback) {
    this.preferencesChangeCallbacks.push(callback);
    return () => {
      const idx = this.preferencesChangeCallbacks.indexOf(callback);
      if (idx > -1) this.preferencesChangeCallbacks.splice(idx, 1);
    };
  }

  onRevoked(callback) {
    this.revokedCallbacks.push(callback);
    return () => {
      const idx = this.revokedCallbacks.indexOf(callback);
      if (idx > -1) this.revokedCallbacks.splice(idx, 1);
    };
  }

  isPaired() {
    return Boolean(this.authUid && this.userId && this.userId !== this.authUid);
  }

  async createPairingCode(role = 'editor') {
    return this.pairingManager.createCode({ db: this.db, authUid: this.authUid, role });
  }

  async cancelPairingCode() {
    return this.pairingManager.cancelCode({ db: this.db });
  }

  async joinWithPairingCode(code, deviceLabel = null) {
    const result = await this.pairingManager.claimCode({
      db: this.db,
      authUid: this.authUid,
      code,
      deviceLabel,
    });
    savePairedOwner(this.authUid, result.ownerId);
    await this.init(this.shoppingList, this.recommendationEngine);
    if (result.role) this._setRole(result.role);
    return result;
  }

  async listPairedMembers() {
    if (!this.enabled || !this.db || !this.authUid || this.isPaired()) return [];
    return this.pairingManager.listMembers({ db: this.db, authUid: this.authUid });
  }

  async updateMemberRole(memberUid, role) {
    if (!this.enabled || !this.db || !this.authUid || this.isPaired()) {
      throw new Error('Only the list owner can update member roles.');
    }
    return this.pairingManager.updateMemberRole({ db: this.db, authUid: this.authUid, memberUid, role });
  }

  async revokeMember(memberUid) {
    if (!this.enabled || !this.db || !this.authUid || this.isPaired()) {
      throw new Error('Only the list owner can revoke member access.');
    }
    return this.pairingManager.revokeMember({ db: this.db, authUid: this.authUid, memberUid });
  }

  async unpairDevice() {
    const authUid = this.authUid;
    const ownerId = this.userId;
    await this.pairingManager.unpair({ db: this.db, authUid, ownerId });
    await this.init(this.shoppingList, this.recommendationEngine);
  }

  isEnabled() {
    return this.enabled;
  }

  getPendingOperationCount() {
    return this.offlineQueue.length + this.pendingPersistence.size;
  }

  async syncItems(items = [], deletedItemIds = [], undoChanged = false) {
    if (!this.enabled || !this.userId || this.isReadOnly()) return false;
    if (!items.length && !deletedItemIds.length) return true;

    const userId = this.userId;
    const session = this.session;
    const current = () => this.enabled && this.session === session && this.userId === userId;
    const changes = [
      ...items.map(item => ({ item })),
      ...deletedItemIds.map(deletedId => ({ deletedId }))
    ];
    const groups = [];
    for (let i = 0; i < changes.length; i += MAX_BATCH_SIZE) {
      const chunk = changes.slice(i, i + MAX_BATCH_SIZE);
      groups.push({
        id: crypto.randomUUID(),
        items: structuredClone(chunk.flatMap(change => change.item ? [change.item] : [])),
        deletedItemIds: chunk.flatMap(change => change.deletedId == null ? [] : [change.deletedId])
      });
    }

    let listChange;
    if (this.shoppingList?.accountOwner === userId) {
      listChange = undoChanged ? { lastDeletedItem: structuredClone(this.shoppingList.lastDeletedItem) } : {};
    }

    this.pendingPersistence.add(groups);
    this._notifySyncStatus(this.isOnline ? 'syncing' : 'offline');
    try {
      const entries = await this.outbox.append(userId, groups, listChange);
      if (!current()) return false;
      for (const entry of entries) {
        if (!this.offlineQueue.some(group => group.sequence === entry.sequence)) this.offlineQueue.push(entry);
      }
    } catch (error) {
      if (current()) {
        this.outboxFailed = true;
        this._notifySyncStatus('storage-error');
        console.warn('Could not store changes for sync:', error.message);
      }
      return false;
    } finally {
      this.pendingPersistence.delete(groups);
    }

    if (this.isOnline) await this.flushOfflineQueue();
    return true;
  }

  async syncHistory(historyEvents = [], deletedHistoryIds = []) {
    if (!this.enabled || !this.userId || this.isReadOnly()) return false;
    if (!historyEvents.length && !deletedHistoryIds.length) return true;

    const userId = this.userId;
    const session = this.session;
    const current = () => this.enabled && this.session === session && this.userId === userId;
    const changes = [
      ...historyEvents.map(event => ({ event })),
      ...deletedHistoryIds.map(deletedId => ({ deletedId }))
    ];
    const groups = [];
    for (let i = 0; i < changes.length; i += MAX_BATCH_SIZE) {
      const chunk = changes.slice(i, i + MAX_BATCH_SIZE);
      groups.push({
        id: crypto.randomUUID(),
        items: [],
        deletedItemIds: [],
        historyItems: structuredClone(chunk.flatMap(change => change.event ? [change.event] : [])),
        deletedHistoryIds: chunk.flatMap(change => change.deletedId == null ? [] : [change.deletedId])
      });
    }

    const listChange = this.recommendationEngine?.accountOwner === userId ? {} : undefined;
    this.pendingPersistence.add(groups);
    this._notifySyncStatus(this.isOnline ? 'syncing' : 'offline');
    try {
      const entries = await this.outbox.append(userId, groups, listChange);
      if (!current()) return false;
      for (const entry of entries) {
        if (!this.offlineQueue.some(group => group.sequence === entry.sequence)) this.offlineQueue.push(entry);
      }
    } catch (error) {
      if (current()) {
        this.outboxFailed = true;
        this._notifySyncStatus('storage-error');
        console.warn('Could not store history changes for sync:', error.message);
      }
      return false;
    } finally {
      this.pendingPersistence.delete(groups);
    }

    if (this.isOnline) await this.flushOfflineQueue();
    return true;
  }

  async publishItems(localItems = [], deletedItemIds = [], operationId, historyItems = [], deletedHistoryIds = []) {
    if (this.syncInProgress) return false;
    this.syncInProgress = true;
    const session = this.session;
    const userId = this.userId;
    const db = this.db;
    const current = () => this.enabled && this.session === session && this.userId === userId && this.db === db;
    this._notifySyncStatus('syncing');

    const hasHistory = historyItems.length > 0 || deletedHistoryIds.length > 0;

    try {
      // Never mint a replacement ID during replay, including for malformed legacy records.
      if (typeof operationId !== 'string' || !operationId || operationId.includes('/')) {
        throw new Error('A durable operation ID is required');
      }
      const { collection, doc, runTransaction, serverTimestamp } = await this.loadFirestore();
      if (!current()) return false;

      const itemsRef = collection(db, 'users', userId, 'shoppingList');
      const historyRef = hasHistory ? collection(db, 'users', userId, 'history') : null;
      const receiptRef = doc(collection(db, 'users', userId, 'syncReceipts'), operationId);
      const replayResult = await runTransaction(db, async transaction => {
        const requireCurrent = () => {
          if (!current()) throw new Error('Sync session closed');
        };
        requireCurrent();
        const receipt = await transaction.get(receiptRef);
        requireCurrent();
        if (receipt.exists()) {
          // A replay changes no server state, so no new listener event is guaranteed.
          // Read the affected rows to replace the acknowledged optimistic overlay.
          const itemIds = new Set([...localItems.map(item => item.id), ...deletedItemIds]);
          const itemSnapshots = await Promise.all([...itemIds].map(id => transaction.get(doc(itemsRef, id))));
          let historySnapshots = [];
          if (hasHistory) {
            const histIds = new Set([...historyItems.map(event => event.id), ...deletedHistoryIds]);
            historySnapshots = await Promise.all([...histIds].map(id => transaction.get(doc(historyRef, id))));
          }
          requireCurrent();
          return hasHistory
            ? { replayedItems: itemSnapshots.map(remoteItem), replayedHistory: historySnapshots.map(remoteItem) }
            : { replayedItems: itemSnapshots.map(remoteItem) };
        }

        for (const item of localItems) {
          const { source, _updatedAtMillis, ...firestoreData } = {
            ...item, updatedAt: serverTimestamp(), deleted: item.deleted === true
          };
          for (const key of Object.keys(firestoreData)) {
            if (firestoreData[key] === undefined) delete firestoreData[key];
          }
          transaction.set(doc(itemsRef, item.id), firestoreData);
        }
        for (const deletedId of deletedItemIds) {
          transaction.set(doc(itemsRef, deletedId), {
            deleted: true, updatedAt: serverTimestamp()
          }, { merge: true });
        }
        if (hasHistory) {
          for (const event of historyItems) {
            const firestoreEvent = { updatedAt: serverTimestamp(), deleted: event.deleted === true };
            for (const key of ALLOWED_HISTORY_KEYS) {
              if (event[key] !== undefined) firestoreEvent[key] = event[key];
            }
            transaction.set(doc(historyRef, event.id), firestoreEvent);
          }
          for (const deletedHistId of deletedHistoryIds) {
            transaction.set(doc(historyRef, deletedHistId), {
              deleted: true, status: 'reverted', updatedAt: serverTimestamp()
            }, { merge: true });
          }
        }
        transaction.set(receiptRef, { version: 1, committedAt: serverTimestamp() });
        return null;
      });

      if (current()) {
        this.lastSyncTime = Date.now();
        this.saveSyncState();
      }
      if (replayResult) return replayResult;
      return hasHistory ? { replayedItems: null, replayedHistory: null } : { replayedItems: null };
    } catch (error) {
      if (!current()) return false;
      console.warn('Firestore sync failed:', error.message);
      return { error };
    } finally {
      this.syncInProgress = false;
    }
  }

  /**
   * Merge local and remote items using Last-Write-Wins (LWW) by timestamp.
   * Strategy:
   * - Each item has a client-side updatedAt (millis) and/or server resolved timestamp
   * - Higher timestamp wins (newer = more recent)
   * - Unresolved server timestamps (sentinels) are treated as "unknown" and don't win
   * - Deleted items in remote are preserved in merge to prevent resurrection
   * - Local items not in remote are preserved (new local additions)
   */
  mergeItems(localItems, remoteItems, { preserveSource = false } = {}) {
    function getReliableTime(item) {
      if (item._updatedAtMillis !== undefined && item._updatedAtMillis !== null) {
        return item._updatedAtMillis > 0 ? item._updatedAtMillis : null;
      }
      if (item._updatedAtMillis === null) {
        return null;
      }
      if (item.updatedAt !== undefined && typeof item.updatedAt === 'number' && item.updatedAt > 0) {
        return item.updatedAt;
      }
      return null;
    }

    function cleanItem(item, source) {
      const { _updatedAtMillis, ...rest } = item;
      return preserveSource ? { ...rest } : { ...rest, source };
    }

    const merged = new Map();

    for (const item of localItems) {
      if (!item.deleted) {
        merged.set(item.id, cleanItem(item, 'local'));
      }
    }

    for (const remote of remoteItems) {
      const local = merged.get(remote.id);
      const remoteDeleted = remote.deleted === true;
      const localTime = getReliableTime(local || {});
      const remoteTime = getReliableTime(remote);
      const localReliable = localTime !== null && localTime > 0;
      const remoteReliable = remoteTime !== null && remoteTime > 0;

      if (remoteDeleted) {
        const localWins = Boolean(local) && localReliable && remoteReliable && localTime > remoteTime;
        if (!localWins) {
          merged.delete(remote.id);
        }
        continue;
      }

      if (!local) {
        merged.set(remote.id, cleanItem(remote, 'remote'));
        continue;
      }

      const remoteWins = remoteReliable && (!localReliable || remoteTime >= localTime);
      if (remoteWins) {
        merged.set(remote.id, cleanItem(remote, 'remote'));
      }
    }

    return Array.from(merged.values());
  }

  loadSyncState() {
    try {
      const stored = localStorage.getItem(SYNC_STATE_KEY);
      if (stored) {
        const state = JSON.parse(stored);
        this.lastSyncTime = state.lastSyncTime ?? null;
      }
    } catch (e) {
      console.warn('Failed to load sync state:', e);
    }
  }

  saveSyncState() {
    try {
      localStorage.setItem(SYNC_STATE_KEY, JSON.stringify({
        lastSyncTime: this.lastSyncTime
      }));
    } catch (e) {
      console.warn('Failed to save sync state:', e);
    }
  }

  // ========== Phase 3b: Real-time Sync & Offline Queue ==========

  /**
   * Register a callback for sync status changes
   * @param {Function} callback - Called with status: 'synced' | 'syncing' | 'offline' | 'error'
   * @returns {Function} Unsubscribe function
   */
  onSyncStatusChange(callback) {
    this.syncStatusCallbacks.push(callback);
    // Immediately notify with current status
    callback(this.syncStatus);
    return () => {
      const idx = this.syncStatusCallbacks.indexOf(callback);
      if (idx > -1) this.syncStatusCallbacks.splice(idx, 1);
    };
  }

  /**
   * Notify all registered callbacks of sync status change
   */
  _notifySyncStatus(status) {
    if (status === 'syncing' && this.writeRetry?.stopped) status = 'error';
    if (status === 'syncing' && this.writeRetry?.timer != null) status = 'retrying';
    this.syncStatus = this.outboxFailed ? 'storage-error'
      : this.listenerFailed && ['syncing', 'synced', 'local-items'].includes(status) ? 'error'
      : status;
    this.syncStatusCallbacks.forEach(cb => cb(this.syncStatus));
  }

  reportConfirmedStatus() {
    const hasLocalItems = this.shoppingList?.items.some(item => !this.remoteItemIds.has(item.id));
    this._notifySyncStatus(hasLocalItems ? 'local-items' : 'synced');
  }

  /**
   * Set up online/offline event listeners
   */
  setupOnlineOfflineListeners(signal) {
    window.addEventListener('online', () => this.handleOnline(), { signal });
    window.addEventListener('offline', () => this.handleOffline(), { signal });
  }

  handleOnline() {
    if (this.isOnline) return; // Already online
    this.isOnline = true;
    console.log('[SyncManager] Online - flushing offline queue');
    this._notifySyncStatus('syncing');
    this.flushOfflineQueue();
    // Re-start real-time listener if it was stopped
    this.startRealtimeListener();
  }

  handleOffline() {
    if (!this.isOnline) return; // Already offline
    this.isOnline = false;
    this.remoteConfirmed = false;
    this.cancelWriteRetryTimer();
    console.log('[SyncManager] Offline - queuing writes locally');
    this._notifySyncStatus('offline');
    this.stopRealtimeListener();
  }

  /**
   * Start real-time Firestore listener for remote changes
   */
  startRealtimeListener() {
    if (!this.enabled || !this.db || !this.userId || !this.isOnline) return Promise.resolve(false);
    if (this.listener?.uid === this.userId && this.listener.db === this.db) {
      return this.listener.ready;
    }
    this.stopRealtimeListener();
    const listener = {
      uid: this.userId,
      db: this.db,
      unsubscribe: null,
      unsubscribeHistory: null,
      unsubscribePreferences: null,
      unsubscribeMember: null,
    };
    this.listener = listener;
    listener.ready = this.attachRealtimeListener(listener);
    return listener.ready;
  }

  async attachRealtimeListener(listener) {
    const current = () => this.listener === listener && this.userId === listener.uid &&
      this.db === listener.db && this.enabled && this.isOnline;
    const onError = error => {
      if (!current()) return;
      console.warn('Real-time listener error:', error.message);
      this.stopRealtimeListener();
      this.listenerFailed = true;
      this._notifySyncStatus('error');
    };
    try {
      const { collection, doc, onSnapshot } = await this.loadFirestore();
      if (!current()) return false;
      const itemsRef = collection(listener.db, 'users', listener.uid, 'shoppingList');
      const unsubscribe = onSnapshot(itemsRef, { includeMetadataChanges: true }, snapshot => {
        if (!current()) return;
        const remoteItems = [];
        snapshot.forEach(docSnap => {
          remoteItems.push(remoteItem(docSnap));
        });
        this.remoteConfirmed = !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites;
        if (this.remoteConfirmed) {
          this.confirmedRemoteItems = new Map(remoteItems.map(item => [item.id, item]));
        }
        this.handleRemoteChanges(remoteItems, this.remoteConfirmed);
        if (this.remoteConfirmed) {
          this.remoteItemIds = new Set(remoteItems.filter(item => !item.deleted).map(item => item.id));
          if (!this.syncInProgress && this.getPendingOperationCount() === 0) {
            this.listenerFailed = false;
            this.reportConfirmedStatus();
          }
        }
      }, onError);
      if (!current()) {
        unsubscribe();
        return false;
      }
      listener.unsubscribe = unsubscribe;

      if (this.recommendationEngine) {
        const historyRef = collection(listener.db, 'users', listener.uid, 'history');
        const unsubscribeHistory = onSnapshot(historyRef, { includeMetadataChanges: true }, snapshot => {
          if (!current()) return;
          const remoteHistory = [];
          snapshot.forEach(docSnap => {
            remoteHistory.push(remoteItem(docSnap));
          });
          const confirmed = !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites;
          if (confirmed) {
            this.confirmedRemoteHistory = new Map(remoteHistory.map(event => [event.id, event]));
          }
          this.handleRemoteHistory(remoteHistory, confirmed);
        }, onError);
        if (!current()) {
          unsubscribeHistory();
          return false;
        }
        listener.unsubscribeHistory = unsubscribeHistory;
      }

      if (typeof doc === 'function') {
        const prefsRef = doc(listener.db, 'users', listener.uid, 'settings', 'preferences');
        const unsubscribePreferences = onSnapshot(prefsRef, { includeMetadataChanges: true }, snapshot => {
          if (!current()) return;
          if (!snapshot.exists()) return;
          const data = snapshot.data() || {};
          const millis = getTimestampMillis(data.updatedAt) || Date.now();
          const confirmed = !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites;
          const prefs = {
            region: data.region || null,
            currency: data.currency || null,
            budgetCap: Object.hasOwn(data, 'budgetCap') ? data.budgetCap : undefined,
            updatedAt: millis,
            updatedBy: data.updatedBy || null,
          };
          if (confirmed) {
            this.confirmedRemotePreferences = prefs;
          }
          this.handleRemotePreferences(prefs, confirmed);
        }, error => {
          if (!current()) return;
          console.warn('Preferences listener error:', error.message);
        });
        if (!current()) {
          unsubscribePreferences();
          return false;
        }
        listener.unsubscribePreferences = unsubscribePreferences;

        if (this.authUid && listener.uid !== this.authUid) {
          const memberRef = doc(listener.db, 'users', listener.uid, 'members', this.authUid);
          const unsubscribeMember = onSnapshot(memberRef, { includeMetadataChanges: true }, snapshot => {
            if (!current()) return;
            const confirmed = !snapshot.metadata?.fromCache && !snapshot.metadata?.hasPendingWrites;
            if (!snapshot.exists()) {
              if (confirmed) {
                void this.handleMembershipRevoked();
              }
              return;
            }
            const data = snapshot.data() || {};
            this._setRole(data.role);
          }, error => {
            if (!current()) return;
            if (error?.code === 'permission-denied') {
              void this.handleMembershipRevoked();
            } else {
              console.warn('Membership listener error:', error.message);
            }
          });
          if (!current()) {
            unsubscribeMember();
            return false;
          }
          listener.unsubscribeMember = unsubscribeMember;
        }
      }

      this.listenerFailed = false;
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  }

  stopRealtimeListener() {
    const listener = this.listener;
    this.listener = null;
    this.remoteConfirmed = false;
    listener?.unsubscribe?.();
    listener?.unsubscribeHistory?.();
    listener?.unsubscribePreferences?.();
    listener?.unsubscribeMember?.();
  }

  _getPendingPrefsKey(userId = this.userId) {
    return `${PENDING_PREFS_PREFIX}${userId}`;
  }

  _readPendingPreferences(userId = this.userId) {
    if (!userId) return null;
    try {
      const raw = localStorage.getItem(this._getPendingPrefsKey(userId));
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  _savePendingPreferences(userId, prefs) {
    if (!userId) return;
    try {
      if (!prefs) {
        localStorage.removeItem(this._getPendingPrefsKey(userId));
      } else {
        localStorage.setItem(this._getPendingPrefsKey(userId), JSON.stringify(prefs));
      }
    } catch {
      // Ignore storage errors
    }
  }

  async syncPreferences({ region, currency, budgetCap = null, updatedAt = Date.now() } = {}) {
    if (!this.enabled || !this.userId || this.isReadOnly()) return false;
    const payload = {
      region: String(region || 'US').toUpperCase(),
      currency: String(currency || 'USD').toUpperCase(),
      budgetCap: budgetCap ? structuredClone(budgetCap) : null,
      clientUpdatedAt: updatedAt,
    };
    this._savePendingPreferences(this.userId, payload);
    if (!this.isOnline || !this.db) return true;
    return this.flushPendingPreferences();
  }

  async flushPendingPreferences() {
    if (!this.enabled || !this.userId || !this.db || !this.isOnline || this.isReadOnly()) return false;
    const userId = this.userId;
    const session = this.session;
    const pending = this._readPendingPreferences(userId);
    if (!pending) return true;

    try {
      const { doc, setDoc, serverTimestamp } = await this.loadFirestore();
      if (!this.enabled || this.session !== session || this.userId !== userId) return false;
      const prefsRef = doc(this.db, 'users', userId, 'settings', 'preferences');
      const firestorePrefs = {
        region: pending.region,
        currency: pending.currency,
        budgetCap: pending.budgetCap ?? null,
        updatedAt: serverTimestamp(),
      };
      if (this.authUid) firestorePrefs.updatedBy = this.authUid;
      await setDoc(prefsRef, firestorePrefs);
      if (this.enabled && this.session === session && this.userId === userId) {
        const currentPending = this._readPendingPreferences(userId);
        if (currentPending?.clientUpdatedAt === pending.clientUpdatedAt) {
          this._savePendingPreferences(userId, null);
        }
      }
      return true;
    } catch (error) {
      console.warn('Preferences sync failed:', error.message);
      return false;
    }
  }

  handleRemotePreferences(prefs, confirmed = false) {
    if (!this.enabled || !prefs) return;
    if (this._readPendingPreferences(this.userId)) return;
    if (prefs.updatedAt && prefs.updatedAt < this.lastAppliedPreferencesUpdatedAt) return;
    this.lastAppliedPreferencesUpdatedAt = prefs.updatedAt || Date.now();
    this.preferencesChangeCallbacks.forEach(cb => cb(prefs, confirmed));
  }

  async handleMembershipRevoked() {
    const authUid = this.authUid;
    if (!authUid || !this.isPaired()) return;
    savePairedOwner(authUid, null);
    this.revokedCallbacks.forEach(cb => cb());
    await this.init(this.shoppingList, this.recommendationEngine);
  }

  /**
   * Handle remote changes from real-time listener
   */
  mergeProjection(localItems, remoteItems, pending) {
    const items = new Map(this.mergeItems(localItems, remoteItems).map(item => [item.id, item]));
    for (const group of pending) {
      for (const item of (group.items ?? [])) items.set(item.id, { ...item });
      for (const id of (group.deletedItemIds ?? [])) items.delete(id);
    }
    return [...items.values()];
  }

  mergeHistoryProjection(localHistory, remoteHistory, pending) {
    const history = new Map(
      this.mergeItems(localHistory, remoteHistory, { preserveSource: true }).map(event => [event.id, event])
    );
    for (const group of pending) {
      for (const event of (group.historyItems ?? [])) history.set(event.id, { ...event });
      for (const id of (group.deletedHistoryIds ?? [])) history.delete(id);
    }
    return [...history.values()];
  }

  reconcileReplay(localItems, replayedItems, pending, current) {
    const affected = new Set(replayedItems.map(item => item.id));
    const confirmed = replayedItems.map(item => {
      const latest = current() ? this.confirmedRemoteItems.get(item.id) : null;
      return latest && latest._updatedAtMillis > item._updatedAtMillis ? latest : item;
    });
    if (current()) {
      confirmed.push(...[...this.confirmedRemoteItems.values()].filter(item => !affected.has(item.id)));
    }
    // Optimistic client clocks cannot defeat a confirmed replay result.
    return this.mergeProjection(localItems.filter(item => !affected.has(item.id)), confirmed, pending);
  }

  reconcileHistoryReplay(localHistory, replayedHistory, pending, current) {
    const affected = new Set(replayedHistory.map(event => event.id));
    const confirmed = replayedHistory.map(event => {
      const latest = current() ? this.confirmedRemoteHistory.get(event.id) : null;
      return latest && latest._updatedAtMillis > event._updatedAtMillis ? latest : event;
    });
    if (current()) {
      confirmed.push(...[...this.confirmedRemoteHistory.values()].filter(event => !affected.has(event.id)));
    }
    return this.mergeHistoryProjection(localHistory.filter(event => !affected.has(event.id)), confirmed, pending);
  }

  renderList() {
    const app = globalThis.window?.app;
    if (app?.ui) {
      app.ui.syncBudgetCapInput?.();
      app.ui.renderShoppingList();
      app.ui.renderBudgetInsights?.();
      app.updateSuggestions();
    }
  }

  async handleRemoteChanges(remoteItems, confirmed = false) {
    if (!this.enabled || !this.shoppingList) return;

    const pending = [...this.offlineQueue, ...Array.from(this.pendingPersistence).flat()];
    this.shoppingList.items = this.mergeProjection(this.shoppingList.items, remoteItems, pending);
    this.renderList();
    if (!confirmed || this.shoppingList.accountOwner !== this.userId) return;

    const { userId, session } = this;
    try {
      await this.outbox.mergeRemote(userId, (items, persisted) =>
        this.mergeProjection(items, remoteItems, persisted)
      );
    } catch (error) {
      if (this.enabled && this.userId === userId && this.session === session) {
        this.outboxFailed = true;
        this._notifySyncStatus('storage-error');
        console.warn('Could not save the synced list on this device:', error.message);
      }
    }
  }

  async handleRemoteHistory(remoteHistory, confirmed = false) {
    if (!this.enabled || !this.recommendationEngine) return;

    const pending = [...this.offlineQueue, ...Array.from(this.pendingPersistence).flat()];
    const merged = this.mergeHistoryProjection(this.recommendationEngine.history, remoteHistory, pending);
    this.recommendationEngine.applyRemoteHistory(merged, { replace: true });
    globalThis.window?.app?.updateSuggestions?.();

    if (!confirmed || this.recommendationEngine.accountOwner !== this.userId) return;

    const { userId, session } = this;
    try {
      await this.outbox.mergeRemote(userId, null, (history, persisted) =>
        this.mergeHistoryProjection(history, remoteHistory, persisted)
      );
    } catch (error) {
      if (this.enabled && this.userId === userId && this.session === session) {
        this.outboxFailed = true;
        this._notifySyncStatus('storage-error');
        console.warn('Could not save synced history on this device:', error.message);
      }
    }
  }

  async flushOfflineQueue() {
    if (!this.enabled || !this.userId || !this.isOnline) return false;
    void this.flushPendingPreferences();
    if (this.flushPromise) {
      this.retryAfterFlush = true;
      return this.flushPromise;
    }

    const userId = this.userId;
    const session = this.session;
    const db = this.db;
    const current = () => this.enabled && this.session === session && this.userId === userId &&
      this.db === db && this.isOnline;
    this.flushPromise = Promise.resolve()
      .then(() => this.outbox.withSender(userId, () => this.drainOutbox(userId, current)))
      .catch(error => {
        if (current()) {
          console.warn('Could not replay pending changes:', error.message);
          this._notifySyncStatus('error');
        }
        return false;
      });
    let drained = false;
    try {
      drained = await this.flushPromise;
      return drained;
    } finally {
      this.flushPromise = null;
      const retry = this.retryAfterFlush;
      this.retryAfterFlush = false;
      if (retry && (drained || !current())) this.flushOfflineQueue();
    }
  }

  cancelWriteRetryTimer() {
    if (this.writeRetry?.timer != null) {
      clearTimeout(this.writeRetry.timer);
      this.writeRetry.timer = null;
    }
  }

  clearWriteRetry() {
    this.cancelWriteRetryTimer();
    this.writeRetry = null;
  }

  scheduleWriteRetry(group, error, current) {
    const retry = this.writeRetry ?? { sequence: group.sequence, attempts: 0, timer: null, stopped: false };
    this.writeRetry = retry;
    const delay = RETRY_DELAYS_MS[retry.attempts];
    if (!RETRYABLE_WRITE_ERRORS.has(error.code) || delay === undefined) {
      retry.stopped = true;
      this._notifySyncStatus('error');
      return;
    }
    retry.attempts++;
    // Jitter from half to all of the delay limits synchronized retries across tabs.
    retry.timer = setTimeout(() => {
      retry.timer = null;
      const resume = () => {
        if (this.writeRetry === retry && current() && retry.timer == null && !retry.stopped) {
          void this.flushOfflineQueue();
        }
      };
      // If a timer fires during another drain's cleanup, resume after it releases the lock.
      if (this.flushPromise) void this.flushPromise.then(resume);
      else resume();
    }, Math.round(delay * (0.5 + Math.random() / 2)));
    this._notifySyncStatus('retrying');
  }

  async drainOutbox(userId, current) {
    while (current()) {
      const queue = await this.outbox.list(userId);
      if (!current()) return false;
      this.offlineQueue = [...queue];
      if (!queue.length) {
        this.clearWriteRetry();
        if (!this.pendingPersistence.size && this.remoteConfirmed) this.reportConfirmedStatus();
        return true;
      }
      for (const group of queue) {
        if (!current()) return false;
        if (this.writeRetry && this.writeRetry.sequence !== group.sequence) this.clearWriteRetry();
        if (this.writeRetry?.stopped || this.writeRetry?.timer != null) return false;
        const result = await this.publishItems(
          group.items ?? [],
          group.deletedItemIds ?? [],
          group.id,
          group.historyItems ?? [],
          group.deletedHistoryIds ?? []
        );
        if (!result) return false;
        if (result.error) {
          if (current()) this.scheduleWriteRetry(group, result.error, current);
          return false;
        }
        // The ID is unique within this database. Record an acknowledgment even if auth changed during the write.
        const reconciliation = (result.replayedItems || result.replayedHistory) ? {
          owner: userId,
          mergeItems: result.replayedItems
            ? (items, remaining) => this.reconcileReplay(items, result.replayedItems, remaining, current)
            : null,
          mergeHistory: result.replayedHistory
            ? (history, remaining) => this.reconcileHistoryReplay(history, result.replayedHistory, remaining, current)
            : null
        } : undefined;
        const account = await this.outbox.acknowledge(group.sequence, reconciliation);
        if (current()) {
          this.clearWriteRetry();
          // The atomic account read is authoritative. Another tab may have removed
          // more than this group; reusing our old queue would restore stale overlays.
          this.offlineQueue = account?.queue ?? this.offlineQueue.filter(entry => entry.sequence !== group.sequence);
          if (account && this.shoppingList?.accountOwner === userId) {
            const remaining = [...this.offlineQueue, ...Array.from(this.pendingPersistence).flat()];
            this.shoppingList.items = account.acknowledged && result.replayedItems
              ? this.reconcileReplay(account.list?.items ?? [], result.replayedItems, remaining, current)
              : this.mergeProjection(account.list?.items ?? [], [...this.confirmedRemoteItems.values()], remaining);
            if (this.recommendationEngine?.accountOwner === userId) {
              const nextHistory = account.acknowledged && result.replayedHistory
                ? this.reconcileHistoryReplay(account.list?.history ?? [], result.replayedHistory, remaining, current)
                : this.mergeHistoryProjection(account.list?.history ?? [], [...this.confirmedRemoteHistory.values()], remaining);
              this.recommendationEngine.applyRemoteHistory(nextHistory, { replace: true });
            }
            this.renderList();
          }
        }
      }
    }
    return false;
  }
}

export const syncManager = new SyncManager();
