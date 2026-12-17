import { CURRENCIES, evaluateFxFreshness, formatCurrencyAmount, formatMessage, formatMoney, getCurrencyConfig, getRegionConfig, loadStoredRegion, saveStoredRegion, translate } from './i18n.js';
import { icon } from './icons.js';

export class UI {
  constructor(app) {
    this.app = app;
    this.shoppingListEl = document.getElementById('shoppingList');
    this.emptyStateEl = document.getElementById('emptyState');
    this.listCountEl = document.getElementById('listCount');
    this.replenishmentSectionEl = document.getElementById('replenishmentSection');
    this.replenishmentListEl = document.getElementById('replenishmentList');
    this.suggestionsSectionEl = document.getElementById('suggestionsSection');
    this.suggestionsListEl = document.getElementById('suggestionsList');
    this.comparisonSectionEl = document.getElementById('comparisonSection');
    this.comparisonContentEl = document.getElementById('comparisonContent');
    this.activeComparison = null;
    this.searchResultsSectionEl = document.getElementById('searchResultsSection');
    this.searchResultsEl = document.getElementById('searchResults');
    this.recognizedTextEl = document.getElementById('recognizedText');
    this.micButton = document.getElementById('micButton');
    this.micStatus = document.getElementById('micStatus');
    this.toastContainer = document.getElementById('toastContainer');
    
    // Portfolio elements
    this.budgetTotalEl = document.getElementById('budgetTotal');
    this.budgetCapInputEl = document.getElementById('budgetCapInput');
    this.budgetRemainingEl = document.getElementById('budgetRemaining');
    this.completedProgressEl = document.getElementById('completedProgress');
    this.completedLabelEl = document.getElementById('completedLabel');
    this.diagnosticsPanelEl = document.getElementById('diagnosticsPanel');
    this.archModalEl = document.getElementById('archModal');
    this.exportModalEl = document.getElementById('exportModal');

    this._statusResetTimer = null;
    this.activePage = 'studio';
    this.currentLanguage = localStorage.getItem('voice_shopping_lang') || 'en-US';
    this.currentRegion = loadStoredRegion();
    const storedCurrency = localStorage.getItem('voice_shopping_currency');
    this.currentCurrency = (storedCurrency && CURRENCIES[storedCurrency]) ? storedCurrency : getRegionConfig(this.currentRegion).currency;
    this._fxMeta = null;
    this.catalogSearch = '';
    this.catalogOrganicOnly = false;
    this.catalogDealsOnly = false;
    this.selectedRecipeId = null;
    this.selectedRecipeServings = null;
    this.selectedRecipeIngredientKeys = null;
    this.initTheme();
    this.initBudgetCap();
    this.initModalDismissal();
    this.initLanguageAndCurrency();
    this.initMovableBasket();
  }

  initBudgetCap() {
    if (!this.budgetCapInputEl) return;
    this.syncBudgetCapInput();
    this.budgetCapInputEl.addEventListener('input', () => {
      if (this.app?.syncManager?.isReadOnly?.()) {
        this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
        this.syncBudgetCapInput({ force: true });
        return;
      }
      const val = this.budgetCapInputEl.value.trim();
      const engine = this.app?.recommendationEngine;
      if (!val) {
        engine?.clearBudgetCap?.();
      } else {
        const numeric = Number(val);
        if (Number.isFinite(numeric) && numeric > 0) {
          try {
            engine?.setBudgetCap?.(numeric, this.currentCurrency, {
              region: this.currentRegion,
              fxMeta: this._fxMeta
            });
          } catch (err) {
            this.showToast(err.message, 'warning');
          }
        } else {
          engine?.clearBudgetCap?.();
        }
      }
      this.syncBudgetOriginNote();
      this.updateCartSummary();
      this.renderSuggestions();
      this.app?.recommendationEngine?.refreshWeeklyPlanDerivedTotals?.({
        lang: this.currentLanguage,
        currency: this.currentCurrency
      });
      this.renderWeeklyPlan();
      this.renderBudgetInsights();
      clearTimeout(this._prefsSyncTimer);
      this._prefsSyncTimer = setTimeout(() => {
        this.app?.syncPreferencesToCloud?.();
      }, 400);
    });
  }

  syncBudgetCapInput({ force = false } = {}) {
    if (!this.budgetCapInputEl) return;
    this.budgetCapInputEl.disabled = Boolean(this.app?.syncManager?.isReadOnly?.());
    if (!force && document.activeElement === this.budgetCapInputEl) return;
    const engine = this.app?.recommendationEngine;
    const cap = engine?.getBudgetCap?.();
    if (!cap) {
      this.budgetCapInputEl.value = '';
      return;
    }
    const converted = engine.getBudgetCapInCurrency?.(this.currentCurrency);
    if (converted === null || !Number.isFinite(converted)) {
      this.budgetCapInputEl.value = '';
      return;
    }
    const cfg = getCurrencyConfig(this.currentCurrency) || CURRENCIES.USD;
    this.budgetCapInputEl.value = cfg.decimals === 0
      ? String(Math.round(converted))
      : converted.toFixed(cfg.decimals);
  }

  initModalDismissal() {
    document.querySelectorAll('.modal-backdrop').forEach(modal => {
      modal.addEventListener('click', (event) => {
        if (event.target === modal) {
          modal.classList.remove('open');
          modal.setAttribute('aria-hidden', 'true');
        }
      });
    });
  }

