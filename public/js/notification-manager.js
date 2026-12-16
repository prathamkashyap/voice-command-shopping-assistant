import { formatMoney } from './i18n.js';

const STORAGE_KEY = 'voice_shopping_notifications_v1';
const MAX_STORED_IDS = 150;

export class NotificationManager {
  constructor({
    shoppingList = null,
    recommendationEngine = null,
    offerEngine = null,
    storage = globalThis.localStorage,
    nowFn = () => Date.now(),
  } = {}) {
    this.shoppingList = shoppingList;
    this.recommendationEngine = recommendationEngine;
    this.offerEngine = offerEngine;
    this.storage = storage;
    this.nowFn = typeof nowFn === 'function' ? nowFn : () => Date.now();
    this.state = this._loadState();
  }

  _loadState() {
    const fallback = {
      readIds: [],
      dismissedIds: [],
      notifiedIds: [],
      browserAlertsEnabled: false,
    };
    try {
      const raw = this.storage?.getItem?.(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
      return {
        readIds: Array.isArray(parsed.readIds) ? parsed.readIds.filter((x) => typeof x === 'string').slice(-MAX_STORED_IDS) : [],
        dismissedIds: Array.isArray(parsed.dismissedIds) ? parsed.dismissedIds.filter((x) => typeof x === 'string').slice(-MAX_STORED_IDS) : [],
        notifiedIds: Array.isArray(parsed.notifiedIds) ? parsed.notifiedIds.filter((x) => typeof x === 'string').slice(-MAX_STORED_IDS) : [],
        browserAlertsEnabled: Boolean(parsed.browserAlertsEnabled),
      };
    } catch {
      return fallback;
    }
  }

  _saveState() {
    try {
      this.state.readIds = this.state.readIds.slice(-MAX_STORED_IDS);
      this.state.dismissedIds = this.state.dismissedIds.slice(-MAX_STORED_IDS);
      this.state.notifiedIds = this.state.notifiedIds.slice(-MAX_STORED_IDS);
      this.storage?.setItem?.(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore storage quota/access errors
    }
  }

  _addId(listKey, id) {
    if (!id || typeof id !== 'string') return;
    if (!this.state[listKey].includes(id)) {
      this.state[listKey].push(id);
      if (this.state[listKey].length > MAX_STORED_IDS) {
        this.state[listKey] = this.state[listKey].slice(-MAX_STORED_IDS);
      }
    }
  }

  getNotifications({
    regionCode = 'US',
    currencyCode = 'USD',
    formatPrice = (usd) => formatMoney(usd, currencyCode),
    now = this.nowFn(),
  } = {}) {
    const items = [];
    const weekWindow = this.offerEngine?.getWeekWindow?.(now);
    const weekKey = weekWindow?.weekKey || 'current';

    // 1. Replenishment alerts (overdue & due soon)
    const reminders = this.recommendationEngine?.getReplenishmentReminders?.({ now, limit: 6 }) || [];
    for (const rem of reminders) {
      const isOverdue = rem.dueStatus === 'overdue';
      const id = `restock:${rem.productKey || rem.name}:${weekKey}`;
      items.push({
        id,
        type: 'restock',
        priority: isOverdue ? 'high' : 'medium',
        title: isOverdue ? `Restock overdue: ${rem.name}` : `Due soon: ${rem.name}`,
        message: rem.reason || `Usually bought every ~${rem.intervalDays || 7} days.`,
        actionType: 'add_reminder',
        actionLabel: 'Add',
        actionPayload: rem,
        timestamp: now,
      });
    }

    // 2. Weekly offer alerts (basket/restock matches + top spotlight)
    if (this.offerEngine) {
      const matched = this.offerEngine.getMatchedWeeklyOffers({
        shoppingList: this.shoppingList,
        recommendationEngine: this.recommendationEngine,
        regionCode,
        now,
        weekKey,
      });

      const listAndRestockOffers = matched.offers.filter(
        (o) => o.matchType === 'on_list' || o.matchType === 'restock_due'
      );
      for (const offer of listAndRestockOffers.slice(0, 4)) {
        const isOnList = offer.matchType === 'on_list';
        items.push({
          id: `offer:${weekKey}:${offer.productId ?? offer.name}:${offer.matchType}`,
          type: 'offer',
          priority: 'high',
          title: `${offer.badge} on ${offer.name}`,
          message: isOnList
            ? `Matches your active basket — save ~${formatPrice(offer.savingsUsd)} this week (${weekWindow?.dateRangeLabel || weekKey}).`
            : `Matches your restock reminder — save ~${formatPrice(offer.savingsUsd)} this week.`,
          actionType: isOnList ? 'view_deals' : 'add_offer',
          actionLabel: isOnList ? 'View Deals' : 'Add',
          actionPayload: offer,
          timestamp: now,
        });
      }

      if (listAndRestockOffers.length === 0) {
        const topSpotlights = matched.offers.filter((o) => o.isWeeklySpotlight).slice(0, 2);
        for (const offer of topSpotlights) {
          items.push({
            id: `offer:${weekKey}:${offer.productId ?? offer.name}:spotlight`,
            type: 'offer',
            priority: 'medium',
            title: `Weekly Spotlight: ${offer.name} (${offer.badge})`,
            message: `Save ${formatPrice(offer.savingsUsd)} through ${weekWindow?.endDate || 'this week'}.`,
            actionType: 'view_deals',
            actionLabel: 'View Deals',
            actionPayload: offer,
            timestamp: now,
          });
        }
      }
    }

    // 3. Budget alerts
    const budget = this.recommendationEngine?.getBudgetSummary?.();
    if (budget && (budget.status === 'over_budget' || budget.status === 'near_limit')) {
      const isOver = budget.status === 'over_budget';
      items.push({
        id: `budget:${budget.status}:${weekKey}`,
        type: 'budget',
        priority: isOver ? 'high' : 'medium',
        title: isOver ? 'Budget cap exceeded' : 'Approaching budget cap',
        message: isOver
          ? `Estimated spend is over your cap by ${formatPrice(budget.overspendUsd)}.`
          : `Only ${formatPrice(budget.headroomUsd)} remaining under your cap.`,
        actionType: 'view_budget',
        actionLabel: 'View Budget',
        actionPayload: budget,
        timestamp: now,
      });
    }

    const dismissedSet = new Set(this.state.dismissedIds);
    const readSet = new Set(this.state.readIds);
    const priorityRank = { high: 0, medium: 1, low: 2 };

    return items
      .filter((item) => !dismissedSet.has(item.id))
      .map((item) => ({
        ...item,
        read: readSet.has(item.id),
      }))
      .sort((a, b) => {
        if (a.read !== b.read) return a.read ? 1 : -1;
        return (priorityRank[a.priority] ?? 2) - (priorityRank[b.priority] ?? 2);
      });
  }

  getUnreadCount(options = {}) {
    return this.getNotifications(options).filter((n) => !n.read).length;
  }

  markRead(id) {
    this._addId('readIds', id);
    this._saveState();
  }

  markAllRead(options = {}) {
    const items = this.getNotifications(options);
    for (const item of items) {
      this._addId('readIds', item.id);
    }
    this._saveState();
    return items.length;
  }

  dismiss(id) {
    this._addId('dismissedIds', id);
    this._saveState();
  }

  clearAll(options = {}) {
    const items = this.getNotifications(options);
    for (const item of items) {
      this._addId('dismissedIds', item.id);
    }
    this._saveState();
    return items.length;
  }

  isBrowserSupported() {
    return typeof globalThis.Notification !== 'undefined';
  }

  getPermissionStatus() {
    if (!this.isBrowserSupported()) return 'unsupported';
    return globalThis.Notification.permission || 'default';
  }

  isBrowserAlertsEnabled() {
    return Boolean(this.state.browserAlertsEnabled);
  }

  setBrowserAlertsEnabled(enabled) {
    this.state.browserAlertsEnabled = Boolean(enabled);
    this._saveState();
    return this.state.browserAlertsEnabled;
  }

  async requestBrowserPermission() {
    if (!this.isBrowserSupported()) {
      return { supported: false, permission: 'unsupported', enabled: false };
    }
    let permission = this.getPermissionStatus();
    if (permission === 'default' && typeof globalThis.Notification.requestPermission === 'function') {
      permission = await globalThis.Notification.requestPermission();
    }
    const enabled = permission === 'granted';
    this.setBrowserAlertsEnabled(enabled);
    return { supported: true, permission, enabled };
  }

  async dispatchBrowserNotifications(options = {}) {
    if (!this.isBrowserSupported()) return 0;
    if (!this.isBrowserAlertsEnabled()) return 0;
    if (this.getPermissionStatus() !== 'granted') return 0;

    const notifiedSet = new Set(this.state.notifiedIds);
    const candidates = this.getNotifications(options)
      .filter((n) => !n.read && n.priority === 'high' && !notifiedSet.has(n.id))
      .slice(0, 2);

    if (candidates.length === 0) return 0;

    let sent = 0;
    let swReg = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker?.ready) {
        swReg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise((resolve) => setTimeout(() => resolve(null), 500)),
        ]);
      }
    } catch {
      swReg = null;
    }

    for (const notif of candidates) {
      try {
        if (swReg && typeof swReg.showNotification === 'function') {
          await swReg.showNotification(notif.title, {
            body: notif.message,
            icon: '/icons/icon-192.png',
            tag: notif.id,
          });
        } else {
          new globalThis.Notification(notif.title, {
            body: notif.message,
            icon: '/icons/icon-192.png',
            tag: notif.id,
          });
        }
        this._addId('notifiedIds', notif.id);
        sent += 1;
      } catch {
        // Ignore browser notification errors in restricted contexts
      }
    }

    if (sent > 0) {
      this._saveState();
    }
    return sent;
  }
}
