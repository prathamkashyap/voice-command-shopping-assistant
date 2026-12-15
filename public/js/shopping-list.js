const STORAGE_KEY = 'voice_shopping_list';
const UNDO_KEY = 'voice_shopping_undo';

export class ShoppingList {
  constructor(syncManager = null) {
    this.items = [];
    this.lastDeletedItem = null;
    this.syncManager = syncManager;
    this.accountOwner = null;
    this.hasDeviceList = false;
  }

  load() {
    this.items = [];
    this.lastDeletedItem = null;
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        this.items = JSON.parse(stored).filter(item => item && !item.deleted);
      }
      const undoStored = localStorage.getItem(UNDO_KEY);
      if (undoStored) {
        this.lastDeletedItem = JSON.parse(undoStored);
      }
    } catch (e) {
      console.error('Failed to load shopping list:', e);
      this.items = [];
      this.lastDeletedItem = null;
    }
  }

  enterAccount(owner, snapshot) {
    this.hasDeviceList = this.items.length > 0;
    this.accountOwner = owner;
    this.items = snapshot?.items ?? [];
    this.lastDeletedItem = snapshot?.lastDeletedItem ?? null;
  }

  leaveAccount() {
    if (this.accountOwner === null) return false;
    this.accountOwner = null;
    this.hasDeviceList = false;
    this.load();
    return true;
  }

  saveLocal() {
    if (this.accountOwner !== null) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.items));
    } catch (e) {
      console.error('Failed to save shopping list:', e);
    }
  }

  save(changedItems, deletedItemIds = [], undoChanged = false) {
    if (this.accountOwner === null) {
      this.saveLocal();
      if (undoChanged) this.saveUndo();
    }
    this.syncToFirestore(changedItems, deletedItemIds, undoChanged);
  }

  saveUndo() {
    try {
      if (this.lastDeletedItem) {
        localStorage.setItem(UNDO_KEY, JSON.stringify(this.lastDeletedItem));
      } else {
        localStorage.removeItem(UNDO_KEY);
      }
    } catch (e) {
      console.error('Failed to save undo state:', e);
    }
  }

  async syncToFirestore(changedItems, deletedItemIds, undoChanged) {
    if (this.accountOwner !== null && this.syncManager?.isEnabled() &&
        this.syncManager.getUserId() === this.accountOwner) {
      try {
        await this.syncManager.syncItems(changedItems, deletedItemIds, undoChanged);
      } catch (e) {
        console.warn('Firestore sync failed:', e);
      }
    }
  }

  // Generate a client-side timestamp for local mutations
  // This is used for LWW conflict resolution before server timestamps resolve
  _now() {
    return Date.now();
  }

  // Ensure item has a client-side updatedAt timestamp
  _ensureUpdatedAt(item) {
    if (!item.updatedAt) {
      item.updatedAt = this._now();
    }
    return item;
  }

  add(item) {
    const existing = this.items.find(i => 
      i.name.toLowerCase() === item.name.toLowerCase() && 
      i.unit === item.unit
    );
    
    if (existing) {
      existing.quantity += item.quantity;
      existing.updatedAt = this._now();
    } else {
      this._ensureUpdatedAt(item);
      this.items.push(item);
    }
    
    this.save([existing ?? item]);
  }

  remove(id) {
    const index = this.items.findIndex(i => i.id === id);
    if (index !== -1) {
      // Store the deleted item for undo with a fresh timestamp
      const deletedItem = { ...this.items[index], deletedAt: this._now() };
      this.lastDeletedItem = deletedItem;
      // Remove from local array (UI disappears immediately)
      this.items = this.items.filter(i => i.id !== id);
      this.save([], [id], true);
    }
  }

  undo() {
    if (!this.lastDeletedItem) {
      return false;
    }
    
    // Check if an item with the same name+unit already exists (e.g., re-added)
    const existing = this.items.find(i => 
      i.name.toLowerCase() === this.lastDeletedItem.name.toLowerCase() && 
      i.unit === this.lastDeletedItem.unit
    );
    
    let restored = existing;
    if (restored) {
      existing.quantity += this.lastDeletedItem.quantity;
      existing.updatedAt = this._now();
    } else {
      // Restore the item (without deletedAt) with a fresh timestamp
      const { deletedAt, ...itemToRestore } = this.lastDeletedItem;
      itemToRestore.updatedAt = this._now();
      this.items.push(itemToRestore);
      restored = itemToRestore;
    }
    
    this.lastDeletedItem = null;
    this.save([restored], [], true);
    return true;
  }

  canUndo() {
    return this.lastDeletedItem !== null;
  }

  update(item) {
    const index = this.items.findIndex(i => i.id === item.id);
    if (index !== -1) {
      // Always update the timestamp when the item is modified
      // unless the caller explicitly passes preserveTimestamp: true
      if (!item.preserveTimestamp) {
        item.updatedAt = this._now();
      }
      this.items[index] = item;
      this.save([item]);
    }
  }

  findByName(name) {
    const query = name.toLowerCase();

    // Prefer an exact match ("milk" -> "Milk") over a fuzzy one so that
    // removing/updating "milk" can't accidentally hit "Almond Milk" just
    // because it happens to sit earlier in the list. Only fall back to
    // substring matching when nothing matches exactly, and among those
    // fuzzy matches prefer the shortest name (the closest match to what
    // was actually said).
    const exact = this.items.find(i => i.name.toLowerCase() === query);
    if (exact) return exact;

    const fuzzyMatches = this.items.filter(i =>
      i.name.toLowerCase().includes(query) || query.includes(i.name.toLowerCase())
    );

    if (fuzzyMatches.length === 0) return undefined;

    return fuzzyMatches.reduce((closest, candidate) =>
      candidate.name.length < closest.name.length ? candidate : closest
    );
  }

  clear() {
    // Capture all current item IDs for proper deletion sync
    const itemIdsToDelete = this.items.map(item => item.id);
    this.items = [];
    this.save([], itemIdsToDelete);
    // Return the IDs so callers can report or test the deletion scope
    return itemIdsToDelete;
  }

  clearCompleted() {
    const completedIds = this.items.filter(item => item.completed).map(item => item.id);
    if (completedIds.length === 0) return [];

    const ids = new Set(completedIds);
    this.items = this.items.filter(item => !ids.has(item.id));
    this.save([], completedIds);
    return completedIds;
  }

  toggleCompleted(id) {
    const item = this.items.find(i => i.id === id);
    if (item) {
      item.completed = !item.completed;
      item.updatedAt = this._now();
      this.save([item]);
      return item;
    }
    return null;
  }

  incrementQuantity(id, delta = 1) {
    const item = this.items.find(i => i.id === id);
    if (!item) return null;

    const newQty = (item.quantity || 1) + delta;
    if (newQty <= 0) {
      this.remove(id);
      return null;
    }

    item.quantity = Number((newQty).toFixed(2));
    item.updatedAt = this._now();
    this.save([item]);
    return item;
  }

  getEstimatedTotal(productCatalog) {
    if (!productCatalog || !productCatalog.products) return 0;
    let total = 0;
    for (const item of this.items) {
      if (typeof productCatalog.estimateItemPrice === 'function') {
        const estimated = productCatalog.estimateItemPrice(item);
        if (typeof estimated === 'number') {
          total += estimated;
        }
      } else {
        const product = item.productId
          ? productCatalog.getById(item.productId)
          : productCatalog.findBestMatch(item.name);
        if (product && typeof product.price === 'number') {
          total += product.price * (item.quantity || 1);
        }
      }
    }
    return Number(total.toFixed(6));
  }

  _sanitizeCsvCell(value) {
    const str = String(value ?? '');
    const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  buildReceiptData({
    productCatalog = null,
    recommendationEngine = null,
    currency = 'USD',
    region = 'US',
    formatPrice = null,
    now = new Date()
  } = {}) {
    const allItems = this.getAll();
    const fmt = typeof formatPrice === 'function'
      ? formatPrice
      : (usd) => `$${(Number(usd) || 0).toFixed(2)}`;

    let estimatedTotalUsd = 0;
    let completedTotalUsd = 0;
    let remainingTotalUsd = 0;
    let unpricedCount = 0;

    const receiptItems = allItems.map((item) => {
      let lineTotalUsd = null;
      let isSampleUsdFallback = false;
      if (productCatalog) {
        const matched = item.productId
          ? productCatalog.getById?.(item.productId)
          : productCatalog.findBestMatch?.(item.name);
        if (typeof productCatalog.estimateItemPrice === 'function') {
          lineTotalUsd = productCatalog.estimateItemPrice(item, matched);
        } else if (matched && typeof matched.price === 'number') {
          lineTotalUsd = matched.price * (item.quantity || 1);
        }
        if (matched && typeof productCatalog.getRegionalOffer === 'function') {
          const offer = productCatalog.getRegionalOffer(matched, region);
          isSampleUsdFallback = Boolean(offer?.isSampleUsdFallback);
        }
      }

      const hasPrice = typeof lineTotalUsd === 'number' && Number.isFinite(lineTotalUsd);
      if (hasPrice) {
        estimatedTotalUsd += lineTotalUsd;
        if (item.completed) completedTotalUsd += lineTotalUsd;
        else remainingTotalUsd += lineTotalUsd;
      } else {
        unpricedCount += 1;
      }

      return {
        id: item.id,
        name: item.name,
        category: item.category || 'Other',
        quantity: item.quantity ?? 1,
        unit: item.unit || '',
        completed: Boolean(item.completed),
        productId: item.productId ?? '',
        lineTotalUsd: hasPrice ? Number(lineTotalUsd.toFixed(6)) : null,
        formattedPrice: hasPrice ? fmt(lineTotalUsd) : null,
        isUnpriced: !hasPrice,
        isSampleUsdFallback
      };
    });

    const summary = recommendationEngine?.getBudgetSummary?.() || null;
    const budgetCapUsd = summary?.rawBudgetCapUsd ?? null;
    const budgetStatus = summary?.status ?? 'no_cap';
    let formattedBudgetDelta = null;
    if (budgetCapUsd !== null && Number.isFinite(budgetCapUsd) && budgetCapUsd > 0) {
      if (budgetStatus === 'over_budget') {
        formattedBudgetDelta = fmt(summary.overspendUsd);
      } else {
        formattedBudgetDelta = fmt(summary.headroomUsd);
      }
    }

    const completedCount = receiptItems.filter(i => i.completed).length;
    return {
      generatedAt: now.toISOString(),
      dateLabel: now.toLocaleString(),
      region,
      currency,
      items: receiptItems,
      totalItems: receiptItems.length,
      completedCount,
      remainingCount: receiptItems.length - completedCount,
      estimatedTotalUsd: Number(estimatedTotalUsd.toFixed(6)),
      formattedEstimatedTotal: fmt(estimatedTotalUsd),
      completedTotalUsd: Number(completedTotalUsd.toFixed(6)),
      formattedCompletedTotal: fmt(completedTotalUsd),
      remainingTotalUsd: Number(remainingTotalUsd.toFixed(6)),
      formattedRemainingTotal: fmt(remainingTotalUsd),
      unpricedCount,
      budgetCapUsd,
      formattedBudgetCap: budgetCapUsd !== null ? fmt(budgetCapUsd) : null,
      budgetStatus,
      formattedBudgetDelta
    };
  }

  exportAsCSV(options = {}) {
    if (this.items.length === 0) return '';
    const includePricing = Boolean(options?.productCatalog);
    if (!includePricing) {
      const rows = [['Name', 'Category', 'Quantity', 'Unit', 'Completed', 'Product ID'].join(',')];
      for (const item of this.getAll()) {
        rows.push([
          this._sanitizeCsvCell(item.name),
          this._sanitizeCsvCell(item.category),
          item.quantity ?? '',
          this._sanitizeCsvCell(item.unit),
          item.completed ? 'yes' : 'no',
          this._sanitizeCsvCell(item.productId ?? '').replace(/^"|"$/g, '') === '' ? '' : (typeof item.productId === 'number' ? item.productId : this._sanitizeCsvCell(item.productId))
        ].join(','));
      }
      return rows.join('\n');
    }

    const receipt = this.buildReceiptData(options);
    const rows = [['Name', 'Category', 'Quantity', 'Unit', 'Completed', 'Product ID', 'Estimated Price', 'Currency'].join(',')];
    for (const item of receipt.items) {
      rows.push([
        this._sanitizeCsvCell(item.name),
        this._sanitizeCsvCell(item.category),
        item.quantity ?? '',
        this._sanitizeCsvCell(item.unit),
        item.completed ? 'yes' : 'no',
        item.productId === '' ? '' : (typeof item.productId === 'number' ? item.productId : this._sanitizeCsvCell(item.productId)),
        this._sanitizeCsvCell(item.formattedPrice ?? ''),
        this._sanitizeCsvCell(receipt.currency)
      ].join(','));
    }
    return rows.join('\n');
  }

  exportAsText(options = {}) {
    if (this.items.length === 0) return 'Shopping list is empty.';
    const hasPricing = Boolean(options?.productCatalog);
    if (!hasPricing) {
      const dateStr = new Date().toLocaleDateString();
      let text = `Shopping List (${dateStr})\n`;
      text += `Total items: ${this.items.length}\n\n`;

      const grouped = this.groupedByCategory;
      for (const [category, items] of Object.entries(grouped)) {
        text += `[${category.toUpperCase()}]\n`;
        for (const item of items) {
          const mark = item.completed ? '[x] ' : '- ';
          const unit = item.unit ? ` ${item.unit}` : '';
          text += `${mark}${item.name} - ${item.quantity}${unit}\n`;
        }
        text += '\n';
      }
      return text.trim();
    }

    const receipt = this.buildReceiptData(options);
    let text = `Shopping Receipt (${receipt.dateLabel})\n`;
    text += `Region: ${receipt.region} • Currency: ${receipt.currency}\n`;
    text += `Items: ${receipt.totalItems} (${receipt.completedCount} completed)\n\n`;

    const grouped = {};
    for (const item of receipt.items) {
      if (!grouped[item.category]) grouped[item.category] = [];
      grouped[item.category].push(item);
    }
    for (const [category, items] of Object.entries(grouped)) {
      text += `[${category.toUpperCase()}]\n`;
      for (const item of items) {
        const mark = item.completed ? '[x] ' : '- ';
        const unit = item.unit ? ` ${item.unit}` : '';
        const pricePart = item.formattedPrice ? ` (${item.formattedPrice})` : '';
        text += `${mark}${item.name} - ${item.quantity}${unit}${pricePart}\n`;
      }
      text += '\n';
    }

    text += `---\n`;
    text += `Estimated Total: ${receipt.formattedEstimatedTotal}\n`;
    if (receipt.formattedBudgetCap) {
      const statusText = receipt.budgetStatus === 'over_budget'
        ? `Over by ${receipt.formattedBudgetDelta}`
        : `${receipt.formattedBudgetDelta} remaining`;
      text += `Budget Cap: ${receipt.formattedBudgetCap} (${statusText})\n`;
    }
    if (receipt.unpricedCount > 0) {
      text += `Note: Excludes ${receipt.unpricedCount} unpriced item${receipt.unpricedCount === 1 ? '' : 's'}.\n`;
    }
    return text.trim();
  }

  exportAsMarkdown(options = {}) {
    if (this.items.length === 0) return '_Shopping list is empty._';
    const hasPricing = Boolean(options?.productCatalog);
    if (!hasPricing) {
      const dateStr = new Date().toLocaleDateString();
      let md = `### Shopping List - ${dateStr}\n\n`;

      const grouped = this.groupedByCategory;
      for (const [category, items] of Object.entries(grouped)) {
        md += `#### ${category}\n`;
        for (const item of items) {
          const check = item.completed ? '[x]' : '[ ]';
          const unit = item.unit ? ` ${item.unit}` : '';
          md += `- ${check} **${item.name}** (${item.quantity}${unit})\n`;
        }
        md += '\n';
      }
      return md.trim();
    }

    const receipt = this.buildReceiptData(options);
    let md = `### Shopping Receipt — ${receipt.dateLabel}\n\n`;
    md += `_Region: ${receipt.region} • Currency: ${receipt.currency}_\n\n`;

    const grouped = {};
    for (const item of receipt.items) {
      if (!grouped[item.category]) grouped[item.category] = [];
      grouped[item.category].push(item);
    }
    for (const [category, items] of Object.entries(grouped)) {
      md += `#### ${category}\n`;
      for (const item of items) {
        const check = item.completed ? '[x]' : '[ ]';
        const unit = item.unit ? ` ${item.unit}` : '';
        const pricePart = item.formattedPrice ? ` — ${item.formattedPrice}` : '';
        md += `- ${check} **${item.name}** (${item.quantity}${unit})${pricePart}\n`;
      }
      md += '\n';
    }

    md += `**Estimated Total:** ${receipt.formattedEstimatedTotal}`;
    if (receipt.formattedBudgetCap) {
      const statusText = receipt.budgetStatus === 'over_budget'
        ? `Over by ${receipt.formattedBudgetDelta}`
        : `${receipt.formattedBudgetDelta} remaining`;
      md += `  \n**Budget Cap:** ${receipt.formattedBudgetCap} (${statusText})`;
    }
    if (receipt.unpricedCount > 0) {
      md += `  \n_Excludes ${receipt.unpricedCount} unpriced item${receipt.unpricedCount === 1 ? '' : 's'}._`;
    }
    return md.trim();
  }

  getAll() {
    return this.items.filter(item => !item.deleted).sort((a, b) => {
      // Uncompleted items first, then by category, then by name
      if (Boolean(a.completed) !== Boolean(b.completed)) {
        return a.completed ? 1 : -1;
      }
      return a.category.localeCompare(b.category) || a.name.localeCompare(b.name);
    });
  }

  get groupedByCategory() {
    const grouped = {};
    for (const item of this.getAll()) {
      if (!grouped[item.category]) grouped[item.category] = [];
      grouped[item.category].push(item);
    }
    return grouped;
  }

  get totalItems() {
    return this.items.length;
  }

  get completedCount() {
    return this.items.filter(i => i.completed).length;
  }
}