  initTheme() {
    const savedTheme = localStorage.getItem('voice_shopping_theme') || 
      (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    this.setTheme(savedTheme);
  }

  setTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('voice_shopping_theme', theme);
    const themeBtn = document.getElementById('themeToggle');
    if (themeBtn) {
      themeBtn.setAttribute('title', theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode');
      themeBtn.setAttribute('aria-label', theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode');
      const themeIcon = themeBtn.querySelector('.theme-icon');
      if (themeIcon) {
        themeIcon.innerHTML = theme === 'dark' ? icon('sun') : icon('moon');
      }
    }
  }

  toggleTheme() {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'light';
    const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
    this.setTheme(nextTheme);
  }

  updateTTSToggleUI(enabled) {
    const btn = document.getElementById('ttsToggle');
    if (!btn) return;
    btn.classList.toggle('active', enabled);
    btn.setAttribute('aria-pressed', String(enabled));
    btn.setAttribute('title', enabled ? 'Mute voice feedback' : 'Enable voice feedback');
  }

  render() {
    this.syncBudgetCapInput();
    this.syncBudgetOriginNote();
    this.syncSampleCatalogNote();
    this.updateCurrencyResetButton();
    this.renderShoppingList();
    this.renderReplenishmentReminders();
    this.renderSuggestions();
    this.renderWeeklyPlan();
    if (this.activeComparison) this.renderComparison(this.activeComparison);
    this.renderCatalogPage();
    this.renderBudgetInsights();
    this.renderVoiceCommandFeed(this.app?.voiceCommandHistory || []);
    this.updateCartSummary();
    this.updateNotificationBadge();
  }

  renderShoppingList() {
    const activeEl = document.activeElement;
    const activeRow = typeof activeEl?.closest === 'function' ? activeEl.closest('.list-item') : null;
    const activeItemId = activeRow?.dataset?.id || null;
    const activeControlClass = activeEl?.classList?.contains('qty-btn')
      ? (activeEl.classList.contains('inc') ? '.qty-btn.inc' : '.qty-btn.dec')
      : activeEl?.classList?.contains('item-checkbox') ? '.item-checkbox' : null;

    const deviceListLink = document.getElementById('deviceListLink');
    if (deviceListLink) deviceListLink.hidden = false;
    let items = this.app.shoppingList.getAll();
    const totalCount = this.app.shoppingList.totalItems;
    if (this.listCountEl) {
      this.listCountEl.textContent = totalCount;
    }

    // Apply active category filter
    if (this.app.activeCategory && this.app.activeCategory !== 'All') {
      items = items.filter(i => i.category.toLowerCase() === this.app.activeCategory.toLowerCase());
    }

    // Apply search query filter
    if (this.app.itemSearchQuery) {
      const q = this.app.itemSearchQuery;
      items = items.filter(i => 
        i.name.toLowerCase().includes(q) || 
        i.category.toLowerCase().includes(q)
      );
    }

    if (totalCount === 0) {
      if (this.emptyStateEl) this.emptyStateEl.hidden = false;
      this.shoppingListEl.innerHTML = '';
      if (this.emptyStateEl) this.shoppingListEl.appendChild(this.emptyStateEl);
      this.updateCartSummary();
      return;
    }

    if (items.length === 0) {
      this.shoppingListEl.innerHTML = `
        <div class="empty-state">
          <p class="empty-title">${this.escapeHtml(translate('noMatchingItemsTitle', this.currentLanguage))}</p>
          <p class="empty-subtitle">${this.escapeHtml(translate('noMatchingItemsSubtitle', this.currentLanguage))}</p>
        </div>
      `;
      this.updateCartSummary();
      return;
    }

    if (this.emptyStateEl) this.emptyStateEl.hidden = true;
    this.shoppingListEl.innerHTML = '';

    // Group items by category
    const grouped = new Map();
    for (const item of items) {
      const category = item.category || 'Other';
      if (!grouped.has(category)) grouped.set(category, []);
      grouped.get(category).push(item);
    }

    for (const [category, categoryItems] of grouped) {
      const categoryHeader = document.createElement('div');
      categoryHeader.className = 'category-header';
      categoryHeader.innerHTML = `
        <span>${this.escapeHtml(category)}</span>
        <span class="category-count">${categoryItems.length}</span>
      `;
      this.shoppingListEl.appendChild(categoryHeader);

      for (const item of categoryItems) {
        const el = this.createListItemElement(item);
        this.shoppingListEl.appendChild(el);
      }
    }

    if (activeItemId && activeControlClass) {
      const targetRow = this.shoppingListEl?.querySelector?.(`.list-item[data-id="${activeItemId}"]`);
      targetRow?.querySelector?.(activeControlClass)?.focus?.();
    }
    this.updateCartSummary();
  }

  updateCartSummary() {
    const totalItems = this.app.shoppingList.totalItems;
    const completedCount = this.app.shoppingList.completedCount;
    const summary = this.app.recommendationEngine?.getBudgetSummary?.();
    const estimatedTotal = summary
      ? summary.estimatedTotalUsd
      : this.app.shoppingList.getEstimatedTotal(this.app.productCatalog);

    const cfg = getCurrencyConfig(this.currentCurrency) || CURRENCIES.USD;

    if (this.budgetTotalEl) {
      this.budgetTotalEl.textContent = this.formatPrice(estimatedTotal);
    }

    if (this.budgetRemainingEl) {
      this.budgetRemainingEl.classList.remove('is-warning', 'is-over');
      const capUsd = summary?.rawBudgetCapUsd ?? null;
      const overByLabel = translate('overByLabel', this.currentLanguage);
      const remainingLabel = translate('remainingLabel', this.currentLanguage);
      if (capUsd !== null && Number.isFinite(capUsd) && capUsd > 0) {
        if (summary.status === 'over_budget') {
          this.budgetRemainingEl.textContent = `${overByLabel} ${this.formatPrice(summary.overspendUsd)}`;
          this.budgetRemainingEl.classList.add('is-over');
        } else {
          this.budgetRemainingEl.textContent = `${this.formatPrice(summary.headroomUsd)} ${remainingLabel}`;
          if (summary.status === 'near_limit') {
            this.budgetRemainingEl.classList.add('is-warning');
          }
        }
      } else {
        const rawCap = this.budgetCapInputEl ? parseFloat(this.budgetCapInputEl.value) : NaN;
        if (Number.isFinite(rawCap) && rawCap > 0) {
          const convertedTotal = estimatedTotal * cfg.rate;
          const diff = rawCap - convertedTotal;
          if (diff < 0) {
            this.budgetRemainingEl.textContent = `${overByLabel} ${cfg.symbol}${Math.abs(diff).toFixed(cfg.decimals)}`;
            this.budgetRemainingEl.classList.add('is-over');
          } else {
            this.budgetRemainingEl.textContent = `${cfg.symbol}${diff.toFixed(cfg.decimals)} ${remainingLabel}`;
            if (diff <= rawCap * 0.15) {
              this.budgetRemainingEl.classList.add('is-warning');
            }
          }
        } else {
          this.budgetRemainingEl.textContent = translate('noCapSet', this.currentLanguage);
        }
      }
    }

    const unpricedNoteEl = document.getElementById('budgetUnpricedNote');
    if (unpricedNoteEl) {
      if (summary && summary.unpricedItemCount > 0) {
        const preview = summary.unpricedItemNames.slice(0, 3).join(', ');
        const extra = summary.unpricedItemCount > 3 ? ', …' : '';
        unpricedNoteEl.hidden = false;
        unpricedNoteEl.textContent = `Estimate excludes ${summary.unpricedItemCount} unpriced item${summary.unpricedItemCount === 1 ? '' : 's'} (${preview}${extra}) — not counted as free.`;
      } else {
        unpricedNoteEl.hidden = true;
        unpricedNoteEl.textContent = '';
      }
    }

    if (this.completedLabelEl) {
      const completedText = translate('itemsCompletedLabel', this.currentLanguage);
      this.completedLabelEl.textContent = `${completedCount} / ${totalItems} ${completedText}`;
    }

    if (this.completedProgressEl) {
      const percentage = totalItems > 0 ? (completedCount / totalItems) * 100 : 0;
      this.completedProgressEl.style.width = `${percentage}%`;
    }

    const clearCompletedBtn = document.getElementById('clearCompleted');
    if (clearCompletedBtn) {
      clearCompletedBtn.disabled = completedCount === 0;
      const baseLabel = translate('clearDone', this.currentLanguage);
      clearCompletedBtn.textContent = completedCount > 0 ? `${baseLabel} (${completedCount})` : baseLabel;
    }

    this.renderDashboard();
    this.renderMovableBasket();
    this.updateNotificationBadge();
  }

  createListItemElement(item) {
    const div = document.createElement('div');
    div.className = `list-item ${item.completed ? 'completed' : ''}`;
    div.dataset.id = item.id;

    const matchedProduct = item.productId 
      ? this.app.productCatalog.getById(item.productId) 
      : this.app.productCatalog.findBestMatch(item.name);
    const estimatedUsd = typeof this.app.productCatalog.estimateItemPrice === 'function'
      ? this.app.productCatalog.estimateItemPrice(item, matchedProduct)
      : (matchedProduct && typeof matchedProduct.price === 'number' ? matchedProduct.price * item.quantity : null);
    const priceText = typeof estimatedUsd === 'number' ? this.formatPrice(estimatedUsd) : '';

    div.innerHTML = `
      <label class="item-checkbox-wrap">
        <input type="checkbox" class="item-checkbox">
        <span class="checkbox-custom"></span>
      </label>
      
      <div class="item-info">
        <span class="item-name"></span>
        <div class="item-meta">
          <span class="item-category"></span>
          <span class="item-price-tag" hidden></span>
        </div>
      </div>

      <div class="item-qty-stepper">
        <button class="qty-btn dec" aria-label="Decrease quantity" title="Decrease">${icon('minus', 'ui-icon--sm')}</button>
        <span class="item-qty"><span class="item-unit"></span></span>
        <button class="qty-btn inc" aria-label="Increase quantity" title="Increase">${icon('plus', 'ui-icon--sm')}</button>
      </div>

      <div class="item-actions">
        <button class="icon-btn delete" title="Remove">
          ${icon('trash', 'ui-icon--sm')}
        </button>
      </div>
    `;

    div.querySelector('.item-name').textContent = item.name;
    div.querySelector('.item-category').textContent = item.category;
    const price = div.querySelector('.item-price-tag');
    price.textContent = priceText;
    price.hidden = !priceText;
    div.querySelector('.item-qty').prepend(String(item.quantity));
    div.querySelector('.item-unit').textContent = item.unit;
    div.querySelector('.icon-btn.delete').setAttribute('aria-label', `Remove ${item.name}`);

    const checkbox = div.querySelector('.item-checkbox');
    checkbox.checked = Boolean(item.completed);
    checkbox.setAttribute('aria-label', `Mark ${item.name} as completed`);
    checkbox.addEventListener('change', () => {
      this.app.toggleItemCompleted(item.id);
    });

    // Quantity decrement
    div.querySelector('.qty-btn.dec').addEventListener('click', () => {
      this.app.adjustQuantity(item.id, -1);
    });

    // Quantity increment
    div.querySelector('.qty-btn.inc').addEventListener('click', () => {
      this.app.adjustQuantity(item.id, 1);
    });

    // Delete item with undo
    div.querySelector('.icon-btn.delete').addEventListener('click', () => {
      if (this.app?.syncManager?.isReadOnly?.()) {
        this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
        return;
      }
      const deletedItem = { ...item };
      this.app.shoppingList.remove(item.id);
      this.renderShoppingList();
      this.app.updateSuggestions();
      this.showToast(`Removed ${item.name}`, 'success', () => {
        this.app.shoppingList.undo();
        this.renderShoppingList();
        this.app.updateSuggestions();
        this.showToast(`Restored ${deletedItem.name}`, 'info');
      });
    });

    return div;
  }

  renderReplenishmentReminders(reminders = this.app.recommendationEngine?.getReplenishmentReminders?.() || []) {
    if (!this.replenishmentSectionEl || !this.replenishmentListEl) return;

    if (!reminders || reminders.length === 0) {
      this.replenishmentSectionEl.hidden = true;
      this.replenishmentListEl.innerHTML = '';
      return;
    }

    this.replenishmentSectionEl.hidden = false;
    this.replenishmentListEl.innerHTML = '';

    for (const reminder of reminders) {
      const div = document.createElement('div');
      div.className = `replenishment-item replenishment-item--${reminder.dueStatus}`;
      div.dataset.productKey = reminder.productKey;

      const isOverdue = reminder.dueStatus === 'overdue';
      const statusLabel = translate(isOverdue ? 'overdueBadge' : 'dueSoonBadge', this.currentLanguage);
      const confidenceLabel = translate(reminder.confidence === 'high' ? 'highConfidenceBadge' : 'mediumConfidenceBadge', this.currentLanguage);
      const addLabel = translate('addToListBtn', this.currentLanguage);
      const snoozeLabel = translate('snoozeBtn', this.currentLanguage);
      const dismissLabel = translate('dismissBtn', this.currentLanguage);

      div.innerHTML = `
        <div class="replenishment-info">
          <div class="replenishment-name">${this.escapeHtml(reminder.name)}</div>
          <div class="replenishment-meta">
            <span class="replenishment-badge replenishment-badge--${this.escapeHtml(reminder.dueStatus)}">${this.escapeHtml(statusLabel)}</span>
            <span class="replenishment-confidence">${this.escapeHtml(confidenceLabel)}</span>
            <span class="replenishment-reason">${this.escapeHtml(reminder.reason)}</span>
          </div>
        </div>
        <div class="replenishment-actions">
          <button type="button" class="btn btn-primary btn-sm replenishment-add-btn" aria-label="${this.escapeHtml(addLabel)}: ${this.escapeHtml(reminder.name)}">${icon('plus', 'ui-icon--sm')}<span>${this.escapeHtml(addLabel)}</span></button>
          <button type="button" class="btn btn-secondary btn-sm replenishment-snooze-btn" aria-label="${this.escapeHtml(snoozeLabel)}: ${this.escapeHtml(reminder.name)}">${this.escapeHtml(snoozeLabel)}</button>
          <button type="button" class="btn btn-ghost btn-sm replenishment-dismiss-btn" aria-label="${this.escapeHtml(dismissLabel)}: ${this.escapeHtml(reminder.name)}">${this.escapeHtml(dismissLabel)}</button>
        </div>
      `;

      div.querySelector('.replenishment-add-btn')?.addEventListener('click', () => {
        this.app.addReminderItem(reminder);
      });
      div.querySelector('.replenishment-snooze-btn')?.addEventListener('click', () => {
        this.app.snoozeReminderItem(reminder);
      });
      div.querySelector('.replenishment-dismiss-btn')?.addEventListener('click', () => {
        this.app.dismissReminderItem(reminder);
      });

      this.replenishmentListEl.appendChild(div);
    }
  }

  renderSuggestions(suggestions = null) {
    if (!this.suggestionsSectionEl || !this.suggestionsListEl) return;

    const briefingEl = document.getElementById('assistantBriefing');
    const briefing = this.app.recommendationEngine?.getAssistantBriefing?.({
      lang: this.currentLanguage,
      currency: this.currentCurrency
    });
    const items = Array.isArray(suggestions)
      ? suggestions
      : (briefing?.recommendations || this.app.recommendationEngine.getSuggestions());

    if (items.length === 0) {
      this.suggestionsSectionEl.hidden = true;
      if (briefingEl) {
        briefingEl.hidden = true;
        briefingEl.textContent = '';
      }
      return;
    }

    this.suggestionsSectionEl.hidden = false;
    if (briefingEl) {
      if (briefing?.summaryText) {
        briefingEl.hidden = false;
        briefingEl.textContent = briefing.summaryText;
      } else {
        briefingEl.hidden = true;
        briefingEl.textContent = '';
      }
    }
    this.suggestionsListEl.innerHTML = '';

    for (const suggestion of items) {
      const div = document.createElement('div');
      div.className = `suggestion-item suggestion-item--${suggestion.type}`;

      const typeLabels = {
        history: translate('signalHistory', this.currentLanguage),
        complementary: translate('signalCooccurrence', this.currentLanguage),
        seasonal: translate('signalSeasonal', this.currentLanguage),
        substitute: translate('signalSubstitute', this.currentLanguage),
        budget_swap: translate('signalBudgetSwap', this.currentLanguage),
        replenishment: translate('signalReplenishment', this.currentLanguage),
        deal: translate('signalDeal', this.currentLanguage),
      };
      const isSwap = suggestion.type === 'budget_swap' && suggestion.metadata?.swap;
      const signalTags = Array.isArray(suggestion.signalLabels) && suggestion.signalLabels.length > 0
        ? suggestion.signalLabels.map((label, idx) => {
            const sigType = suggestion.signals?.[idx] || suggestion.type;
            return `<span class="suggestion-badge suggestion-badge--${this.escapeHtml(sigType)}">${this.escapeHtml(label)}</span>`;
          }).join('')
        : `<span class="suggestion-badge">${this.escapeHtml(typeLabels[suggestion.type] || 'Suggestion')}</span>`;

      const budgetNoteHtml = suggestion.budgetNote
        ? `<span class="suggestion-budget-note suggestion-budget-note--${this.escapeHtml(suggestion.budgetFit || 'fits')}">${this.escapeHtml(suggestion.budgetNote)}</span>`
        : '';

      const actionLabel = translate(isSwap ? 'swapBtn' : 'addBtn', this.currentLanguage);
      const dismissLabel = translate('dismissBtn', this.currentLanguage);

      div.innerHTML = `
        <div class="suggestion-info">
          <div class="suggestion-name">${this.escapeHtml(suggestion.product.name)}</div>
          <div class="suggestion-meta">
            <span class="suggestion-signals">${signalTags}</span>
            <span class="suggestion-reason">${this.escapeHtml(suggestion.reason)}</span>
            ${budgetNoteHtml}
          </div>
        </div>
        <div class="suggestion-side">
          <span class="suggestion-price">${this.escapeHtml(this.formatCatalogPrice(suggestion.product))}</span>
          <div class="suggestion-actions">
            <button type="button" class="btn btn-primary btn-sm suggestion-action-btn">${icon('plus', 'ui-icon--sm')}<span>${this.escapeHtml(actionLabel)}</span></button>
            <button type="button" class="btn btn-ghost btn-sm suggestion-dismiss-btn" aria-label="${this.escapeHtml(dismissLabel)}: ${this.escapeHtml(suggestion.product.name)}">${this.escapeHtml(dismissLabel)}</button>
          </div>
        </div>
      `;

      div.querySelector('.suggestion-action-btn')?.addEventListener('click', () => {
        if (this.app?.syncManager?.isReadOnly?.()) {
          this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
          return;
        }
        if (isSwap) {
          this.app.applyBudgetSwap?.(suggestion.metadata.swap);
          return;
        }
        const newItem = {
          id: crypto.randomUUID(),
          name: suggestion.product.name,
          category: suggestion.product.category,
          quantity: 1,
          unit: this.app.productCatalog?.getDefaultSize?.(suggestion.product) || suggestion.product.size,
          productId: suggestion.product.id,
          completed: false
        };
        this.app.shoppingList.add(newItem);
        this.renderShoppingList();
        this.renderSuggestions();
        this.renderBudgetInsights();
        this.showToast(`Added ${suggestion.product.name}`, 'success');
        this.app.speak(`Added ${suggestion.product.name}`);
      });

      div.querySelector('.suggestion-dismiss-btn')?.addEventListener('click', () => {
        this.app.dismissSuggestionItem?.(suggestion);
      });

      this.suggestionsListEl.appendChild(div);
    }
  }

  showSearchResults(results, filters) {
    if (!this.searchResultsSectionEl || !this.searchResultsEl) return;
    
    this.searchResultsSectionEl.hidden = false;
    this.searchResultsEl.innerHTML = '';

    if (results.length === 0) {
      this.searchResultsEl.innerHTML = '<p class="no-results">No products found matching your search.</p>';
      return;
    }

    for (const product of results) {
      const displayBrand = this.app.productCatalog?.getEffectiveBrand?.(product) || product.brand;
      const displaySize = this.app.productCatalog?.getDefaultSize?.(product) || product.size;
      const div = document.createElement('div');
      div.className = 'product-card';
      
      div.innerHTML = `
        <div class="product-info">
          <div class="product-name">${this.escapeHtml(product.name)}</div>
          <div class="product-meta">
            <span>${this.escapeHtml(displayBrand)}</span>
            <span class="product-meta-dot" aria-hidden="true"></span>
            <span>${this.escapeHtml(displaySize)}</span>
            <span class="product-meta-dot" aria-hidden="true"></span>
            <span>${this.escapeHtml(product.category)}</span>
          </div>
        </div>
        <div class="suggestion-side">
          <span class="product-price"></span>
          <button class="btn btn-primary btn-sm">${icon('plus', 'ui-icon--sm')}<span>${this.escapeHtml(translate('addBtn', this.currentLanguage))}</span></button>
        </div>
      `;

      div.querySelector('.product-price').textContent = this.formatCatalogPrice(product);
      div.querySelector('button').addEventListener('click', () => {
        if (this.app?.syncManager?.isReadOnly?.()) {
          this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
          return;
        }
        const newItem = {
          id: crypto.randomUUID(),
          name: product.name,
          category: product.category,
          quantity: 1,
          unit: displaySize,
          productId: product.id,
          completed: false
        };
        this.app.shoppingList.add(newItem);
        this.renderShoppingList();
        this.app.updateSuggestions();
        this.hideSearchResults();
        this.showToast(`Added ${product.name}`, 'success');
        this.app.speak(`Added ${product.name}`);
      });

      this.searchResultsEl.appendChild(div);
    }

    this.searchResultsEl.scrollIntoView({ behavior: 'smooth' });
  }

  hideSearchResults() {
    if (this.searchResultsSectionEl) {
      this.searchResultsSectionEl.hidden = true;
    }
  }

  renderComparison(comparison = this.activeComparison) {
    if (!this.comparisonSectionEl || !this.comparisonContentEl) return;
    if (!comparison) {
      this.hideComparison();
      return;
    }

    this.activeComparison = comparison;
    this.comparisonSectionEl.hidden = false;
    this.comparisonContentEl.innerHTML = '';

    if (comparison.status !== 'ok') {
      const notice = document.createElement('div');
      notice.className = 'comparison-notice';
      notice.textContent = comparison.message || 'Could not complete product comparison.';
      this.comparisonContentEl.appendChild(notice);
      return;
    }

    const summaryEl = document.createElement('div');
    summaryEl.className = 'comparison-summary';
    const summaryParts = [];
    if (comparison.mode === 'pair' && comparison.items?.length === 2) {
      const [a, b] = comparison.items;
      const { packComparison, unitComparison } = comparison;
      if (unitComparison?.comparable) {
        if (unitComparison.isTie) {
          summaryParts.push(`${a.name} and ${b.name} have the same unit price (${this.formatPrice(a.unitPriceUsd)} / ${unitComparison.unitLabel}).`);
        } else {
          const cheaper = unitComparison.cheaperProductId === a.id ? a : b;
          const pricier = unitComparison.cheaperProductId === a.id ? b : a;
          summaryParts.push(`${cheaper.name} is ${unitComparison.savingsPct}% cheaper per ${unitComparison.unitLabel} (${this.formatPrice(cheaper.unitPriceUsd)}/${unitComparison.unitLabel} vs ${this.formatPrice(pricier.unitPriceUsd)}/${unitComparison.unitLabel}).`);
        }
      } else if (packComparison?.comparable) {
        if (packComparison.isTie) {
          summaryParts.push(`${a.name} and ${b.name} have the same pack price (${this.formatPrice(a.priceUsd)}).`);
        } else {
          const cheaper = packComparison.cheaperProductId === a.id ? a : b;
          const pricier = packComparison.cheaperProductId === a.id ? b : a;
          summaryParts.push(`${cheaper.name} has a ${packComparison.savingsPct}% lower pack price (${this.formatPrice(cheaper.priceUsd)} vs ${this.formatPrice(pricier.priceUsd)}, saving ${this.formatPrice(packComparison.savingsUsd)}).`);
        }
        if (unitComparison?.reason) {
          summaryParts.push(unitComparison.reason);
        }
      } else {
        summaryParts.push(comparison.summary || `Comparing ${a.name} and ${b.name}.`);
      }
    } else {
      summaryParts.push(comparison.summary || 'Product comparison');
    }
    summaryEl.textContent = summaryParts.join(' ');
    this.comparisonContentEl.appendChild(summaryEl);

    const currentItems = this.app?.shoppingList?.getAll?.() || [];
    const grid = document.createElement('div');
    grid.className = 'comparison-grid';

    for (const item of comparison.items || []) {
      const isOnList = currentItems.some(li =>
        (item.id != null && li.productId != null && String(li.productId) === String(item.id)) ||
        String(li.name || '').toLowerCase().trim() === String(item.name || '').toLowerCase().trim()
      );
      const isCheapestUnit = Boolean(comparison.unitComparison?.comparable && !comparison.unitComparison.isTie && comparison.unitComparison.cheaperProductId === item.id);
      const isCheapestPack = Boolean(comparison.packComparison?.comparable && !comparison.packComparison.isTie && comparison.packComparison.cheaperProductId === item.id);

      const card = document.createElement('div');
      card.className = 'comparison-card';
      card.dataset.productId = String(item.id ?? '');

      const badges = [];
      if (isCheapestUnit) {
        badges.push(`<span class="comparison-badge comparison-badge--value">${this.escapeHtml(translate('lowestUnitPrice', this.currentLanguage))}</span>`);
      } else if (isCheapestPack && !comparison.unitComparison?.comparable) {
        badges.push(`<span class="comparison-badge comparison-badge--value">${this.escapeHtml(translate('lowestPackPrice', this.currentLanguage))}</span>`);
      }
      if (item.isOrganic) {
        badges.push('<span class="comparison-badge comparison-badge--organic">Organic</span>');
      }
      if (item.deal?.badge) {
        badges.push(`<span class="comparison-badge comparison-badge--deal">${this.escapeHtml(item.deal.badge)}</span>`);
      }

      const priceHtml = item.priceUsd !== null
        ? `<span class="comparison-pack-price">${this.escapeHtml(this.formatPrice(item.priceUsd))}</span>`
        : `<span class="comparison-pack-price">${this.escapeHtml(translate('priceUnavailable', this.currentLanguage))}</span>`;
      const unitHtml = item.unitPriceUsd !== null && item.unitLabel
        ? `<span class="comparison-unit-price">${this.escapeHtml(this.formatPrice(item.unitPriceUsd))} / ${this.escapeHtml(item.unitLabel)}</span>`
        : '';

      const attrRows = [];
      if (item.brand) attrRows.push(`<div><span>Brand</span><strong>${this.escapeHtml(item.brand)}</strong></div>`);
      if (item.category) attrRows.push(`<div><span>Category</span><strong>${this.escapeHtml(item.category)}</strong></div>`);
      if (item.size) attrRows.push(`<div><span>Pack size</span><strong>${this.escapeHtml(item.size)}</strong></div>`);
      if (item.deal?.originalPrice) attrRows.push(`<div><span>Regular price</span><strong>${this.escapeHtml(this.formatPrice(item.deal.originalPrice))}</strong></div>`);
      if (item.purchaseHistory) {
        const { purchaseOccasions, totalPurchases } = item.purchaseHistory;
        attrRows.push(`<div><span>Your history</span><strong>${purchaseOccasions} trip${purchaseOccasions === 1 ? '' : 's'} (${totalPurchases} purchase${totalPurchases === 1 ? '' : 's'})</strong></div>`);
      }
      if (item.budgetFit) {
        attrRows.push(`<div><span>Budget fit</span><strong class="comparison-budget--${this.escapeHtml(item.budgetFit.status)}">${this.escapeHtml(item.budgetFit.note)}</strong></div>`);
      }

      const onListLabel = translate('onListBtn', this.currentLanguage);
      const addToListLabel = translate('addToListBtn', this.currentLanguage);
      card.innerHTML = `
        <div class="comparison-card-head">
          <div class="comparison-card-title">${this.escapeHtml(item.name)}</div>
          ${badges.length ? `<div class="comparison-badges">${badges.join('')}</div>` : ''}
        </div>
        <div class="comparison-price-row">
          ${priceHtml}
          ${unitHtml}
        </div>
        <div class="comparison-attrs">${attrRows.join('')}</div>
        <div class="comparison-card-actions">
          <button type="button" class="btn ${isOnList ? 'btn-ghost' : 'btn-primary'} btn-sm comparison-add-btn" ${isOnList ? 'disabled' : ''}>
            ${isOnList ? this.escapeHtml(onListLabel) : `${icon('plus', 'ui-icon--sm')}<span>${this.escapeHtml(addToListLabel)}</span>`}
          </button>
        </div>
      `;

      if (!isOnList) {
        card.querySelector('.comparison-add-btn')?.addEventListener('click', () => {
          this.app?.addComparisonProduct?.(item.product);
        });
      }
      grid.appendChild(card);
    }

    this.comparisonContentEl.appendChild(grid);
    this.comparisonSectionEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  hideComparison() {
    this.activeComparison = null;
    if (this.comparisonSectionEl) {
      this.comparisonSectionEl.hidden = true;
    }
    if (this.comparisonContentEl) {
      this.comparisonContentEl.innerHTML = '';
    }
  }

  showRecognizedText(text, isFinal = true, { confidence = null } = {}) {
    if (!this.recognizedTextEl) return;
    const lowConfidence = isFinal && typeof confidence === 'number' && Number.isFinite(confidence) && confidence < 0.55;
    const hintHtml = lowConfidence
      ? ` <span class="rt-confidence-hint">Low confidence (${Math.round(confidence * 100)}%) — tap to edit</span>`
      : '';
    this.recognizedTextEl.innerHTML = `<span class="rt-label">${isFinal ? 'You said' : 'Listening…'}</span>${this.escapeHtml(text)}${hintHtml}`;
    this.recognizedTextEl.classList.toggle('is-final', isFinal);
    this.recognizedTextEl.classList.toggle('is-low-confidence', lowConfidence);
    const textCommandEl = document.getElementById('textCommand');
    if (textCommandEl && isFinal) {
      textCommandEl.value = text;
    }
  }

  setListeningState(listening) {
    if (!this.micButton) return;
    this.micButton.setAttribute('aria-label', listening ? 'Stop voice input' : 'Start voice input');
    this.setStatus(listening ? 'listening' : 'idle');
  }

  setStatus(status, label) {
    const labels = {
      idle: translate('tapToSpeak', this.currentLanguage),
      listening: translate('listening', this.currentLanguage),
      processing: translate('processing', this.currentLanguage),
      speaking: label || translate('speaking', this.currentLanguage),
      success: label || translate('understood', this.currentLanguage),
      error: label || translate('didntCatch', this.currentLanguage)
    };

    if (this.micButton) this.micButton.dataset.status = status;
    if (this.micStatus) {
      this.micStatus.dataset.status = status;
      const lbl = this.micStatus.querySelector('.status-label');
      const capabilityNote = status === 'idle' ? this.app.voiceRecognition?.getCapabilityNote?.() : null;
      if (lbl) lbl.textContent = capabilityNote || labels[status] || labels.idle;
    }

    clearTimeout(this._statusResetTimer);
    if (status === 'success' || status === 'error') {
      this._statusResetTimer = setTimeout(() => {
        this.setStatus(this.app.voiceRecognition?.isListening ? 'listening' : 'idle');
      }, 1800);
    }
  }

  updateDiagnostics(intent) {
    if (!intent) return;
    
    const engineBadge = document.getElementById('diagEngine');
    const actionBadge = document.getElementById('diagAction');
    const latencyBadge = document.getElementById('diagLatency');
    const confidenceBadge = document.getElementById('diagConfidence');
    const jsonOutput = document.getElementById('diagJson');
    const pEngine = document.getElementById('pageDiagEngine');
    const pAction = document.getElementById('pageDiagAction');
    const pLatency = document.getElementById('pageDiagLatency');
    const pConf = document.getElementById('pageDiagConfidence');
    const pJson = document.getElementById('pageDiagJson');

    if (engineBadge) {
      const sourceMap = {
        'rule': 'Rule-Based (Offline)',
        'mock-llm': 'Mock LLM (Local)',
        'llm': 'Cloud LLM',
        'hybrid': 'Hybrid Merger',
        'hybrid-fallback': 'LLM Fallback'
      };
      engineBadge.textContent = sourceMap[intent.source] || intent.source || 'Parser';
    }

    if (actionBadge) {
      actionBadge.textContent = (intent.action || 'Unknown').toUpperCase();
    }

    if (latencyBadge) {
      latencyBadge.textContent = `${intent.latencyMs !== undefined ? intent.latencyMs : '<1'}ms`;
    }

    if (confidenceBadge) {
      const conf = Math.round((intent.confidence || 0.8) * 100);
      confidenceBadge.textContent = `${conf}%`;
    }

    if (jsonOutput) {
      jsonOutput.textContent = JSON.stringify(intent, null, 2);
    }
    if (pEngine && engineBadge) pEngine.textContent = engineBadge.textContent;
    if (pAction && actionBadge) pAction.textContent = actionBadge.textContent;
    if (pLatency && latencyBadge) pLatency.textContent = latencyBadge.textContent;
    if (pConf && confidenceBadge) pConf.textContent = confidenceBadge.textContent;
    if (pJson) pJson.textContent = JSON.stringify(intent, null, 2);

    // Flash inspector button badge
    const inspBtn = document.getElementById('inspectorToggle');
    if (inspBtn) {
      inspBtn.classList.add('has-update');
      setTimeout(() => inspBtn.classList.remove('has-update'), 2000);
    }
  }


  _getTourSteps(section = "studio") {
    const tours = {
      studio: [
        {
          page: "studio",
          selector: ".voice-section",
          title: "Voice & Text Command Studio",
          desc: "Tap the microphone to speak naturally, type multi-item commands, or tap a quick command chip below.",
          tip: "Try saying: 'Add 2 bottles of milk and 3 apples'"
        },
        {
          page: "studio",
          selector: ".budget-summary-card",
          title: "Live Total & Spending Cap",
          desc: "Tracks your estimated cart total, checked-off progress, and optional budget cap with near-limit alerts.",
          tip: "Tip: Set a cap here to unlock cheaper swap suggestions."
        },
        {
          page: "studio",
          selector: ".list-section",
          title: "Categorized List & Actions",
          desc: "Filter by category or keyword, adjust quantities, generate a 7-day Weekly Plan, or export your receipt.",
          tip: "Shortcut: Press / anytime to jump straight to item search."
        },
        {
          page: "studio",
          selector: "#inspectorToggle",
          title: "NLP & AI Intent Inspector",
          desc: "Inspect how the local deterministic parser, mock clause splitter, or Cloud LLM classifies every command.",
          tip: "Zero-cost mode parses common commands in <1ms offline."
        }
      ],
      catalog: [
        {
          page: "catalog",
          selector: "#pageCatalog .page-banner",
          title: "Catalog Search & Filters",
          desc: "Search across verified products by name, brand, or category. Toggle Deals only or Organic only to narrow results.",
          tip: "Switch Market Region in the top bar for local prices."
        },
        {
          page: "catalog",
          selector: "#catalogBasketBar",
          title: "Live Basket Summary Bar",
          desc: "See your running item count and estimated total while browsing without leaving the catalog.",
          tip: "Click View Basket to jump right back to Shopping Studio."
        },
        {
          page: "catalog",
          selector: "#recipeToCartSection",
          title: "Recipe-to-Cart Builder",
          desc: "Pick a recipe, adjust servings, and add only the missing ingredients straight to your shopping list.",
          tip: "Items already in your basket are automatically highlighted."
        },
        {
          page: "catalog",
          selector: "#catalogGrid",
          title: "One-Tap Add & Steppers",
          desc: "Add products with one tap, compare deal badges, and adjust quantities directly inside each card.",
          tip: "Matched deals highlight items already on your list."
        }
      ],
      budget: [
        {
          page: "budget",
          selector: "#pageBudget .insights-kpi-grid",
          title: "Spending KPIs at a Glance",
          desc: "Monitor your estimated basket total, active spending cap, remaining headroom, and item count together.",
          tip: "Unpriced items are clearly flagged and never treated as free."
        },
        {
          page: "budget",
          selector: "#pageBudget .page-banner",
          title: "Budget Overview Header",
          desc: "Track how your spending changes across regions and currencies using live or cached FX rates.",
          tip: "Update your Display Currency anytime in the top panel."
        },
        {
          page: "budget",
          selector: "#categoryBreakdownList",
          title: "Spend by Category",
          desc: "Visual breakdown bars show which aisles make up the biggest share of your shopping trip.",
          tip: "Use this to spot where a quick swap saves the most."
        },
        {
          page: "budget",
          selector: "#floatingBasketBtn",
          title: "Compact Floating Basket",
          desc: "Drag this compact cart button anywhere on screen and tap it for quick add, budget usage, and clear-done actions.",
          tip: "Use Reset inside the basket panel to snap it back."
        }
      ],
      diagnostics: [
        {
          page: "diagnostics",
          selector: "#diagTestInput",
          title: "Live NLP Phrase Tester",
          desc: "Type any English, Hinglish, or phonetic phrase to test how the normalizer cleans it before parsing.",
          tip: "Click any sample button below to run instant test cases."
        },
        {
          page: "diagnostics",
          selector: "#pageDiagnostics .diag-metrics-grid",
          title: "Parser Telemetry Metrics",
          desc: "Inspect the active engine tier, detected action, parse latency, and confidence score for every command.",
          tip: "Local rules typically complete in under 1 millisecond."
        },
        {
          page: "diagnostics",
          selector: "#pageDiagnostics .diag-json-wrap",
          title: "Structured Intent AST",
          desc: "View the exact JSON output produced by the hybrid parser, including items, quantities, units, and filters.",
          tip: "This schema keeps local rules and Cloud LLM interchangeable."
        },
        {
          page: "diagnostics",
          selector: "#pageDiagnostics .diag-pipeline-grid",
          title: "3-Tier Hybrid Pipeline",
          desc: "Follow how input flows from phonetic normalization to local rules and offline-first multi-device sync.",
          tip: "Pair phone and laptop anytime with an 8-character code."
        }
      ]
    };
    return tours[section] || tours.studio;
  }

  switchTourSection(section = "studio") {
    const valid = ["studio", "catalog", "budget", "diagnostics"];
    this._tourSection = valid.includes(section) ? section : "studio";
    this._tourSteps = this._getTourSteps(this._tourSection);
    this._tourIndex = 0;
    this.renderTourStep();
  }

  openTour(section = null) {
    const overlay = document.getElementById("tourOverlay");
    if (!overlay) return;
    const valid = ["studio", "catalog", "budget", "diagnostics"];
    const startSection = (section && valid.includes(section))
      ? section
      : (valid.includes(this.activePage) ? this.activePage : "studio");
    this._tourSection = startSection;
    this._tourSteps = this._getTourSteps(startSection);
    this._tourIndex = 0;
    this._tourPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    overlay.hidden = false;
    if (!this._tourRepositionHandler) {
      this._tourRepositionHandler = () => this._positionTourStep();
      window.addEventListener("resize", this._tourRepositionHandler);
      window.addEventListener("scroll", this._tourRepositionHandler, { passive: true });
    }
    this.renderTourStep();
    document.getElementById("tourNextBtn")?.focus();
  }

  closeTour() {
    const overlay = document.getElementById("tourOverlay");
    if (!overlay || overlay.hidden) return;
    if (this._tourRepositionRaf && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._tourRepositionRaf);
      this._tourRepositionRaf = null;
    }
    if (this._tourRepositionHandler) {
      window.removeEventListener("resize", this._tourRepositionHandler);
      window.removeEventListener("scroll", this._tourRepositionHandler);
      this._tourRepositionHandler = null;
    }
    overlay.hidden = true;
    document.body.style.overflow = "";
    this._tourPrevFocus?.focus();
  }

  _positionTourStep() {
    const overlay = document.getElementById("tourOverlay");
    if (!overlay || overlay.hidden) return;
    const steps = this._tourSteps || [];
    const step = steps[this._tourIndex];
    if (!step) return;

    const spotlight = document.getElementById("tourSpotlight");
    const popover = document.getElementById("tourPopover");
    if (!spotlight || !popover) return;

    const target = document.querySelector(step.selector);
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const rawRect = target?.getBoundingClientRect?.();
    const isVisible = Boolean(target && rawRect && rawRect.width > 0 && rawRect.height > 0);

    if (!isVisible) {
      spotlight.hidden = true;
      const popRect = popover.getBoundingClientRect?.() || { width: 350, height: 180 };
      const popW = popRect.width > 0 ? popRect.width : Math.min(350, vw - 32);
      const popH = popRect.height > 0 ? popRect.height : 180;
      popover.style.top = `${Math.max(16, Math.round((vh - popH) / 2))}px`;
      popover.style.left = `${Math.max(16, Math.round((vw - popW) / 2))}px`;
      return;
    }

    const outOfView = rawRect.top < 16 || rawRect.bottom > vh - 16 || rawRect.left < 16 || rawRect.right > vw - 16;
    if (outOfView && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" });
    }

    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      spotlight.hidden = true;
      return;
    }

    const pad = 6;
    const top = Math.max(8, Math.round(r.top - pad));
    const left = Math.max(8, Math.round(r.left - pad));
    const width = Math.min(Math.round(r.width + pad * 2), vw - 16);
    const height = Math.min(Math.round(r.height + pad * 2), vh - 16);

    spotlight.hidden = false;
    spotlight.style.top = `${top}px`;
    spotlight.style.left = `${left}px`;
    spotlight.style.width = `${width}px`;
    spotlight.style.height = `${height}px`;

    const popRect = popover.getBoundingClientRect?.() || { width: 360, height: 240 };
    const popW = popRect.width > 0 ? popRect.width : Math.min(360, vw - 32);
    const popH = popRect.height > 0 ? popRect.height : 240;
    const gap = 16;
    const margin = 12;

    // Score candidate placements so popover NEVER hides the spotlighted section
    const candidates = [
      // Right of target (best for left-column cards like Voice Console)
      {
        side: "right",
        left: left + width + gap,
        top: Math.max(margin, Math.min(vh - popH - margin, top + Math.min(24, Math.max(0, (height - popH) / 2)))),
        fits: left + width + gap + popW <= vw - margin
      },
      // Left of target (best for right-column cards like Shopping List)
      {
        side: "left",
        left: left - gap - popW,
        top: Math.max(margin, Math.min(vh - popH - margin, top + Math.min(24, Math.max(0, (height - popH) / 2)))),
        fits: left - gap - popW >= margin
      },
      // Below target
      {
        side: "bottom",
        left: Math.min(Math.max(margin, left), Math.max(margin, vw - popW - margin)),
        top: top + height + gap,
        fits: top + height + gap + popH <= vh - margin
      },
      // Above target
      {
        side: "top",
        left: Math.min(Math.max(margin, left), Math.max(margin, vw - popW - margin)),
        top: top - gap - popH,
        fits: top - gap - popH >= margin
      }
    ];

    const chosen = candidates.find(c => c.fits) || (() => {
      // Fallback: pick whichever side has the most open space without covering target center
      const spaces = {
        right: vw - (left + width),
        left: left,
        bottom: vh - (top + height),
        top: top
      };
      const bestSide = Object.entries(spaces).sort((a, b) => b[1] - a[1])[0][0];
      const match = candidates.find(c => c.side === bestSide) || candidates[0];
      return {
        left: Math.min(Math.max(margin, match.left), Math.max(margin, vw - popW - margin)),
        top: Math.min(Math.max(margin, match.top), Math.max(margin, vh - popH - margin))
      };
    })();

    popover.style.top = `${Math.round(chosen.top)}px`;
    popover.style.left = `${Math.round(chosen.left)}px`;
  }

  renderTourStep() {
    const steps = this._tourSteps || [];
    const step = steps[this._tourIndex];
    if (!step) return;
    if (step.page && this.activePage !== step.page) {
      this.setPage(step.page);
    }
    const badge = document.getElementById("tourStepBadge");
    const xpBadge = document.getElementById("tourXpBadge");
    const progressFill = document.getElementById("tourProgressFill");
    const title = document.getElementById("tourTitle");
    const desc = document.getElementById("tourDesc");
    const tipEl = document.getElementById("tourTip");
    const dotsEl = document.getElementById("tourDots");
    const prevBtn = document.getElementById("tourPrevBtn");
    const nextBtn = document.getElementById("tourNextBtn");

    const stepNum = this._tourIndex + 1;
    const pct = steps.length > 0 ? Math.round((stepNum / steps.length) * 100) : 0;
    if (badge) badge.textContent = `Step ${stepNum} of ${steps.length}`;
    if (xpBadge) xpBadge.textContent = `${stepNum * 25} / ${steps.length * 25} XP`;
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (title) title.textContent = step.title;
    if (desc) desc.textContent = step.desc;
    if (tipEl) {
      if (step.tip) {
        tipEl.hidden = false;
        tipEl.textContent = step.tip;
      } else {
        tipEl.hidden = true;
        tipEl.textContent = "";
      }
    }
    if (dotsEl) {
      dotsEl.innerHTML = steps.map((_, idx) =>
        `<span class="tour-dot${idx === this._tourIndex ? " is-active" : (idx < this._tourIndex ? " is-done" : "")}"></span>`
      ).join("");
    }
    document.querySelectorAll(".tour-section-btn").forEach((btn) => {
      const isCurrent = btn.dataset.tourSection === (this._tourSection || "studio");
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-selected", String(isCurrent));
    });
    if (prevBtn) prevBtn.hidden = this._tourIndex === 0;
    if (nextBtn) nextBtn.textContent = this._tourIndex >= steps.length - 1 ? "Finish" : "Next";

    this._positionTourStep();
    if (typeof requestAnimationFrame === "function") {
      if (this._tourRepositionRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this._tourRepositionRaf);
      }
      this._tourRepositionRaf = requestAnimationFrame(() => {
        this._tourRepositionRaf = null;
        this._positionTourStep();
      });
    }
  }

  toggleInspector(isOpen) {
    const panel = document.getElementById('diagnosticsPanel');
    if (!panel) return;
    const shouldOpen = typeof isOpen === 'boolean' ? isOpen : !panel.classList.contains('open');
    panel.classList.toggle('open', shouldOpen);
    panel.setAttribute('aria-hidden', String(!shouldOpen));
  }

  _setModalVisibility(modal, isOpen, focusSelector = 'button, input, textarea') {
    if (!modal) return;
    if (isOpen) {
      this._prevModalFocus = typeof document.activeElement?.focus === 'function' ? document.activeElement : null;
      modal.classList.add('open');
      modal.setAttribute('aria-hidden', 'false');
      const firstFocusable = modal.querySelector(focusSelector);
      firstFocusable?.focus?.();
      if (!modal._trapBound) {
        modal._trapBound = true;
        modal.addEventListener('keydown', (e) => {
          if (e.key !== 'Tab' || !modal.classList.contains('open')) return;
          const focusables = [...modal.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
            .filter((el) => !el.hidden && el.offsetParent !== null);
          if (!focusables.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        });
      }
    } else {
      modal.classList.remove('open');
      modal.setAttribute('aria-hidden', 'true');
      this._prevModalFocus?.focus?.();
      this._prevModalFocus = null;
    }
  }

  announce(message) {
    const el = document.getElementById('srAnnouncer');
    if (el && message) {
      el.textContent = '';
      setTimeout(() => { el.textContent = message; }, 20);
    }
  }

  toggleArchModal(isOpen) {
    const modal = document.getElementById('archModal');
    this._setModalVisibility(modal, Boolean(isOpen), '#closeArchModal');
  }

  getExportOptions() {
    return {
      productCatalog: this.app?.productCatalog || null,
      recommendationEngine: this.app?.recommendationEngine || null,
      currency: this.currentCurrency,
      region: this.currentRegion,
      formatPrice: (usd) => this.formatPrice(usd)
    };
  }

  setExportTab(tab = 'receipt') {
    const valid = ['receipt', 'text', 'markdown', 'csv'];
    this.activeExportTab = valid.includes(tab) ? tab : 'receipt';
    document.querySelectorAll('.export-tab-btn').forEach((btn) => {
      const isActive = btn.dataset.exportTab === this.activeExportTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    this.renderExportPreview();
  }

  renderExportPreview() {
    const receiptEl = document.getElementById('receiptPreview');
    const textPreview = document.getElementById('exportTextPreview');
    const options = this.getExportOptions();
    const tab = this.activeExportTab || 'receipt';

    if (tab === 'receipt') {
      if (receiptEl) {
        receiptEl.hidden = false;
        this.renderReceiptPreview(receiptEl, options);
      }
      if (textPreview) textPreview.hidden = true;
      return;
    }

    if (receiptEl) receiptEl.hidden = true;
    if (textPreview) {
      textPreview.hidden = false;
      if (tab === 'markdown') {
        textPreview.value = this.app.shoppingList.exportAsMarkdown(options);
      } else if (tab === 'csv') {
        textPreview.value = this.app.shoppingList.exportAsCSV(options) || 'Shopping list is empty.';
      } else {
        textPreview.value = this.app.shoppingList.exportAsText(options);
      }
    }
  }

  renderReceiptPreview(container, options = this.getExportOptions()) {
    if (!container) return;
    container.innerHTML = '';
    const receipt = this.app.shoppingList.buildReceiptData(options);

    if (receipt.totalItems === 0) {
      const empty = document.createElement('p');
      empty.className = 'receipt-empty';
      empty.textContent = 'Your shopping list is empty. Add items to generate a receipt.';
      container.appendChild(empty);
      return;
    }

    const header = document.createElement('div');
    header.className = 'receipt-header';

    const title = document.createElement('div');
    title.className = 'receipt-store-title';
    title.textContent = 'VOICE SHOPPING ASSISTANT';

    const meta = document.createElement('div');
    meta.className = 'receipt-meta';
    meta.textContent = `${receipt.dateLabel} • ${receipt.region} (${receipt.currency})`;

    header.append(title, meta);
    container.appendChild(header);

    const dividerTop = document.createElement('div');
    dividerTop.className = 'receipt-divider';
    container.appendChild(dividerTop);

    const itemsWrap = document.createElement('div');
    itemsWrap.className = 'receipt-items';

    for (const item of receipt.items) {
      const row = document.createElement('div');
      row.className = `receipt-row${item.completed ? ' is-completed' : ''}`;

      const left = document.createElement('div');
      left.className = 'receipt-row-left';

      const nameEl = document.createElement('span');
      nameEl.className = 'receipt-item-name';
      nameEl.textContent = `${item.completed ? '✓ ' : ''}${item.name}`;

      const qtyEl = document.createElement('span');
      qtyEl.className = 'receipt-item-qty';
      qtyEl.textContent = `${item.quantity}${item.unit ? ` ${item.unit}` : ''} • ${item.category}`;

      left.append(nameEl, qtyEl);

      const priceEl = document.createElement('span');
      priceEl.className = 'receipt-row-price';
      priceEl.textContent = item.formattedPrice || '—';

      row.append(left, priceEl);
      itemsWrap.appendChild(row);
    }

    container.appendChild(itemsWrap);

    const dividerBottom = document.createElement('div');
    dividerBottom.className = 'receipt-divider';
    container.appendChild(dividerBottom);

    const summary = document.createElement('div');
    summary.className = 'receipt-summary';

    const addSummaryRow = (label, value, extraClass = '') => {
      const r = document.createElement('div');
      r.className = `receipt-summary-row${extraClass ? ` ${extraClass}` : ''}`;
      const l = document.createElement('span');
      l.textContent = label;
      const v = document.createElement('strong');
      v.textContent = value;
      r.append(l, v);
      summary.appendChild(r);
    };

    addSummaryRow(`Items (${receipt.completedCount}/${receipt.totalItems} done)`, `${receipt.totalItems}`);
    addSummaryRow('Estimated Total', receipt.formattedEstimatedTotal, 'is-total');
    if (receipt.formattedBudgetCap) {
      const deltaLabel = receipt.budgetStatus === 'over_budget'
        ? `Over budget by`
        : 'Budget remaining';
      addSummaryRow('Budget Cap', receipt.formattedBudgetCap);
      addSummaryRow(
        deltaLabel,
        receipt.formattedBudgetDelta,
        receipt.budgetStatus === 'over_budget' ? 'is-over' : 'is-ok'
      );
    }
    container.appendChild(summary);

    if (receipt.unpricedCount > 0) {
      const note = document.createElement('div');
      note.className = 'receipt-note';
      note.textContent = `Excludes ${receipt.unpricedCount} unpriced item${receipt.unpricedCount === 1 ? '' : 's'} (not counted as free).`;
      container.appendChild(note);
    }
  }

  toggleExportModal(isOpen) {
    const modal = document.getElementById('exportModal');
    if (!modal) return;

    if (isOpen) {
      if (!this.activeExportTab) this.activeExportTab = 'receipt';
      this.setExportTab(this.activeExportTab);
    }
    this._setModalVisibility(modal, Boolean(isOpen), '.export-tab-btn.active, #copyTextBtn');
  }

  setContinuousVoiceUI(enabled) {
    const btn = document.getElementById('continuousVoiceToggle');
    if (!btn) return;
    btn.classList.toggle('active', Boolean(enabled));
    btn.setAttribute('aria-pressed', String(Boolean(enabled)));
  }

  togglePairModal(isOpen) {
    const modal = document.getElementById('pairModal');
    if (!modal) return;
    const shouldOpen = typeof isOpen === 'boolean' ? isOpen : !modal.classList.contains('open');
    if (shouldOpen) {
      const statusEl = document.getElementById('pairModeStatus');
      const roleBadge = document.getElementById('pairRoleBadge');
      const roleSelect = document.getElementById('pairRoleSelect');
      const generateBtn = document.getElementById('generatePairCodeBtn');
      const unpairSection = document.getElementById('unpairSection');
      const membersSection = document.getElementById('pairedMembersSection');
      const syncEnabled = Boolean(this.app.syncManager?.isEnabled?.());
      const isPaired = Boolean(this.app.syncManager?.isPaired?.());
      const role = this.app.syncManager?.getRole?.() || 'owner';
      if (statusEl) {
        statusEl.textContent = !syncEnabled
          ? 'Device pairing requires online cloud sync (unavailable in local-only mode).'
          : isPaired
            ? 'This device is currently synced to a shared shopping list.'
            : 'Sync this shopping list between phone and laptop using an 8-character code.';
      }
      if (roleBadge) {
        roleBadge.hidden = !syncEnabled;
        roleBadge.dataset.role = role;
        const roleKey = role === 'viewer' ? 'roleViewer' : role === 'editor' ? 'roleEditor' : 'roleOwner';
        roleBadge.textContent = translate(roleKey, this.currentLanguage);
      }
      if (roleSelect) {
        roleSelect.disabled = isPaired || !syncEnabled;
      }
      if (generateBtn) {
        generateBtn.disabled = isPaired || !syncEnabled;
      }
      if (unpairSection) {
        unpairSection.hidden = !isPaired;
      }
      if (membersSection) {
        const showMembers = syncEnabled && role === 'owner' && !isPaired;
        membersSection.hidden = !showMembers;
        if (showMembers) {
          this.renderPairedMembers();
        }
      }
    }
    this._setModalVisibility(modal, shouldOpen, '#generatePairCodeBtn');
  }

  async renderPairedMembers() {
    const listEl = document.getElementById('pairedMembersList');
    if (!listEl || !this.app.syncManager?.listPairedMembers) return;
    listEl.innerHTML = '';
    let members = [];
    try {
      members = await this.app.syncManager.listPairedMembers();
    } catch {
      members = [];
    }
    if (!members.length) {
      const empty = document.createElement('p');
      empty.className = 'no-results';
      empty.textContent = translate('noConnectedDevices', this.currentLanguage);
      listEl.appendChild(empty);
      return;
    }
    for (const member of members) {
      const row = document.createElement('div');
      row.className = 'paired-member-row';
      row.dataset.memberUid = member.uid;

      const info = document.createElement('div');
      info.className = 'paired-member-info';
      const label = document.createElement('strong');
      label.textContent = member.deviceLabel || `Device ${member.uid.slice(0, 8)}`;
      const meta = document.createElement('span');
      const roleKey = member.role === 'viewer' ? 'roleViewer' : 'roleEditor';
      meta.textContent = translate(roleKey, this.currentLanguage);
      info.append(label, meta);

      const actions = document.createElement('div');
      actions.className = 'paired-member-actions';

      const select = document.createElement('select');
      select.className = 'pair-role-select';
      select.setAttribute('aria-label', `Role for ${label.textContent}`);
      const optEditor = document.createElement('option');
      optEditor.value = 'editor';
      optEditor.textContent = translate('roleEditor', this.currentLanguage);
      const optViewer = document.createElement('option');
      optViewer.value = 'viewer';
      optViewer.textContent = translate('roleViewer', this.currentLanguage);
      select.append(optEditor, optViewer);
      select.value = member.role === 'viewer' ? 'viewer' : 'editor';
      select.addEventListener('change', async () => {
        const ok = await this.app.syncManager.updateMemberRole(member.uid, select.value);
        if (ok) {
          const updatedKey = select.value === 'viewer' ? 'roleViewer' : 'roleEditor';
          meta.textContent = translate(updatedKey, this.currentLanguage);
          this.showToast(`Updated device role to ${select.value}`, 'success');
        } else {
          this.showToast('Could not update device role', 'error');
        }
      });

      const revokeBtn = document.createElement('button');
      revokeBtn.type = 'button';
      revokeBtn.className = 'btn btn-ghost btn-sm';
      revokeBtn.textContent = translate('revokeAccessBtn', this.currentLanguage);
      revokeBtn.addEventListener('click', async () => {
        const ok = await this.app.syncManager.revokeMember(member.uid);
        if (ok) {
          this.showToast('Revoked device access', 'info');
          await this.renderPairedMembers();
        } else {
          this.showToast('Could not revoke device access', 'error');
        }
      });

      actions.append(select, revokeBtn);
      row.append(info, actions);
      listEl.appendChild(row);
    }
  }

  setPairingCodeState({ code = '', expiresAt = null } = {}) {
    const display = document.getElementById('pairCodeDisplay');
    const copyBtn = document.getElementById('copyPairCodeBtn');
    const expiryEl = document.getElementById('pairCodeExpiry');
    const clean = String(code || '').trim().toUpperCase().replace(/[\s-]+/g, '');
    const hasCode = /^[2-9A-HJ-NP-Z]{8}$/.test(clean);
    if (display) display.textContent = hasCode ? `${clean.slice(0, 4)}-${clean.slice(4)}` : '---- ----';
    if (copyBtn) copyBtn.hidden = !hasCode;
    if (expiryEl) {
      expiryEl.textContent = hasCode && expiresAt
        ? `Valid for 10 minutes (expires at ${new Date(expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
        : '';
    }
  }

  showToast(message, type = 'info', undoCallback = null) {
    if (!this.toastContainer) return;
    
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    
    const icons = {
      success: icon('check'),
      error: icon('close'),
      warning: icon('warning'),
      info: icon('info')
    };

    toast.innerHTML = `
      ${icons[type] || icons.info}
      <span class="toast-message">${this.escapeHtml(message)}</span>
      ${undoCallback ? '<button class="toast-undo" aria-label="Undo">Undo</button>' : ''}
    `;

    if (undoCallback) {
      toast.querySelector('.toast-undo').addEventListener('click', () => {
        undoCallback();
        toast.style.animation = 'toastIn 0.3s ease reverse';
        setTimeout(() => toast.remove(), 300);
      });
    }

    this.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.animation = 'toastIn 0.3s ease reverse';
      setTimeout(() => toast.remove(), 300);
    }, 4000);
  }

  escapeHtml(text) {
    if (text === null || text === undefined) return '';
    const div = document.createElement('div');
    div.textContent = String(text);
    return div.innerHTML;
  }

  setSyncStatus(status) {
    const syncStatusEl = document.getElementById('syncStatus');
    const syncLabel = syncStatusEl?.querySelector('.sync-label');
    if (!syncStatusEl) return;

    const pendingCount = this.app.syncManager?.getPendingOperationCount?.() || 0;
    const isReadOnly = Boolean(this.app.syncManager?.isReadOnly?.());
    syncStatusEl.dataset.status = status;
    if (syncLabel) {
      const labels = {
        'local-only': 'Local only',
        'local-items': 'Local items',
        connecting: 'Connecting…',
        synced: pendingCount > 0 ? `Syncing ${pendingCount}` : 'Synced',
        syncing: 'Syncing…',
        retrying: 'Retrying sync…',
        offline: pendingCount > 0 ? `Offline • ${pendingCount}` : 'Offline',
        'storage-error': 'Storage error',
        error: 'Sync Error'
      };
      const baseText = labels[status] || 'Unknown';
      syncLabel.textContent = isReadOnly ? `${baseText} • Read-only` : baseText;
    }
    const descriptions = {
      'local-only': 'Shopping list is stored on this device',
      'local-items': 'Some items are only stored on this device',
      connecting: 'Connecting to cloud sync',
      retrying: 'Cloud sync was interrupted. Saved changes will be retried automatically.',
      offline: 'Offline — changes are queued locally',
      'storage-error': 'Some changes could not be saved on this device',
      error: pendingCount ? 'Changes are saved on this device. Reload to try syncing again.' : 'Sync encountered an error'
    };
    syncStatusEl.title = descriptions[status] || 'Firestore real-time sync status';
  }

  initLanguageAndCurrency() {
    const regionSelect = document.getElementById('regionSelect');
    if (regionSelect) {
      regionSelect.value = this.currentRegion;
    }
    const langSelect = document.getElementById('language');
    if (langSelect) {
      langSelect.value = this.currentLanguage;
    }
    const currencySelect = document.getElementById('currencySelect');
    if (currencySelect) {
      currencySelect.value = this.currentCurrency;
    }
    this.app?.productCatalog?.setRegion?.(this.currentRegion);
    this.applyLanguage(this.currentLanguage);
    this.updateCurrencyResetButton();
    this.updateFxBadge();
    this.syncBudgetOriginNote();
    this.syncSampleCatalogNote();
  }

  formatPrice(usdAmount) {
    return formatMoney(usdAmount, this.currentCurrency);
  }

  formatCatalogPrice(product, { useNative = true } = {}) {
    const offer = this.app?.productCatalog?.getRegionalOffer?.(product, this.currentRegion);
    if (useNative && offer && !offer.isSampleUsdFallback && this.currentCurrency === offer.currency && Number.isFinite(offer.price)) {
      return formatCurrencyAmount(offer.price, offer.currency, { regionCode: this.currentRegion });
    }
    return this.formatPrice(offer?.priceUsd ?? product?.price ?? 0);
  }

  syncSampleCatalogNote() {
    const el = document.getElementById('sampleCatalogUsdNote');
    if (!el) return;
    const summary = this.app?.productCatalog?.getCatalogPricingSummary?.(this.currentRegion);
    if (!summary || summary.mode === 'sample-usd') {
      el.textContent = translate('sampleCatalogUsdNote', this.currentLanguage);
      return;
    }
    if (summary.mode === 'regional') {
      el.textContent = formatMessage('catalogRegionalAllNote', {
        total: summary.total,
        region: summary.region,
      }, this.currentLanguage);
      return;
    }
    el.textContent = formatMessage('catalogRegionalMixedNote', {
      regional: summary.regionalCount,
      region: summary.region,
      fallback: summary.fallbackCount,
    }, this.currentLanguage);
  }

  applyLanguage(lang) {
    this.currentLanguage = lang || 'en-US';
    try {
      localStorage.setItem('voice_shopping_lang', this.currentLanguage);
    } catch {
      // Ignore storage errors
    }
    document.documentElement.lang = this.currentLanguage.split('-')[0] || 'en';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.dataset.i18n;
      if (key) el.textContent = translate(key, this.currentLanguage);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.dataset.i18nPlaceholder;
      if (key) el.setAttribute('placeholder', translate(key, this.currentLanguage));
    });
    if (!this.app?.voiceRecognition?.isListening) {
      this.setStatus('idle');
    }
    this.updateFxBadge();
    this.syncBudgetOriginNote();
    this.syncSampleCatalogNote();
    if (this.app?.shoppingList) {
      this.renderReplenishmentReminders();
      this.renderSuggestions();
      this.app?.recommendationEngine?.refreshWeeklyPlanDerivedTotals?.({
        lang: this.currentLanguage,
        currency: this.currentCurrency
      });
      this.renderWeeklyPlan();
      if (this.activeComparison) this.renderComparison(this.activeComparison);
      this.renderBudgetInsights();
      this.updateCartSummary();
    }
  }

  setRegion(regionCode, { syncRemote = true } = {}) {
    const regionCfg = getRegionConfig(regionCode);
    this.currentRegion = saveStoredRegion(regionCfg.code);
    this.app?.productCatalog?.setRegion?.(this.currentRegion);
    const regionSelect = document.getElementById('regionSelect');
    if (regionSelect) {
      regionSelect.value = this.currentRegion;
    }
    this.currentCurrency = regionCfg.currency;
    try {
      localStorage.setItem('voice_shopping_currency', this.currentCurrency);
    } catch {
      // Ignore storage errors
    }
    const currencySelect = document.getElementById('currencySelect');
    if (currencySelect) {
      currencySelect.value = this.currentCurrency;
    }
    this.updateCurrencyResetButton();
    this.updateFxBadge();
    this.syncBudgetCapInput({ force: true });
    this.render();
    if (syncRemote) {
      this.app?.syncPreferencesToCloud?.();
    }
  }

  resetCurrencyToRegion({ syncRemote = true } = {}) {
    const regionCfg = getRegionConfig(this.currentRegion);
    this.setCurrency(regionCfg.currency, { syncRemote });
  }

  updateCurrencyResetButton() {
    const resetBtn = document.getElementById('resetCurrencyBtn');
    if (!resetBtn) return;
    const regionCfg = getRegionConfig(this.currentRegion);
    resetBtn.hidden = this.currentCurrency === regionCfg.currency;
  }

  setCurrency(currencyCode, { syncRemote = true } = {}) {
    this.currentCurrency = CURRENCIES[currencyCode] ? currencyCode : 'USD';
    try {
      localStorage.setItem('voice_shopping_currency', this.currentCurrency);
    } catch {
      // Ignore storage errors
    }
    const currencySelect = document.getElementById('currencySelect');
    if (currencySelect) {
      currencySelect.value = this.currentCurrency;
    }
    this.updateCurrencyResetButton();
    this.updateFxBadge();
    this.syncBudgetCapInput({ force: true });
    this.render();
    if (syncRemote) {
      this.app?.syncPreferencesToCloud?.();
    }
  }

  syncBudgetOriginNote() {
    const el = document.getElementById('budgetOriginNote');
    if (!el) return;
    const cap = this.app?.recommendationEngine?.getBudgetCap?.();
    if (!cap || (cap.currency === this.currentCurrency && (!cap.region || cap.region === this.currentRegion))) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    const originRegion = cap.region || this.currentRegion;
    const formatted = formatCurrencyAmount(cap.amount, cap.currency, { regionCode: originRegion });
    el.hidden = false;
    el.textContent = formatMessage('budgetOriginNote', {
      native: formatted,
      region: originRegion,
      source: this._fxMeta?.source || 'FX',
    }, this.currentLanguage);
  }

  updateFxBadge(fxMeta = null) {
    if (fxMeta) this._fxMeta = fxMeta;
    const el = document.getElementById('fxRateNote');
    if (!el) return;
    el.classList.remove('is-stale', 'is-fallback');
    const cfg = CURRENCIES[this.currentCurrency] || CURRENCIES.USD;
    if (cfg.code === 'USD') {
      el.textContent = '';
      return;
    }
    const freshness = evaluateFxFreshness(this._fxMeta);
    let statusLabel;
    if (freshness.status === 'fresh') {
      statusLabel = formatMessage('fxLiveNote', { date: freshness.date }, this.currentLanguage);
    } else if (freshness.status === 'cached') {
      statusLabel = formatMessage('fxCachedNote', { date: freshness.date }, this.currentLanguage);
    } else if (freshness.status === 'stale') {
      statusLabel = formatMessage('fxStaleNote', { date: freshness.date }, this.currentLanguage);
      el.classList.add('is-stale');
    } else {
      statusLabel = translate('fxFallbackNote', this.currentLanguage);
      el.classList.add('is-fallback');
    }
    el.textContent = `1 USD = ${cfg.symbol}${cfg.rate.toFixed(cfg.decimals)} • ${statusLabel}`;
  }

  setPage(pageName) {
    const valid = ['studio', 'catalog', 'budget', 'diagnostics'];
    this.activePage = valid.includes(pageName) ? pageName : 'studio';
    document.querySelectorAll('.page-nav-btn').forEach((btn) => {
      const isActive = btn.dataset.pageTarget === this.activePage;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-current', isActive ? 'page' : 'false');
    });
    document.querySelectorAll('.page-view').forEach((view) => {
      view.hidden = view.dataset.page !== this.activePage;
    });
    const topTitle = document.getElementById('topBarPageTitle');
    if (topTitle) {
      const titleMap = {
        studio: translate('navStudio', this.currentLanguage) || 'Shopping Studio',
        catalog: translate('navCatalog', this.currentLanguage) || 'Catalog & Deals',
        budget: translate('navBudget', this.currentLanguage) || 'Budget & Insights',
        diagnostics: translate('navDiagnostics', this.currentLanguage) || 'AI & Architecture',
      };
      topTitle.textContent = titleMap[this.activePage] || 'Shopping Studio';
    }
    if (this.activePage === 'catalog') this.renderCatalogPage();
    if (this.activePage === 'budget') this.renderBudgetInsights();
  }

  renderCatalogPage() {
    this.renderRecipeToCart();
    const grid = document.getElementById('catalogGrid');
    const basketBar = document.getElementById('catalogBasketBar');
    if (!grid || !this.app?.productCatalog) return;

    const listItems = this.app.shoppingList?.getAll?.() || [];
    if (basketBar) {
      const totalItems = this.app.shoppingList?.totalItems || 0;
      const estimatedUsd = this.app.shoppingList?.getEstimatedTotal?.(this.app.productCatalog) || 0;
      const previewPills = listItems
        .slice(0, 4)
        .map((i) => `<span class="catalog-basket-pill">${this.escapeHtml(String(i.quantity))}× ${this.escapeHtml(i.name)}</span>`)
        .join('');
      const extraCount = listItems.length > 4 ? `<span class="catalog-basket-pill">+${listItems.length - 4} more</span>` : '';
      basketBar.innerHTML = `
        <div class="catalog-basket-summary">
          <span>Basket: ${totalItems} item${totalItems === 1 ? '' : 's'} • ${this.escapeHtml(this.formatPrice(estimatedUsd))}</span>
          <div class="catalog-basket-pills">${previewPills}${extraCount}</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm" id="catalogViewBasketBtn">View Basket</button>
      `;
      basketBar.querySelector('#catalogViewBasketBtn')?.addEventListener('click', () => {
        this.setPage('studio');
      });
    }

    const matchedWeekly = this.app.offerEngine?.getMatchedWeeklyOffers?.({
      shoppingList: this.app.shoppingList,
      recommendationEngine: this.app.recommendationEngine,
      regionCode: this.currentRegion,
    }) || null;
    this.renderWeeklyOffersBanner(matchedWeekly);

    const matchedOfferByKey = new Map();
    for (const o of (matchedWeekly?.offers || [])) {
      if (o.productId != null) matchedOfferByKey.set(`id:${o.productId}`, o);
      if (o.name) matchedOfferByKey.set(`name:${String(o.name).toLowerCase()}`, o);
    }
    const getWeeklyOffer = (p) =>
      matchedOfferByKey.get(`id:${p.id}`) || matchedOfferByKey.get(`name:${String(p.name || '').toLowerCase()}`) || null;

    let results = this.app.productCatalog.search({
      query: this.catalogSearch || undefined,
      isOrganic: this.catalogOrganicOnly ? true : undefined,
    });
    if (this.catalogDealsOnly) {
      results = results.filter((p) =>
        Boolean(getWeeklyOffer(p) || (typeof this.app.productCatalog.getDeal === 'function' && this.app.productCatalog.getDeal(p, this.currentRegion)))
      );
    }

    grid.innerHTML = '';
    if (!results.length) {
      grid.innerHTML = '<div class="card page-banner"><p class="no-results">No products match the current filter.</p></div>';
      return;
    }

    for (const product of results) {
      const existing = listItems.find(
        (i) => i.productId === product.id || i.name.toLowerCase() === product.name.toLowerCase()
      );
      const inCartQty = existing ? existing.quantity : 0;
      const offer = typeof this.app.productCatalog.getRegionalOffer === 'function'
        ? this.app.productCatalog.getRegionalOffer(product, this.currentRegion)
        : null;
      const displayBrand = offer?.brand || product.brand;
      const displaySize = offer?.size || product.size;
      const coreDeal = typeof this.app.productCatalog.getDeal === 'function'
        ? this.app.productCatalog.getDeal(product, this.currentRegion)
        : null;
      const weeklyOffer = getWeeklyOffer(product);
      const deal = coreDeal || (weeklyOffer ? {
        badge: weeklyOffer.badge,
        originalPrice: weeklyOffer.originalPriceUsd,
        originalNativePrice: weeklyOffer.originalNativePrice,
      } : null);
      let matchBadgeHtml = '';
      if (weeklyOffer?.matchType === 'on_list') {
        matchBadgeHtml = `<span class="catalog-match-badge catalog-match-badge--on_list">${this.escapeHtml(translate('matchedToBasketBadge', this.currentLanguage))}</span>`;
      } else if (weeklyOffer?.matchType === 'restock_due') {
        matchBadgeHtml = `<span class="catalog-match-badge catalog-match-badge--restock_due">${this.escapeHtml(translate('matchedToRestockBadge', this.currentLanguage))}</span>`;
      } else if (weeklyOffer?.isWeeklySpotlight) {
        matchBadgeHtml = `<span class="catalog-match-badge catalog-match-badge--weekly_spotlight">${this.escapeHtml(translate('weeklySpotlightBadge', this.currentLanguage))}</span>`;
      }
      const isFallbackUsd = this.currentRegion !== 'US' && offer?.isSampleUsdFallback;
      const originalPriceText = deal
        ? (offer && !offer.isSampleUsdFallback && this.currentCurrency === offer.currency && Number.isFinite(deal.originalNativePrice)
            ? formatCurrencyAmount(deal.originalNativePrice, offer.currency, { regionCode: this.currentRegion })
            : this.formatPrice(deal.originalPrice))
        : '';

      const card = document.createElement('div');
      card.className = 'card catalog-card';
      card.innerHTML = `
        <div class="catalog-card-top">
          <div>
            <div class="product-name">${this.escapeHtml(product.name)}</div>
            <div class="product-meta">
              <span>${this.escapeHtml(displayBrand)}</span>
              <span class="product-meta-dot" aria-hidden="true"></span>
              <span>${this.escapeHtml(displaySize)}</span>
            </div>
          </div>
          <div class="catalog-badges">
            ${deal ? `<span class="catalog-deal-badge">${this.escapeHtml(deal.badge)}</span>` : ''}
            ${matchBadgeHtml}
            ${isFallbackUsd ? `<span class="catalog-fallback-badge">${this.escapeHtml(translate('sampleUsdFallbackBadge', this.currentLanguage))}</span>` : ''}
            <span class="catalog-tag">${this.escapeHtml(product.category)}</span>
          </div>
        </div>
        <div class="catalog-card-footer">
          <div class="catalog-price-wrap">
            <span class="product-price">${this.escapeHtml(this.formatCatalogPrice(product))}</span>
            ${deal ? `<span class="price-original">${this.escapeHtml(originalPriceText)}</span>` : ''}
          </div>
          ${inCartQty > 0 ? `
            <div class="catalog-qty-stepper">
              <button type="button" class="qty-btn dec" aria-label="Decrease ${this.escapeHtml(product.name)} quantity" title="Decrease">${icon('minus', 'ui-icon--sm')}</button>
              <span class="catalog-qty-val">${this.escapeHtml(String(inCartQty))}</span>
              <button type="button" class="qty-btn inc" aria-label="Increase ${this.escapeHtml(product.name)} quantity" title="Increase">${icon('plus', 'ui-icon--sm')}</button>
            </div>
          ` : `
            <button type="button" class="btn btn-primary btn-sm catalog-add-btn">${icon('plus', 'ui-icon--sm')}<span>Add</span></button>
          `}
        </div>
      `;

      if (inCartQty > 0 && existing) {
        card.querySelector('.qty-btn.dec')?.addEventListener('click', () => {
          this.app.adjustQuantity(existing.id, -1);
          this.renderCatalogPage();
        });
        card.querySelector('.qty-btn.inc')?.addEventListener('click', () => {
          this.app.adjustQuantity(existing.id, 1);
          this.renderCatalogPage();
        });
      } else {
        card.querySelector('.catalog-add-btn')?.addEventListener('click', () => {
          if (this.app?.syncManager?.isReadOnly?.()) {
            this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
            return;
          }
          const newItem = {
            id: crypto.randomUUID(),
            name: product.name,
            category: product.category,
            quantity: 1,
            unit: displaySize,
            productId: product.id,
            completed: false,
          };
          this.app.shoppingList.add(newItem);
          this.render();
          this.showToast(`Added ${product.name}`, 'success');
        });
      }
      grid.appendChild(card);
    }
  }

  renderBudgetInsights() {
    const totalEl = document.getElementById('insightTotal');
    const capEl = document.getElementById('insightCap');
    const countEl = document.getElementById('insightCount');
    const metaEl = document.getElementById('insightBudgetMeta');
    const capStatusEl = document.getElementById('insightCapStatus');
    const unpricedEl = document.getElementById('insightUnpricedNote');
    const swapsSectionEl = document.getElementById('budgetSwapsSection');
    const swapsListEl = document.getElementById('budgetSwapsList');
    const listEl = document.getElementById('categoryBreakdownList');
    if (!this.app?.shoppingList || !this.app?.productCatalog) return;

    const summary = this.app.recommendationEngine?.getBudgetSummary?.();
    const estimatedTotal = summary
      ? summary.estimatedTotalUsd
      : this.app.shoppingList.getEstimatedTotal(this.app.productCatalog);

    if (totalEl) totalEl.textContent = this.formatPrice(estimatedTotal);
    if (metaEl && summary) {
      metaEl.textContent = `Remaining: ${this.formatPrice(summary.remainingListEstimatedTotalUsd)} • Completed: ${this.formatPrice(summary.completedEstimatedTotalUsd)}`;
    }

    if (capEl) {
      if (summary && summary.rawBudgetCapUsd !== null) {
        capEl.textContent = this.formatPrice(summary.rawBudgetCapUsd);
      } else {
        capEl.textContent = translate('noCapSet', this.currentLanguage);
      }
    }

    if (capStatusEl) {
      capStatusEl.classList.remove('is-warning', 'is-over');
      if (!summary || summary.status === 'no_cap') {
        capStatusEl.textContent = '';
      } else if (summary.status === 'over_budget') {
        capStatusEl.textContent = `${translate('overBudgetByLabel', this.currentLanguage)} ${this.formatPrice(summary.overspendUsd)}`;
        capStatusEl.classList.add('is-over');
      } else if (summary.status === 'near_limit') {
        capStatusEl.textContent = `${translate('nearLimitLabel', this.currentLanguage)} (${this.formatPrice(summary.headroomUsd)})`;
        capStatusEl.classList.add('is-warning');
      } else {
        capStatusEl.textContent = `${this.formatPrice(summary.headroomUsd)} ${translate('remainingLabel', this.currentLanguage)}`;
      }
    }

    if (countEl) countEl.textContent = String(this.app.shoppingList.totalItems);
    if (unpricedEl) {
      if (summary && summary.unpricedItemCount > 0) {
        unpricedEl.hidden = false;
        unpricedEl.textContent = `${summary.unpricedItemCount} unpriced (${summary.unpricedItemNames.slice(0, 3).join(', ')})`;
      } else {
        unpricedEl.hidden = true;
        unpricedEl.textContent = '';
      }
    }

    if (swapsSectionEl && swapsListEl) {
      const swaps = this.app.recommendationEngine?.getBudgetSwaps?.({ limit: 4 }) || [];
      if (swaps.length === 0) {
        swapsSectionEl.hidden = true;
        swapsListEl.innerHTML = '';
      } else {
        swapsSectionEl.hidden = false;
        swapsListEl.innerHTML = '';
        for (const swap of swaps) {
          const row = document.createElement('div');
          row.className = 'budget-swap-row';
          row.innerHTML = `
            <div class="budget-swap-info">
              <div class="budget-swap-title">${this.escapeHtml(swap.currentItem.name)} → ${this.escapeHtml(swap.replacementProduct.name)}</div>
              <div class="budget-swap-meta">
                <span>${this.escapeHtml(this.formatPrice(swap.currentCostUsd))} → ${this.escapeHtml(this.formatPrice(swap.replacementCostUsd))}</span>
                <span class="budget-swap-savings"> • Save ${this.escapeHtml(this.formatPrice(swap.savingsUsd))}</span>
              </div>
            </div>
            <button type="button" class="btn btn-primary btn-sm budget-swap-btn">${this.escapeHtml(translate('swapBtn', this.currentLanguage))}</button>
          `;
          row.querySelector('.budget-swap-btn')?.addEventListener('click', () => {
            this.app.applyBudgetSwap?.(swap);
          });
          swapsListEl.appendChild(row);
        }
      }
    }

    if (!listEl) return;
    const byCategory = new Map();
    for (const item of this.app.shoppingList.getAll()) {
      const matched = item.productId
        ? this.app.productCatalog.getById(item.productId)
        : this.app.productCatalog.findBestMatch(item.name);
      const estimated = typeof this.app.productCatalog.estimateItemPrice === 'function'
        ? this.app.productCatalog.estimateItemPrice(item, matched)
        : (matched && typeof matched.price === 'number' ? matched.price * item.quantity : null);
      const cost = typeof estimated === 'number' && Number.isFinite(estimated) ? estimated : 0;
      if (cost <= 0) continue;
      const cat = item.category || 'Other';
      byCategory.set(cat, (byCategory.get(cat) || 0) + cost);
    }
    listEl.innerHTML = '';
    if (byCategory.size === 0) {
      listEl.innerHTML = '<p class="no-results">Add priced items to your list to see category spend.</p>';
      return;
    }
    const maxSpend = Math.max(...byCategory.values(), 0.01);
    for (const [cat, usdSpend] of [...byCategory.entries()].sort((a, b) => b[1] - a[1])) {
      const row = document.createElement('div');
      row.className = 'breakdown-row';
      const pct = Math.min(100, Math.round((usdSpend / maxSpend) * 100));
      row.innerHTML = `
        <div class="breakdown-meta">
          <span>${this.escapeHtml(cat)}</span>
          <span>${this.escapeHtml(this.formatPrice(usdSpend))}</span>
        </div>
        <div class="breakdown-track">
          <div class="breakdown-fill" data-pct="${pct}"></div>
        </div>
      `;
      row.querySelector('.breakdown-fill').style.width = `${pct}%`;
      listEl.appendChild(row);
    }
  }

  renderWeeklyPlan(plan = this.app?.recommendationEngine?.getWeeklyPlan?.()) {
    const sectionEl = document.getElementById('weeklyPlanSection');
    const staleEl = document.getElementById('weeklyPlanStaleNote');
    const summaryEl = document.getElementById('weeklyPlanSummary');
    const unpricedEl = document.getElementById('weeklyPlanUnpricedNote');
    const listEl = document.getElementById('weeklyPlanList');
    const approveBtn = document.getElementById('approveWeeklyPlanBtn');
    if (!sectionEl || !listEl || !summaryEl) return;

    if (!plan) {
      sectionEl.hidden = true;
      listEl.innerHTML = '';
      summaryEl.innerHTML = '';
      if (staleEl) {
        staleEl.hidden = true;
        staleEl.textContent = '';
      }
      if (unpricedEl) {
        unpricedEl.hidden = true;
        unpricedEl.textContent = '';
      }
      return;
    }

    const lang = this.currentLanguage;
    sectionEl.hidden = false;

    if (staleEl) {
      if (plan.isStale) {
        staleEl.hidden = false;
        staleEl.textContent = translate('weeklyPlanStaleNote', lang);
      } else {
        staleEl.hidden = true;
        staleEl.textContent = '';
      }
    }

    let budgetChipHtml = '';
    if (plan.budgetCapUsd !== null && Number.isFinite(plan.budgetCapUsd)) {
      if (plan.budgetStatus === 'over_budget') {
        budgetChipHtml = `<span class="weekly-plan-budget-chip is-over">${this.escapeHtml(translate('overBudgetByLabel', lang))} ${this.escapeHtml(this.formatPrice(plan.overspendUsd))}</span>`;
      } else if (plan.budgetStatus === 'near_limit') {
        budgetChipHtml = `<span class="weekly-plan-budget-chip is-warning">${this.escapeHtml(translate('nearLimitLabel', lang))} (${this.escapeHtml(this.formatPrice(plan.headroomUsd))})</span>`;
      } else {
        budgetChipHtml = `<span class="weekly-plan-budget-chip">${this.escapeHtml(this.formatPrice(plan.headroomUsd))} ${this.escapeHtml(translate('remainingLabel', lang))}</span>`;
      }
    }

    summaryEl.innerHTML = `
      <div class="weekly-plan-metric"><span>${this.escapeHtml(translate('weeklyPlanCostLabel', lang))}</span><strong>${this.escapeHtml(this.formatPrice(plan.planEstimatedTotalUsd))}</strong></div>
      <div class="weekly-plan-metric"><span>${this.escapeHtml(translate('weeklyPlanExistingLabel', lang))}</span><strong>${this.escapeHtml(this.formatPrice(plan.existingListEstimatedTotalUsd))}</strong></div>
      <div class="weekly-plan-metric"><span>${this.escapeHtml(translate('weeklyPlanProjectedLabel', lang))}</span><strong>${this.escapeHtml(this.formatPrice(plan.projectedListTotalUsd))}</strong></div>
      ${budgetChipHtml}
    `;

    if (unpricedEl) {
      if (plan.unpricedItemCount > 0) {
        unpricedEl.hidden = false;
        unpricedEl.textContent = formatMessage('weeklyPlanUnpricedNote', {
          count: plan.unpricedItemCount,
          names: plan.unpricedItemNames.join(', ')
        }, lang);
      } else {
        unpricedEl.hidden = true;
        unpricedEl.textContent = '';
      }
    }

    listEl.innerHTML = '';
    if (!plan.items || plan.items.length === 0) {
      listEl.innerHTML = `<p class="weekly-plan-empty">${this.escapeHtml(translate('weeklyPlanEmpty', lang))}</p>`;
      if (approveBtn) approveBtn.disabled = true;
      return;
    }

    for (const item of plan.items) {
      const row = document.createElement('div');
      row.className = `weekly-plan-item ${item.included ? '' : 'is-excluded'}`;
      row.dataset.planItemId = item.id;

      const signalsHtml = (item.signalLabels || []).map((label, idx) => {
        const sigType = item.signals?.[idx] || 'history';
        return `<span class="suggestion-badge suggestion-badge--${this.escapeHtml(sigType)}">${this.escapeHtml(label)}</span>`;
      }).join('');

      const priceText = item.estimatedTotalUsd !== null
        ? this.formatPrice(item.estimatedTotalUsd)
        : translate('priceUnavailable', lang);

      const swapsHtml = (item.swapOptions || []).map((opt) => {
        const swapLabel = formatMessage('weeklyPlanSwapTo', {
          name: opt.name,
          savings: this.formatPrice(opt.savingsTotalUsd)
        }, lang);
        return `<button type="button" class="btn btn-ghost btn-sm weekly-plan-swap-btn" data-product-id="${this.escapeHtml(String(opt.productId))}">${this.escapeHtml(swapLabel)}</button>`;
      }).join('');

      row.innerHTML = `
        <label class="weekly-plan-check-wrap">
          <input type="checkbox" class="weekly-plan-item-check" aria-label="Include ${this.escapeHtml(item.name)} in weekly plan">
        </label>
        <div class="weekly-plan-item-info">
          <div class="weekly-plan-item-title">
            <span class="weekly-plan-item-name">${this.escapeHtml(item.name)}</span>
            <span class="weekly-plan-item-unit">${this.escapeHtml(item.unit)}</span>
          </div>
          <div class="weekly-plan-item-meta">
            <span class="suggestion-signals">${signalsHtml}</span>
            <span class="weekly-plan-item-reason">${this.escapeHtml(item.reason)}</span>
          </div>
          ${swapsHtml ? `<div class="weekly-plan-swap-row">${swapsHtml}</div>` : ''}
        </div>
        <div class="weekly-plan-item-controls">
          <span class="weekly-plan-item-price">${this.escapeHtml(priceText)}</span>
          <input type="number" class="weekly-plan-qty-input" min="1" step="any" value="${this.escapeHtml(String(item.quantity))}" aria-label="Quantity for ${this.escapeHtml(item.name)}">
          <button type="button" class="btn btn-ghost btn-sm weekly-plan-remove-btn" aria-label="${this.escapeHtml(translate('weeklyPlanRemoveBtn', lang))}: ${this.escapeHtml(item.name)}">${this.escapeHtml(translate('weeklyPlanRemoveBtn', lang))}</button>
        </div>
      `;

      const checkbox = row.querySelector('.weekly-plan-item-check');
      if (checkbox) {
        checkbox.checked = Boolean(item.included);
        checkbox.addEventListener('change', () => {
          this.app?.toggleWeeklyPlanItem?.(item.id, checkbox.checked);
        });
      }

      const qtyInput = row.querySelector('.weekly-plan-qty-input');
      qtyInput?.addEventListener('change', () => {
        const parsed = Number(qtyInput.value);
        if (!Number.isFinite(parsed) || parsed < 1) {
          qtyInput.value = String(item.quantity);
          this.showToast('Quantity must be at least 1.', 'warning');
          return;
        }
        this.app?.updateWeeklyPlanItemQuantity?.(item.id, parsed);
      });

      row.querySelectorAll('.weekly-plan-swap-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.app?.swapWeeklyPlanItem?.(item.id, btn.dataset.productId);
        });
      });

      row.querySelector('.weekly-plan-remove-btn')?.addEventListener('click', () => {
        this.app?.removeWeeklyPlanItem?.(item.id);
      });

      listEl.appendChild(row);
    }

    if (approveBtn) {
      approveBtn.disabled = plan.includedCount === 0;
    }
  }

  renderDashboard() {
    const basketValEl = document.getElementById('dashBasketValue');
    const basketSubEl = document.getElementById('dashBasketSub');
    const spendValEl = document.getElementById('dashSpendValue');
    const spendSubEl = document.getElementById('dashSpendSub');
    const dealsValEl = document.getElementById('dashDealsValue');
    const dealsSubEl = document.getElementById('dashDealsSub');
    const remValEl = document.getElementById('dashRemindersValue');
    const remSubEl = document.getElementById('dashRemindersSub');

    const totalItems = this.app?.shoppingList?.totalItems || 0;
    const completedCount = this.app?.shoppingList?.completedCount || 0;
    const summary = this.app?.recommendationEngine?.getBudgetSummary?.();
    const estimatedTotal = summary
      ? summary.estimatedTotalUsd
      : (this.app?.shoppingList?.getEstimatedTotal?.(this.app.productCatalog) || 0);

    if (basketValEl) {
      basketValEl.textContent = `${totalItems} item${totalItems === 1 ? '' : 's'}`;
    }
    if (basketSubEl) {
      basketSubEl.textContent = `${completedCount} ${translate('itemsCompletedLabel', this.currentLanguage)}`;
    }
    if (spendValEl) {
      spendValEl.textContent = this.formatPrice(estimatedTotal);
    }
    if (spendSubEl) {
      spendSubEl.classList.remove('is-warning', 'is-over');
      const capUsd = summary?.rawBudgetCapUsd ?? null;
      if (capUsd !== null && Number.isFinite(capUsd) && capUsd > 0) {
        if (summary.status === 'over_budget') {
          spendSubEl.textContent = `${translate('overByLabel', this.currentLanguage)} ${this.formatPrice(summary.overspendUsd)}`;
          spendSubEl.classList.add('is-over');
        } else {
          spendSubEl.textContent = `${this.formatPrice(summary.headroomUsd)} ${translate('remainingLabel', this.currentLanguage)}`;
          if (summary.status === 'near_limit') {
            spendSubEl.classList.add('is-warning');
          }
        }
      } else {
        spendSubEl.textContent = translate('noCapSet', this.currentLanguage);
      }
    }

    const matchedWeekly = this.app?.offerEngine?.getMatchedWeeklyOffers?.({
      shoppingList: this.app.shoppingList,
      recommendationEngine: this.app.recommendationEngine,
      regionCode: this.currentRegion,
    }) || null;
    if (dealsValEl && this.app?.productCatalog) {
      let dealsCount = matchedWeekly ? matchedWeekly.offers.length : 0;
      if (!matchedWeekly) {
        const products = this.app.productCatalog.getAll?.() || [];
        if (typeof this.app.productCatalog.getDeal === 'function') {
          for (const p of products) {
            if (this.app.productCatalog.getDeal(p, this.currentRegion)) dealsCount += 1;
          }
        }
      }
      dealsValEl.textContent = `${dealsCount} deal${dealsCount === 1 ? '' : 's'}`;
    }
    if (dealsSubEl) {
      const matchedCount = (matchedWeekly?.matchedOnListCount || 0) + (matchedWeekly?.matchedRestockCount || 0);
      dealsSubEl.textContent = matchedCount > 0
        ? `${matchedCount} matched to basket/restock`
        : translate('dashBrowseCatalog', this.currentLanguage);
    }

    if (remValEl) {
      const reminders = this.app?.recommendationEngine?.getReplenishmentReminders?.() || [];
      remValEl.textContent = `${reminders.length} due`;
    }
    if (remSubEl) {
      remSubEl.textContent = translate('dashTapToPlan', this.currentLanguage);
    }
  }

  initMovableBasket() {
    this._basketOpen = false;
    this._basketPos = null;
    this._suppressNextBasketClick = false;

    try {
      const saved = localStorage.getItem('voice_shopping_basket_pos');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
          this._basketPos = { x: parsed.x, y: parsed.y };
        }
      }
    } catch {
      // Ignore storage errors
    }

    const btn = document.getElementById('floatingBasketBtn');
    const panel = document.getElementById('movableBasketPanel');
    const header = document.getElementById('movableBasketHeader');

    const savePos = () => {
      if (!this._basketPos) return;
      try {
        localStorage.setItem('voice_shopping_basket_pos', JSON.stringify(this._basketPos));
      } catch {
        // Ignore storage errors
      }
    };

    if (btn) {
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;
      let origX = 0;
      let origY = 0;

      btn.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const rect = btn.getBoundingClientRect();
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        origX = rect.left;
        origY = rect.top;
        btn.setPointerCapture?.(e.pointerId);
      });

      btn.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (!moved && Math.hypot(dx, dy) < 6) return;
        moved = true;
        btn.classList.add('is-dragging');
        this._basketPos = this._clampBasketPosition(btn, { x: origX + dx, y: origY + dy });
        this._applyBasketPositions();
      });

      const endBtnDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        btn.classList.remove('is-dragging');
        btn.releasePointerCapture?.(e.pointerId);
        if (moved) {
          savePos();
          this._suppressNextBasketClick = true;
          setTimeout(() => { this._suppressNextBasketClick = false; }, 100);
        }
      };

      btn.addEventListener('pointerup', endBtnDrag);
      btn.addEventListener('pointercancel', endBtnDrag);
      btn.addEventListener('click', () => {
        if (this._suppressNextBasketClick) {
          this._suppressNextBasketClick = false;
          return;
        }
        this.toggleMovableBasket();
      });
    }

    if (header && panel) {
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origX = 0;
      let origY = 0;

      header.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target instanceof Element && e.target.closest('button, input, a')) return;
        const rect = panel.getBoundingClientRect();
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origX = rect.left;
        origY = rect.top;
        header.setPointerCapture?.(e.pointerId);
      });

      header.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        this._basketPos = this._clampBasketPosition(panel, { x: origX + dx, y: origY + dy });
        this._applyBasketPositions();
      });

      const endHeaderDrag = (e) => {
        if (!dragging) return;
        dragging = false;
        header.releasePointerCapture?.(e.pointerId);
        savePos();
      };

      header.addEventListener('pointerup', endHeaderDrag);
      header.addEventListener('pointercancel', endHeaderDrag);
    }

    if (!this._basketResizeBound && typeof window?.addEventListener === 'function') {
      this._basketResizeBound = true;
      window.addEventListener('resize', () => {
        if (!this._basketPos) return;
        const target = (this._basketOpen && panel && !panel.hidden) ? panel : btn;
        if (target) {
          this._basketPos = this._clampBasketPosition(target, this._basketPos);
          this._applyBasketPositions();
        }
      });
    }

    this._applyBasketPositions();
  }

  _clampBasketPosition(el, pos) {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const rect = el?.getBoundingClientRect?.() || { width: 160, height: 48 };
    const w = rect.width > 0 ? rect.width : 160;
    const h = rect.height > 0 ? rect.height : 48;
    const margin = 8;
    const maxX = Math.max(margin, vw - w - margin);
    const maxY = Math.max(margin, vh - h - margin);
    return {
      x: Math.round(Math.min(maxX, Math.max(margin, pos.x))),
      y: Math.round(Math.min(maxY, Math.max(margin, pos.y)))
    };
  }

  _applyBasketPositions() {
    const btn = document.getElementById('floatingBasketBtn');
    const panel = document.getElementById('movableBasketPanel');

    if (!this._basketPos) {
      for (const el of [btn, panel]) {
        if (!el) continue;
        el.style.left = '';
        el.style.top = '';
        el.style.right = '';
        el.style.bottom = '';
      }
      return;
    }

    if (btn) {
      const clampedBtn = this._clampBasketPosition(btn, this._basketPos);
      btn.style.left = `${clampedBtn.x}px`;
      btn.style.top = `${clampedBtn.y}px`;
      btn.style.right = 'auto';
      btn.style.bottom = 'auto';
    }
    if (panel && !panel.hidden) {
      const clampedPanel = this._clampBasketPosition(panel, this._basketPos);
      panel.style.left = `${clampedPanel.x}px`;
      panel.style.top = `${clampedPanel.y}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    }
  }

  resetMovableBasketPosition() {
    this._basketPos = null;
    try {
      localStorage.removeItem('voice_shopping_basket_pos');
    } catch {
      // Ignore storage errors
    }
    this._applyBasketPositions();
  }

  toggleMovableBasket(isOpen) {
    const btn = document.getElementById('floatingBasketBtn');
    const panel = document.getElementById('movableBasketPanel');
    if (!panel) return;
    const shouldOpen = typeof isOpen === 'boolean' ? isOpen : !this._basketOpen;
    this._basketOpen = shouldOpen;
    panel.hidden = !shouldOpen;
    if (btn) btn.setAttribute('aria-expanded', String(shouldOpen));
    if (shouldOpen) {
      this.renderMovableBasket();
      this._applyBasketPositions();
    }
  }

  renderMovableBasket() {
    const countEl = document.getElementById('floatingBasketCount');
    const totalEl = document.getElementById('floatingBasketTotal');
    const badgeEl = document.getElementById('movableBasketCountBadge');
    const summaryEl = document.getElementById('movableBasketSummary');
    const itemsEl = document.getElementById('movableBasketItems');

    const totalItems = this.app?.shoppingList?.totalItems || 0;
    const completedCount = this.app?.shoppingList?.completedCount || 0;
    const summary = this.app?.recommendationEngine?.getBudgetSummary?.();
    const estimatedTotal = summary
      ? summary.estimatedTotalUsd
      : (this.app?.shoppingList?.getEstimatedTotal?.(this.app.productCatalog) || 0);
    const formattedTotal = this.formatPrice(estimatedTotal);

    if (countEl) countEl.textContent = String(totalItems);
    if (totalEl) totalEl.textContent = formattedTotal;
    if (badgeEl) badgeEl.textContent = String(totalItems);
    if (summaryEl) {
      summaryEl.textContent = `${formattedTotal} • ${completedCount}/${totalItems} ${translate('itemsCompletedLabel', this.currentLanguage)}`;
    }
    const clearDoneBtn = document.getElementById('movableBasketClearDoneBtn');
    if (clearDoneBtn) {
      clearDoneBtn.disabled = completedCount === 0;
    }
    const budgetWrap = document.getElementById('movableBasketBudget');
    const budgetBar = document.getElementById('movableBasketBudgetBar');
    const budgetPctEl = document.getElementById('movableBasketBudgetPct');
    const budgetLabelEl = document.getElementById('movableBasketBudgetLabel');
    if (budgetWrap && budgetBar && budgetPctEl) {
      const capUsd = summary?.rawBudgetCapUsd ?? null;
      if (capUsd !== null && Number.isFinite(capUsd) && capUsd > 0) {
        const pct = Math.min(100, Math.round((estimatedTotal / capUsd) * 100));
        budgetWrap.hidden = false;
        budgetBar.style.width = `${pct}%`;
        budgetBar.classList.toggle('is-over', summary.status === 'over_budget');
        budgetBar.classList.toggle('is-warning', summary.status === 'near_limit');
        budgetPctEl.textContent = `${pct}%`;
        if (budgetLabelEl) {
          budgetLabelEl.textContent = `Budget: ${this.formatPrice(estimatedTotal)} / ${this.formatPrice(capUsd)}`;
        }
      } else {
        budgetWrap.hidden = true;
      }
    }

    if (!itemsEl) return;
    itemsEl.innerHTML = '';

    const items = this.app?.shoppingList?.getAll?.() || [];
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'movable-basket-empty';
      empty.textContent = translate('movableBasketEmpty', this.currentLanguage);
      itemsEl.appendChild(empty);
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = `movable-basket-row${item.completed ? ' is-completed' : ''}`;
      row.dataset.id = item.id;

      const checkLabel = document.createElement('label');
      checkLabel.className = 'item-checkbox-wrap';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'item-checkbox';
      checkbox.checked = Boolean(item.completed);
      checkbox.setAttribute('aria-label', `Mark ${item.name} as completed`);
      checkbox.addEventListener('change', () => {
        this.app.toggleItemCompleted(item.id);
      });
      const checkCustom = document.createElement('span');
      checkCustom.className = 'checkbox-custom';
      checkLabel.append(checkbox, checkCustom);

      const info = document.createElement('div');
      info.className = 'movable-basket-row-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'movable-basket-row-name';
      nameEl.textContent = item.name;
      const metaEl = document.createElement('span');
      metaEl.className = 'movable-basket-row-meta';
      const matched = item.productId
        ? this.app.productCatalog?.getById?.(item.productId)
        : this.app.productCatalog?.findBestMatch?.(item.name);
      const estUsd = typeof this.app.productCatalog?.estimateItemPrice === 'function'
        ? this.app.productCatalog.estimateItemPrice(item, matched)
        : (matched && typeof matched.price === 'number' ? matched.price * item.quantity : null);
      const priceSuffix = typeof estUsd === 'number' ? ` • ${this.formatPrice(estUsd)}` : '';
      metaEl.textContent = `${item.quantity} ${item.unit || ''}${priceSuffix}`.trim();
      info.append(nameEl, metaEl);

      const stepper = document.createElement('div');
      stepper.className = 'item-qty-stepper';
      const decBtn = document.createElement('button');
      decBtn.type = 'button';
      decBtn.className = 'qty-btn dec';
      decBtn.setAttribute('aria-label', `Decrease ${item.name} quantity`);
      decBtn.textContent = '−';
      decBtn.addEventListener('click', () => this.app.adjustQuantity(item.id, -1));

      const qtyVal = document.createElement('span');
      qtyVal.className = 'item-qty';
      qtyVal.textContent = String(item.quantity);

      const incBtn = document.createElement('button');
      incBtn.type = 'button';
      incBtn.className = 'qty-btn inc';
      incBtn.setAttribute('aria-label', `Increase ${item.name} quantity`);
      incBtn.textContent = '+';
      incBtn.addEventListener('click', () => this.app.adjustQuantity(item.id, 1));
      stepper.append(decBtn, qtyVal, incBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn delete';
      delBtn.setAttribute('aria-label', `Remove ${item.name}`);
      delBtn.title = 'Remove';
      delBtn.innerHTML = icon('trash', 'ui-icon--sm');
      delBtn.addEventListener('click', () => {
        if (this.app?.syncManager?.isReadOnly?.()) {
          this.showToast(translate('readOnlyViewerNote', this.currentLanguage), 'warning');
          return;
        }
        const deletedItem = { ...item };
        this.app.shoppingList.remove(item.id);
        this.renderShoppingList();
        this.app.updateSuggestions();
        this.showToast(`Removed ${item.name}`, 'success', () => {
          this.app.shoppingList.undo();
          this.renderShoppingList();
          this.app.updateSuggestions();
          this.showToast(`Restored ${deletedItem.name}`, 'info');
        });
      });

      row.append(checkLabel, info, stepper, delBtn);
      itemsEl.appendChild(row);
    }
  }

  renderWeeklyOffersBanner(matchedWeekly) {
    const banner = document.getElementById('weeklyOffersBanner');
    if (!banner) return;
    if (!matchedWeekly || !matchedWeekly.offers || matchedWeekly.offers.length === 0) {
      banner.hidden = true;
      banner.innerHTML = '';
      return;
    }

    banner.hidden = false;
    banner.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'weekly-offers-banner-head';

    const title = document.createElement('h3');
    title.textContent = `${translate('weeklyOffersTitle', this.currentLanguage)} (${matchedWeekly.weekWindow.dateRangeLabel})`;

    const meta = document.createElement('span');
    meta.className = 'weekly-offers-meta';
    const matchedCount = matchedWeekly.matchedOnListCount + matchedWeekly.matchedRestockCount;
    if (matchedCount > 0) {
      meta.textContent = `${matchedCount} matched • est. ${this.formatPrice(matchedWeekly.potentialSavingsUsd)} savings`;
    } else {
      meta.textContent = `${matchedWeekly.offers.length} active offers`;
    }
    head.append(title, meta);
    banner.appendChild(head);

    const chipsWrap = document.createElement('div');
    chipsWrap.className = 'weekly-offers-chips';

    for (const offer of matchedWeekly.offers.slice(0, 6)) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'weekly-offer-chip';
      const tag = offer.matchType === 'on_list'
        ? translate('matchedToBasketBadge', this.currentLanguage)
        : offer.matchType === 'restock_due'
          ? translate('matchedToRestockBadge', this.currentLanguage)
          : translate('weeklySpotlightBadge', this.currentLanguage);
      chip.textContent = `${offer.name} • ${offer.badge} (${tag})`;
      chip.addEventListener('click', () => {
        if (offer.matchType === 'on_list') {
          this.setPage('studio');
          return;
        }
        this.app?.addOfferProduct?.(offer);
      });
      chipsWrap.appendChild(chip);
    }

    banner.appendChild(chipsWrap);
  }

  updateNotificationBadge() {
    const badge = document.getElementById('notifBadge');
    const modalBadge = document.getElementById('notificationsUnreadBadge');
    const toggleBtn = document.getElementById('notificationsToggle');
    const mgr = this.app?.notificationManager;
    const count = mgr ? mgr.getUnreadCount({ regionCode: this.currentRegion, currencyCode: this.currentCurrency, formatPrice: (usd) => this.formatPrice(usd) }) : 0;
    if (badge) {
      badge.hidden = count === 0;
      badge.textContent = count > 99 ? '99+' : String(count);
    }
    if (modalBadge) {
      modalBadge.textContent = String(count);
    }
    if (toggleBtn) {
      const baseTitle = translate('notificationsTitle', this.currentLanguage);
      toggleBtn.setAttribute('aria-label', count > 0 ? `${baseTitle} (${count})` : baseTitle);
    }
  }

  toggleNotificationsModal(isOpen) {
    const modal = document.getElementById('notificationsModal');
    if (!modal) return;
    const shouldOpen = typeof isOpen === 'boolean' ? isOpen : !modal.classList.contains('open');
    if (shouldOpen) {
      this.renderNotifications();
    }
    this._setModalVisibility(modal, shouldOpen, '#closeNotificationsModal');
  }

  renderNotifications() {
    const listEl = document.getElementById('notificationsList');
    const toggleEl = document.getElementById('browserNotifToggle');
    const statusEl = document.getElementById('browserNotifStatus');
    const markAllBtn = document.getElementById('markAllReadBtn');
    const clearBtn = document.getElementById('clearNotificationsBtn');
    const mgr = this.app?.notificationManager;
    if (!listEl || !mgr) return;

    const options = {
      regionCode: this.currentRegion,
      currencyCode: this.currentCurrency,
      formatPrice: (usd) => this.formatPrice(usd),
    };
    const items = mgr.getNotifications(options);
    const unreadCount = items.filter((n) => !n.read).length;

    const badge = document.getElementById('notifBadge');
    const modalBadge = document.getElementById('notificationsUnreadBadge');
    if (badge) {
      badge.hidden = unreadCount === 0;
      badge.textContent = unreadCount > 99 ? '99+' : String(unreadCount);
    }
    if (modalBadge) modalBadge.textContent = String(unreadCount);
    if (markAllBtn) markAllBtn.disabled = unreadCount === 0;
    if (clearBtn) clearBtn.disabled = items.length === 0;

    if (toggleEl) {
      const supported = mgr.isBrowserSupported();
      const perm = mgr.getPermissionStatus();
      toggleEl.disabled = !supported || perm === 'denied';
      toggleEl.checked = supported && perm === 'granted' && mgr.isBrowserAlertsEnabled();
      if (statusEl) {
        if (!supported) {
          statusEl.textContent = 'Browser notifications are not supported in this environment.';
        } else if (perm === 'denied') {
          statusEl.textContent = 'Browser notifications are blocked in site settings.';
        } else if (perm === 'granted' && mgr.isBrowserAlertsEnabled()) {
          statusEl.textContent = 'Browser alerts enabled for high-priority restock and budget alerts.';
        } else {
          statusEl.textContent = '';
        }
      }
    }

    listEl.innerHTML = '';
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'no-results';
      empty.textContent = translate('notificationsEmpty', this.currentLanguage);
      listEl.appendChild(empty);
      return;
    }

    const typeLabels = {
      restock: translate('notifTypeRestock', this.currentLanguage),
      offer: translate('notifTypeOffer', this.currentLanguage),
      budget: translate('notifTypeBudget', this.currentLanguage),
    };

    for (const notif of items) {
      const card = document.createElement('div');
      card.className = `notification-item${notif.read ? ' is-read' : ''}`;
      card.dataset.notifId = notif.id;

      const head = document.createElement('div');
      head.className = 'notification-item-head';
      const typeBadge = document.createElement('span');
      typeBadge.className = `notification-type-badge notification-type-badge--${notif.type}`;
      typeBadge.textContent = typeLabels[notif.type] || notif.type;
      head.appendChild(typeBadge);

      const title = document.createElement('div');
      title.className = 'notification-title';
      title.textContent = notif.title;

      const msg = document.createElement('div');
      msg.className = 'notification-message';
      msg.textContent = notif.message;

      const actions = document.createElement('div');
      actions.className = 'notification-actions';

      if (notif.actionLabel) {
        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = 'btn btn-primary btn-sm notification-action-btn';
        actionBtn.textContent = notif.actionLabel;
        actionBtn.addEventListener('click', () => {
          mgr.markRead(notif.id);
          if (notif.actionType === 'add_reminder' && notif.actionPayload) {
            this.app.addReminderItem(notif.actionPayload);
          } else if (notif.actionType === 'add_offer' && notif.actionPayload) {
            this.app.addOfferProduct?.(notif.actionPayload);
          } else if (notif.actionType === 'view_deals') {
            this.catalogDealsOnly = true;
            const cb = document.getElementById('catalogDealsOnly');
            if (cb) cb.checked = true;
            this.setPage('catalog');
            this.toggleNotificationsModal(false);
            return;
          } else if (notif.actionType === 'view_budget') {
            this.setPage('budget');
            this.toggleNotificationsModal(false);
            return;
          }
          this.renderNotifications();
          this.updateNotificationBadge();
        });
        actions.appendChild(actionBtn);
      }

      if (!notif.read) {
        const readBtn = document.createElement('button');
        readBtn.type = 'button';
        readBtn.className = 'btn btn-ghost btn-sm notification-read-btn';
        readBtn.textContent = 'Mark read';
        readBtn.addEventListener('click', () => {
          mgr.markRead(notif.id);
          this.renderNotifications();
          this.updateNotificationBadge();
        });
        actions.appendChild(readBtn);
      }

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'btn btn-ghost btn-sm notification-dismiss-btn';
      dismissBtn.textContent = translate('dismissBtn', this.currentLanguage);
      dismissBtn.addEventListener('click', () => {
        mgr.dismiss(notif.id);
        this.renderNotifications();
        this.updateNotificationBadge();
      });
      actions.appendChild(dismissBtn);

      card.append(head, title, msg, actions);
      listEl.appendChild(card);
    }
  }

  renderVoiceCommandFeed(entries = []) {
    const feedEl = document.getElementById('voiceCommandFeed');
    if (!feedEl) return;
    const items = Array.isArray(entries) ? entries.slice(0, 6) : [];
    if (items.length === 0) {
      feedEl.hidden = true;
      feedEl.innerHTML = '';
      return;
    }

    feedEl.hidden = false;
    feedEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'voice-feed-header';
    const title = document.createElement('span');
    title.className = 'voice-feed-title';
    title.textContent = translate('voiceFeedTitle', this.currentLanguage);
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-ghost btn-sm voice-feed-clear-btn';
    clearBtn.textContent = translate('voiceFeedClearBtn', this.currentLanguage);
    clearBtn.addEventListener('click', () => {
      this.app?.clearVoiceCommandHistory?.();
    });
    header.append(title, clearBtn);
    feedEl.appendChild(header);

    const list = document.createElement('div');
    list.className = 'voice-feed-list';

    for (const entry of items) {
      const row = document.createElement('div');
      row.className = `voice-feed-item${entry.status === 'error' ? ' is-error' : ''}`;

      const copy = document.createElement('div');
      copy.className = 'voice-feed-copy';

      const cmdLine = document.createElement('div');
      cmdLine.className = 'voice-feed-command';
      const badge = document.createElement('span');
      badge.className = 'voice-feed-source';
      badge.textContent = entry.source === 'voice' ? 'Voice' : 'Text';
      const cmdText = document.createElement('span');
      cmdText.textContent = entry.command || '';
      cmdLine.append(badge, cmdText);
      copy.appendChild(cmdLine);

      if (entry.reply) {
        const replyLine = document.createElement('div');
        replyLine.className = 'voice-feed-reply';
        replyLine.textContent = entry.reply;
        copy.appendChild(replyLine);
      }

      const rerunBtn = document.createElement('button');
      rerunBtn.type = 'button';
      rerunBtn.className = 'btn btn-ghost btn-sm voice-feed-rerun-btn';
      rerunBtn.textContent = translate('voiceFeedRerunBtn', this.currentLanguage);
      rerunBtn.addEventListener('click', () => {
        const input = document.getElementById('textCommand');
        if (input) input.value = entry.command;
        this.app?.processCommand?.(entry.command, { source: 'text' });
      });

      row.append(copy, rerunBtn);
      list.appendChild(row);
    }

    feedEl.appendChild(list);
  }

  selectRecipe(recipeId) {
    if (!recipeId) return;
    this.selectedRecipeId = recipeId;
    this.selectedRecipeServings = null;
    this.selectedRecipeIngredientKeys = null;
    this.renderRecipeToCart();
  }

  renderRecipeToCart() {
    const sectionEl = document.getElementById('recipeToCartSection');
    const engine = this.app?.recipeEngine;
    if (!sectionEl || !engine) return;

    const recipes = engine.getRecipes({ regionCode: this.currentRegion });
    if (!recipes.length) {
      sectionEl.hidden = true;
      sectionEl.innerHTML = '';
      return;
    }
    sectionEl.hidden = false;

    if (!this.selectedRecipeId || !recipes.some((r) => r.id === this.selectedRecipeId)) {
      this.selectedRecipeId = recipes[0].id;
      this.selectedRecipeServings = recipes[0].baseServings;
      this.selectedRecipeIngredientKeys = null;
    }

    const plan = engine.buildRecipeCartPlan(this.selectedRecipeId, {
      servings: this.selectedRecipeServings,
      regionCode: this.currentRegion,
      selectedIngredientKeys: this.selectedRecipeIngredientKeys,
    });
    if (!plan) return;
    this.selectedRecipeServings = plan.servings;
    if (!this.selectedRecipeIngredientKeys) {
      this.selectedRecipeIngredientKeys = plan.items.filter((i) => i.selected).map((i) => i.key);
    }

    sectionEl.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'recipe-header';
    const titleWrap = document.createElement('div');
    const title = document.createElement('h3');
    title.textContent = translate('recipeToCartTitle', this.currentLanguage);
    const subtitle = document.createElement('p');
    subtitle.className = 'page-subtitle';
    subtitle.textContent = translate('recipeToCartSubtitle', this.currentLanguage);
    titleWrap.append(title, subtitle);
    header.appendChild(titleWrap);
    sectionEl.appendChild(header);

    const tabs = document.createElement('div');
    tabs.className = 'recipe-tabs';
    tabs.setAttribute('role', 'tablist');
    for (const r of recipes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `recipe-tab-btn${r.id === plan.recipe.id ? ' active' : ''}`;
      btn.dataset.recipeId = r.id;
      btn.textContent = r.name;
      btn.addEventListener('click', () => this.selectRecipe(r.id));
      tabs.appendChild(btn);
    }
    sectionEl.appendChild(tabs);

    const metaRow = document.createElement('div');
    metaRow.className = 'recipe-meta-row';
    const metaCopy = document.createElement('div');
    metaCopy.className = 'recipe-meta-copy';
    const summaryEl = document.createElement('p');
    summaryEl.className = 'recipe-summary';
    summaryEl.textContent = `${plan.recipe.summary} (${plan.recipe.prepTimeMin} min)`;
    metaCopy.appendChild(summaryEl);

    const servingsWrap = document.createElement('div');
    servingsWrap.className = 'recipe-servings-stepper';
    const servingsLabel = document.createElement('span');
    servingsLabel.className = 'recipe-servings-label';
    servingsLabel.textContent = translate('recipeServingsLabel', this.currentLanguage);
    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'qty-btn dec';
    decBtn.setAttribute('aria-label', 'Decrease servings');
    decBtn.textContent = '−';
    decBtn.disabled = plan.servings <= 1;
    decBtn.addEventListener('click', () => {
      this.selectedRecipeServings = Math.max(1, plan.servings - 1);
      this.renderRecipeToCart();
    });
    const servVal = document.createElement('span');
    servVal.className = 'recipe-servings-val';
    servVal.textContent = String(plan.servings);
    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'qty-btn inc';
    incBtn.setAttribute('aria-label', 'Increase servings');
    incBtn.textContent = '+';
    incBtn.addEventListener('click', () => {
      this.selectedRecipeServings = Math.min(12, plan.servings + 1);
      this.renderRecipeToCart();
    });
    servingsWrap.append(servingsLabel, decBtn, servVal, incBtn);
    metaRow.append(metaCopy, servingsWrap);
    sectionEl.appendChild(metaRow);

    const ingList = document.createElement('div');
    ingList.className = 'recipe-ingredients-list';
    for (const item of plan.items) {
      const row = document.createElement('label');
      row.className = `recipe-ingredient-row${item.inCart ? ' is-in-cart' : ''}`;

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'recipe-ingredient-check';
      cb.checked = Boolean(item.selected);
      cb.addEventListener('change', () => {
        const set = new Set(this.selectedRecipeIngredientKeys || []);
        if (cb.checked) set.add(item.key);
        else set.delete(item.key);
        this.selectedRecipeIngredientKeys = [...set];
        this.renderRecipeToCart();
      });

      const info = document.createElement('div');
      info.className = 'recipe-ingredient-info';
      const nameEl = document.createElement('span');
      nameEl.className = 'recipe-ingredient-name';
      nameEl.textContent = item.name;
      const qtyEl = document.createElement('span');
      qtyEl.className = 'recipe-ingredient-qty';
      qtyEl.textContent = `${item.quantity} × ${item.unit}`;
      info.append(nameEl, qtyEl);

      const right = document.createElement('div');
      right.className = 'recipe-ingredient-side';
      if (item.inCart) {
        const badge = document.createElement('span');
        badge.className = 'recipe-in-cart-badge';
        badge.textContent = translate('recipeInBasketBadge', this.currentLanguage);
        right.appendChild(badge);
      }
      if (item.lineTotalUsd !== null) {
        const priceEl = document.createElement('span');
        priceEl.className = 'recipe-ingredient-price';
        priceEl.textContent = this.formatPrice(item.lineTotalUsd);
        right.appendChild(priceEl);
      }

      row.append(cb, info, right);
      ingList.appendChild(row);
    }
    sectionEl.appendChild(ingList);

    const footer = document.createElement('div');
    footer.className = 'recipe-footer';
    const costNote = document.createElement('div');
    costNote.className = 'recipe-cost-note';
    costNote.textContent = plan.missingCount === 0
      ? translate('recipeAllInBasket', this.currentLanguage)
      : `Missing ${plan.missingCount}/${plan.totalCount} • Est. ${this.formatPrice(plan.missingCostUsd)} (Full: ${this.formatPrice(plan.totalCostUsd)})`;

    const actions = document.createElement('div');
    actions.className = 'recipe-footer-actions';

    const addMissingBtn = document.createElement('button');
    addMissingBtn.type = 'button';
    addMissingBtn.className = 'btn btn-primary btn-sm';
    addMissingBtn.id = 'recipeAddMissingBtn';
    addMissingBtn.textContent = translate('recipeAddMissingBtn', this.currentLanguage);
    addMissingBtn.disabled = plan.missingCount === 0;
    addMissingBtn.addEventListener('click', () => {
      this.app?.addRecipeToCart?.(plan.recipe.id, {
        servings: plan.servings,
        onlyMissing: true,
        selectedIngredientKeys: this.selectedRecipeIngredientKeys,
      });
    });

    const addAllBtn = document.createElement('button');
    addAllBtn.type = 'button';
    addAllBtn.className = 'btn btn-ghost btn-sm';
    addAllBtn.id = 'recipeAddAllBtn';
    addAllBtn.textContent = translate('recipeAddAllBtn', this.currentLanguage);
    addAllBtn.disabled = !this.selectedRecipeIngredientKeys?.length;
    addAllBtn.addEventListener('click', () => {
      this.app?.addRecipeToCart?.(plan.recipe.id, {
        servings: plan.servings,
        onlyMissing: false,
        selectedIngredientKeys: this.selectedRecipeIngredientKeys,
      });
    });

    actions.append(addMissingBtn, addAllBtn);
    footer.append(costNote, actions);
    sectionEl.appendChild(footer);
  }
}
