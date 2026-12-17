import { ShoppingList } from './shopping-list.js';
import { VoiceRecognition } from './voice-recognition.js';
import { HybridIntentParser } from './hybrid-parser.js';
import { ProductCatalog } from './product-catalog.js';
import { RecommendationEngine } from './recommendation-engine.js';
import { WeeklyOfferEngine } from './offer-engine.js';
import { NotificationManager } from './notification-manager.js';
import { RecipeEngine } from './recipe-engine.js';
import { UI } from './ui.js';
import { syncManager } from './sync-manager.js';
import { getRuntimeMode, initializeFirebase } from './firebase-bootstrap.js';
import { formatMessage, refreshDailyExchangeRates, translate } from './i18n.js';

function guardReadOnly(app) {
  if (!app?.syncManager?.isReadOnly?.()) return false;
  app.ui?.showToast?.(translate('readOnlyViewerNote', app.ui?.currentLanguage), 'warning');
  return true;
}

class App {
  constructor() {
    this.runtimeMode = getRuntimeMode();
    this.errorTracker = null;
    this.syncManager = syncManager;
    this.shoppingList = new ShoppingList(this.syncManager);
    this.productCatalog = new ProductCatalog();
    this.recommendationEngine = new RecommendationEngine(this.shoppingList, this.productCatalog, { syncManager: this.syncManager });
    this.offerEngine = new WeeklyOfferEngine(this.productCatalog);
    this.recipeEngine = new RecipeEngine(this.productCatalog, this.shoppingList);
    this.notificationManager = new NotificationManager({
      shoppingList: this.shoppingList,
      recommendationEngine: this.recommendationEngine,
      offerEngine: this.offerEngine
    });
    this.intentParser = new HybridIntentParser(this.productCatalog, {
      useMockLLM: this.runtimeMode !== 'cloud',
      llmEnabled: true,
      fallbackToLLM: true,
      apiEndpoint: '/api/parse-intent'
    });
    
    // Voice feedback & diagnostics state
    this.ttsEnabled = localStorage.getItem('voice_shopping_tts') !== 'false';
    this.continuousVoice = localStorage.getItem('voice_shopping_continuous') === 'true';
    this.lastIntent = null;
    this.activeCategory = 'All';
    this.itemSearchQuery = '';
    this.voiceCommandHistory = [];

    this.ui = new UI(this);
    this.voiceRecognition = new VoiceRecognition({
      onStart: () => this.ui.setListeningState(true),
      onEnd: () => this.ui.setListeningState(false),
      onError: (message) => {
        this.ui.showToast(message, 'error');
        this.speak('Sorry, there was an error with voice recognition.');
      },
      onInterimResult: (transcript) => this.ui.showRecognizedText(transcript, false),
      onResult: (transcript, meta) => this.handleVoiceResult(transcript, meta),
      onAutoPause: (message) => {
        this.continuousVoice = false;
        localStorage.setItem('voice_shopping_continuous', 'false');
        this.ui.setContinuousVoiceUI(false);
        this.ui.setListeningState(false);
        this.ui.showToast(message, 'info');
      },
      onNoSupport: () => {
        this.ui.showToast('Speech recognition not supported in this browser', 'warning');
        const micBtn = document.getElementById('micButton');
        if (micBtn) micBtn.disabled = true;
        const micStatus = document.getElementById('micStatus');
        if (micStatus) micStatus.textContent = 'Voice input not supported';
      }
    });
    
    this.init();
  }

  async initErrorTracking() {
    const { errorTracker } = await import('./error-tracker.js');
    this.errorTracker = errorTracker;
    errorTracker.setUserId(this.syncManager.getUserId() || 'anonymous');
    
    const originalError = console.error;
    console.error = (...args) => {
      originalError.apply(console, args);
      const error = args.find(arg => arg instanceof Error);
      if (error) {
        this.errorTracker.captureException(error, { source: 'console.error' });
      }
    };
  }

  async init() {
    try {
      await this.productCatalog.load();
    } catch (error) {
      this.ui.showToast('Failed to load product catalog. Some features may not work.', 'error');
      console.error('Product catalog load error:', error);
    }
    this.shoppingList.load();
    this.ui.render();
    this.setupEventListeners();
    this.ui.updateTTSToggleUI(this.ttsEnabled);
    this.voiceRecognition.setContinuous(this.continuousVoice);
    this.ui.setContinuousVoiceUI(this.continuousVoice);
    if (new URLSearchParams(window.location.search).get('action') === 'add') {
      document.getElementById('textCommand')?.focus();
    }
    this.registerServiceWorker();
    if (this.runtimeMode === 'cloud') {
      this.initErrorTracking().catch(error => console.warn('Diagnostics unavailable:', error.message));
    }
    refreshDailyExchangeRates({ runtimeMode: this.runtimeMode }).then((fx) => {
      this.ui.updateFxBadge(fx);
      this.ui.render();
    });
    this.initializeSync();
  }

  async initializeSync() {
    if (this.runtimeMode === 'local') {
      this.ui.setSyncStatus('local-only');
      return;
    }
    this.ui.setSyncStatus('connecting');
    try {
      await initializeFirebase(this.runtimeMode);
      await this.syncManager.init(this.shoppingList, this.recommendationEngine);
      if (!this.syncManager.isEnabled()) {
        this.ui.setSyncStatus(this.syncManager.syncStatus);
        return;
      }
      this.errorTracker?.setUserId(this.syncManager.getUserId());

      let previousSyncStatus = null;
      this.syncManager.onSyncStatusChange((status) => {
        this.ui.setSyncStatus(status);
        if (status === previousSyncStatus) return;
        if (status === 'offline') {
          this.ui.showToast('Offline. Cloud sync resumes when you reconnect.', 'warning');
        } else if (status === 'storage-error') {
          this.ui.showToast('Some changes could not be saved. Export the list before closing this tab.', 'warning');
        }
        previousSyncStatus = status;
      });

      this.syncManager.onPreferencesChange((prefs) => this.applyRemotePreferences(prefs));
      this.syncManager.onRoleChange(() => {
        this.ui.setSyncStatus(this.syncManager.syncStatus);
        this.ui.syncBudgetCapInput?.({ force: true });
      });
      this.syncManager.onRevoked(() => {
        this.ui.showToast('Access to the shared list was revoked.', 'warning');
        this.ui.render();
      });
    } catch (error) {
      this.ui.setSyncStatus('local-only');
      this.errorTracker?.captureException(error, { source: 'initializeSync' });
      console.warn('Sync initialization failed:', error.message);
    }
  }

  async syncPreferencesToCloud() {
    if (!this.syncManager?.isEnabled?.() || this.syncManager.isReadOnly?.()) return false;
    return this.syncManager.syncPreferences({
      region: this.ui.currentRegion,
      currency: this.ui.currentCurrency,
      budgetCap: this.recommendationEngine.getBudgetCap?.() ?? null
    });
  }

  applyRemotePreferences(prefs) {
    if (!prefs || typeof prefs !== 'object') return;
    if (prefs.region && prefs.region !== this.ui.currentRegion) {
      this.ui.setRegion(prefs.region, { syncRemote: false });
    }
    if (prefs.currency && prefs.currency !== this.ui.currentCurrency) {
      this.ui.setCurrency(prefs.currency, { syncRemote: false });
    }
    if (Object.hasOwn(prefs, 'budgetCap')) {
      if (prefs.budgetCap === null) {
        this.recommendationEngine.clearBudgetCap?.();
      } else if (prefs.budgetCap && typeof prefs.budgetCap === 'object') {
        const capAmount = Number(prefs.budgetCap.amount ?? prefs.budgetCap.enteredAmount ?? prefs.budgetCap.capUsd);
        const capCurrency = prefs.budgetCap.currency || prefs.budgetCap.enteredCurrency || this.ui.currentCurrency || 'USD';
        const capRegion = prefs.budgetCap.region || this.ui.currentRegion;
        if (Number.isFinite(capAmount) && capAmount > 0) {
          this.recommendationEngine.setBudgetCap(capAmount, capCurrency, {
            region: capRegion,
            fxMeta: this.ui._fxMeta,
            now: prefs.updatedAt || Date.now()
          });
        }
      }
      this.ui.syncBudgetCapInput?.({ force: true });
    }
    this.ui.render();
  }

  async registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      try {
        const registration = await navigator.serviceWorker.register('/sw.js', {
          type: 'module',
          updateViaCache: 'none'
        });
        console.log('[App] Service Worker registered:', registration.scope);
        
        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          newWorker?.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              this.ui.showToast('Update ready. Close all shopping tabs, then reopen the app.', 'info');
            }
          });
        });
        
      } catch (error) {
        console.warn('[App] Service Worker registration failed:', error);
      }
    }
  }

  speak(text) {
    if (!this.ttsEnabled || !('speechSynthesis' in window) || !text) return;
    try {
      window.speechSynthesis.cancel();
      const paused = this.voiceRecognition?.pauseForSpeech?.();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.05;
      utterance.pitch = 1.0;
      const lang = document.getElementById('language')?.value || 'en-US';
      utterance.lang = lang;
      this.ui.setStatus('speaking');
      utterance.onend = () => {
        this.ui.setStatus(this.voiceRecognition?.isListening ? 'listening' : 'idle');
        if (paused) this.voiceRecognition?.resumeAfterSpeech?.();
      };
      utterance.onerror = () => {
        this.ui.setStatus('idle');
        if (paused) this.voiceRecognition?.resumeAfterSpeech?.();
      };
      window.speechSynthesis.speak(utterance);
    } catch (e) {
      console.warn('TTS playback error:', e);
    }
  }

  toggleContinuousVoice() {
    this.continuousVoice = !this.continuousVoice;
    localStorage.setItem('voice_shopping_continuous', String(this.continuousVoice));
    this.voiceRecognition.setContinuous(this.continuousVoice);
    this.ui.setContinuousVoiceUI(this.continuousVoice);
    this.ui.showToast(this.continuousVoice ? 'Hands-free listening enabled' : 'Single-turn listening enabled', 'info');
  }

  toggleTTS() {
    this.ttsEnabled = !this.ttsEnabled;
    localStorage.setItem('voice_shopping_tts', String(this.ttsEnabled));
    this.ui.updateTTSToggleUI(this.ttsEnabled);
    this.ui.showToast(this.ttsEnabled ? 'Voice feedback enabled' : 'Voice feedback muted', 'info');
  }

  handleVoiceResult(transcript, meta = {}) {
    this.ui.showRecognizedText(transcript, true, { confidence: meta?.confidence ?? null });
    this.processCommand(transcript, { source: 'voice', confidence: meta?.confidence ?? null });
  }

  setupEventListeners() {
    document.getElementById('micButton')?.addEventListener('click', () => this.toggleVoiceInput());
    document.getElementById('sendCommand')?.addEventListener('click', () => this.handleTextCommand());
    document.getElementById('textCommand')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') this.handleTextCommand();
    });
    document.getElementById('clearList')?.addEventListener('click', () => this.clearList());
    document.getElementById('clearCompleted')?.addEventListener('click', () => this.clearCompleted());
    document.getElementById('openWeeklyPlanBtn')?.addEventListener('click', () => this.generateWeeklyPlan());
    document.getElementById('refreshWeeklyPlanBtn')?.addEventListener('click', () => this.generateWeeklyPlan());
    document.getElementById('dismissWeeklyPlanBtn')?.addEventListener('click', () => this.dismissWeeklyPlan());
    document.getElementById('approveWeeklyPlanBtn')?.addEventListener('click', () => this.approveWeeklyPlan());
    document.getElementById('closeSearch')?.addEventListener('click', () => this.ui.hideSearchResults());
    document.getElementById('closeComparison')?.addEventListener('click', () => this.closeComparison());
    document.getElementById('language')?.addEventListener('change', (e) => {
      this.voiceRecognition.setLanguage(e.target.value);
      this.ui.applyLanguage(e.target.value);
    });

    // Quick Command chips delegation
    document.querySelectorAll('.prompt-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        chip.classList.add('is-active');
        setTimeout(() => chip.classList.remove('is-active'), 450);
        chip.blur();
        const action = chip.dataset.action;
        if (action === 'focus-search') {
          this.ui.setPage('catalog');
          document.getElementById('catalogSearchInput')?.focus();
          return;
        }
        if (action === 'open-recipes') {
          this.ui.setPage('catalog');
          document.getElementById('recipeToCartSection')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
          return;
        }
        if (action === 'focus-modify') {
          const input = document.getElementById('textCommand');
          if (input) {
            input.focus();
            input.placeholder = 'e.g. change milk to 3 liters';
          }
          this.ui.showToast('Type or speak which item quantity to update.', 'info');
          return;
        }
        const text = chip.dataset.prompt || chip.textContent.trim();
        const input = document.getElementById('textCommand');
        if (input) input.value = text;
        this.processCommand(text);
      });
    });

    // Theme toggle
    document.getElementById('themeToggle')?.addEventListener('click', () => this.ui.toggleTheme());
    document.getElementById('regionSelect')?.addEventListener('change', (e) => {
      this.ui.setRegion(e.target.value);
    });
    document.getElementById('currencySelect')?.addEventListener('change', (e) => {
      this.ui.setCurrency(e.target.value);
    });
    document.getElementById('resetCurrencyBtn')?.addEventListener('click', () => {
      this.ui.resetCurrencyToRegion();
    });
    document.querySelectorAll('.page-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.ui.setPage(btn.dataset.pageTarget || 'studio');
      });
    });
    document.getElementById('catalogSearchInput')?.addEventListener('input', (e) => {
      this.ui.catalogSearch = e.target.value.trim();
      this.ui.renderCatalogPage();
    });
    document.getElementById('catalogDealsOnly')?.addEventListener('change', (e) => {
      this.ui.catalogDealsOnly = Boolean(e.target.checked);
      this.ui.renderCatalogPage();
    });
    document.getElementById('catalogOrganicOnly')?.addEventListener('change', (e) => {
      this.ui.catalogOrganicOnly = Boolean(e.target.checked);
      this.ui.renderCatalogPage();
    });
    document.getElementById('diagTestRunBtn')?.addEventListener('click', () => {
      const input = document.getElementById('diagTestInput');
      if (input?.value?.trim()) this.runDiagnosticTest(input.value.trim());
    });
    document.getElementById('diagTestInput')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter' && e.target.value?.trim()) {
        this.runDiagnosticTest(e.target.value.trim());
      }
    });
    document.querySelectorAll('.diag-sample-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sample = btn.dataset.diagSample || '';
        const input = document.getElementById('diagTestInput');
        if (input) input.value = sample;
        if (sample) this.runDiagnosticTest(sample);
      });
    });
    const sidebarToggleBtn = document.getElementById('sidebarToggleBtn');
    const sidebarBackdrop = document.getElementById('sidebarBackdrop');
    const closeMobileSidebar = () => {
      document.body.classList.remove('sidebar-open');
      sidebarToggleBtn?.setAttribute('aria-expanded', document.body.classList.contains('sidebar-collapsed') ? 'false' : 'true');
    };
    if (localStorage.getItem('voice_shopping_sidebar_collapsed') === 'true' && window.innerWidth >= 960) {
      document.body.classList.add('sidebar-collapsed');
      sidebarToggleBtn?.setAttribute('aria-expanded', 'false');
    }
    sidebarToggleBtn?.addEventListener('click', () => {
      if (window.innerWidth < 960) {
        const isOpen = document.body.classList.toggle('sidebar-open');
        sidebarToggleBtn.setAttribute('aria-expanded', String(isOpen));
      } else {
        const isCollapsed = document.body.classList.toggle('sidebar-collapsed');
        localStorage.setItem('voice_shopping_sidebar_collapsed', String(isCollapsed));
        sidebarToggleBtn.setAttribute('aria-expanded', String(!isCollapsed));
      }
    });
    sidebarBackdrop?.addEventListener('click', closeMobileSidebar);
    document.querySelectorAll('.page-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (window.innerWidth < 960) closeMobileSidebar();
      });
    });

    document.getElementById('tourToggle')?.addEventListener('click', () => this.ui.openTour());
    document.querySelectorAll('.tour-section-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.ui.switchTourSection(btn.dataset.tourSection || 'studio');
      });
    });
    document.getElementById('tourCloseBtn')?.addEventListener('click', () => this.ui.closeTour());
    document.getElementById('tourBackdrop')?.addEventListener('click', () => this.ui.closeTour());
    document.getElementById('tourPrevBtn')?.addEventListener('click', () => {
      this.ui._tourIndex = Math.max(0, (this.ui._tourIndex || 0) - 1);
      this.ui.renderTourStep();
    });
    document.getElementById('tourNextBtn')?.addEventListener('click', () => {
      const len = (this.ui._tourSteps || []).length;
      if ((this.ui._tourIndex || 0) >= len - 1) this.ui.closeTour();
      else {
        this.ui._tourIndex += 1;
        this.ui.renderTourStep();
      }
    });
    // TTS & Hands-free toggles
    document.getElementById('ttsToggle')?.addEventListener('click', () => this.toggleTTS());
    document.getElementById('continuousVoiceToggle')?.addEventListener('click', () => this.toggleContinuousVoice());
    // AI Inspector toggle
    document.getElementById('inspectorToggle')?.addEventListener('click', () => this.ui.toggleInspector());
    // Architecture & Pair Modals
    document.getElementById('archModalToggle')?.addEventListener('click', () => this.ui.toggleArchModal(true));
    document.getElementById('pairDeviceBtn')?.addEventListener('click', () => this.ui.togglePairModal(true));
    document.getElementById('notificationsToggle')?.addEventListener('click', () => this.ui.toggleNotificationsModal(true));
    document.getElementById('deviceListLink')?.addEventListener('click', () => this.ui.togglePairModal(true));
    // Export Modal toggle
    document.getElementById('exportListBtn')?.addEventListener('click', () => this.ui.toggleExportModal(true));
    document.getElementById('closeInspector')?.addEventListener('click', () => this.ui.toggleInspector(false));
    document.getElementById('closeArchModal')?.addEventListener('click', () => this.ui.toggleArchModal(false));
    document.getElementById('closeExportModal')?.addEventListener('click', () => this.ui.toggleExportModal(false));
    document.getElementById('closePairModal')?.addEventListener('click', () => this.ui.togglePairModal(false));
    document.getElementById('closeNotificationsModal')?.addEventListener('click', () => this.ui.toggleNotificationsModal(false));
    document.getElementById('markAllReadBtn')?.addEventListener('click', () => {
      this.notificationManager.markAllRead({
        regionCode: this.ui.currentRegion,
        currencyCode: this.ui.currentCurrency,
        formatPrice: (usd) => this.ui.formatPrice(usd)
      });
      this.ui.renderNotifications();
      this.ui.updateNotificationBadge();
      this.ui.showToast('All notifications marked as read', 'info');
    });
    document.getElementById('clearNotificationsBtn')?.addEventListener('click', () => {
      this.notificationManager.clearAll({
        regionCode: this.ui.currentRegion,
        currencyCode: this.ui.currentCurrency,
        formatPrice: (usd) => this.ui.formatPrice(usd)
      });
      this.ui.renderNotifications();
      this.ui.updateNotificationBadge();
      this.ui.showToast('Notifications cleared', 'info');
    });
    document.getElementById('browserNotifToggle')?.addEventListener('change', async (e) => {
      const checked = Boolean(e.target.checked);
      if (!checked) {
        this.notificationManager.setBrowserAlertsEnabled(false);
        this.ui.renderNotifications();
        this.ui.showToast('Browser alerts disabled', 'info');
        return;
      }
      const res = await this.notificationManager.requestBrowserPermission();
      this.ui.renderNotifications();
      if (res.enabled) {
        this.ui.showToast('Browser alerts enabled', 'success');
        this.notificationManager.dispatchBrowserNotifications({
          regionCode: this.ui.currentRegion,
          currencyCode: this.ui.currentCurrency,
          formatPrice: (usd) => this.ui.formatPrice(usd)
        });
      } else if (res.permission === 'denied') {
        this.ui.showToast('Browser notifications are blocked in site settings', 'warning');
      } else {
        this.ui.showToast('Browser notifications were not granted', 'info');
      }
    });
    document.getElementById('generatePairCodeBtn')?.addEventListener('click', async () => {
      try {
        const role = document.getElementById('pairRoleSelect')?.value || 'editor';
        const res = await this.syncManager.createPairingCode(role);
        this.ui.setPairingCodeState(res);
        this.ui.showToast(`Pairing code ${res.code} ready`, 'success');
      } catch (err) {
        this.ui.showToast(err.message, 'warning');
      }
    });
    document.getElementById('copyPairCodeBtn')?.addEventListener('click', async () => {
      const raw = document.getElementById('pairCodeDisplay')?.textContent?.trim() || '';
      const code = raw.toUpperCase().replace(/[\s-]+/g, '');
      if (/^[2-9A-HJ-NP-Z]{8}$/.test(code)) {
        try {
          await navigator.clipboard.writeText(code);
          this.ui.showToast('Pairing code copied', 'success');
        } catch {
          this.ui.showToast('Copy failed — read code manually', 'warning');
        }
      }
    });
    document.getElementById('claimPairCodeBtn')?.addEventListener('click', async () => {
      const input = document.getElementById('pairCodeInput');
      try {
        await this.syncManager.joinWithPairingCode(input?.value || '');
        if (input) input.value = '';
        this.ui.togglePairModal(false);
        this.ui.render();
        this.ui.showToast('Devices paired and synced!', 'success');
      } catch (err) {
        this.ui.showToast(err.message, 'error');
      }
    });
    document.getElementById('unpairDeviceBtn')?.addEventListener('click', async () => {
      await this.syncManager.unpairDevice();
      this.ui.togglePairModal(false);
      this.ui.render();
      this.ui.showToast('Returned to your own list', 'info');
    });
    document.querySelectorAll('.export-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.ui.setExportTab(btn.dataset.exportTab || 'receipt');
      });
    });
    document.getElementById('printReceiptBtn')?.addEventListener('click', () => {
      if (this.shoppingList.items.length === 0) {
        this.ui.showToast('Nothing to print', 'warning');
        return;
      }
      this.ui.setExportTab('receipt');
      if (typeof window.print === 'function') {
        window.print();
      }
    });
    document.getElementById('copyTextBtn')?.addEventListener('click', () => this.copyList('text'));
    document.getElementById('copyMarkdownBtn')?.addEventListener('click', () => this.copyList('markdown'));
    document.getElementById('shareListBtn')?.addEventListener('click', () => this.shareList());
    document.getElementById('copyCsvBtn')?.addEventListener('click', () => this.copyCSV());
    document.getElementById('downloadCsvBtn')?.addEventListener('click', () => this.downloadCSV());
    document.getElementById('downloadActiveExportBtn')?.addEventListener('click', () => this.downloadActiveExport());
    
    // Category tabs delegation
    document.getElementById('categoryFilters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.cat-filter-btn');
      if (btn) {
        this.setCategoryFilter(btn.dataset.category || 'All');
      }
    });

    // List item live search
    document.getElementById('itemSearchInput')?.addEventListener('input', (e) => {
      this.itemSearchQuery = e.target.value.toLowerCase().trim();
      this.ui.renderShoppingList();
    });

    document.addEventListener('keydown', (e) => {
      const target = e.target;
      const isEditing = target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]');
      if (isEditing) return;

      if (e.key === '/') {
        e.preventDefault();
        document.getElementById('itemSearchInput')?.focus();
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        this.toggleVoiceInput();
      } else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !document.getElementById('tourOverlay')?.hidden) {
        e.preventDefault();
        const len = (this.ui._tourSteps || []).length;
        if (e.key === 'ArrowRight') {
          if ((this.ui._tourIndex || 0) < len - 1) {
            this.ui._tourIndex += 1;
            this.ui.renderTourStep();
          }
        } else {
          this.ui._tourIndex = Math.max(0, (this.ui._tourIndex || 0) - 1);
          this.ui.renderTourStep();
        }
      } else if (e.key === 'Escape') {
        this.ui.toggleInspector(false);
        this.ui.toggleArchModal(false);
        this.ui.toggleExportModal(false);
        this.ui.togglePairModal(false);
        this.ui.toggleNotificationsModal(false);
        this.ui.toggleMovableBasket(false);
        this.ui.closeTour();
      }
    });

    document.getElementById('dashBasketBtn')?.addEventListener('click', () => {
      this.ui.toggleMovableBasket(true);
    });
    document.getElementById('dashSpendBtn')?.addEventListener('click', () => {
      this.ui.setPage('budget');
    });
    document.getElementById('dashDealsBtn')?.addEventListener('click', () => {
      this.ui.catalogDealsOnly = true;
      const cb = document.getElementById('catalogDealsOnly');
      if (cb) cb.checked = true;
      this.ui.setPage('catalog');
    });
    document.getElementById('dashRemindersBtn')?.addEventListener('click', () => {
      const remSection = document.getElementById('replenishmentSection');
      if (remSection && !remSection.hidden) {
        remSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } else {
        this.generateWeeklyPlan();
        document.getElementById('weeklyPlanSection')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    document.getElementById('resetBasketPosBtn')?.addEventListener('click', () => {
      this.ui.resetMovableBasketPosition();
    });
    document.getElementById('closeMovableBasketBtn')?.addEventListener('click', () => {
      this.ui.toggleMovableBasket(false);
    });
    document.getElementById('movableBasketExportBtn')?.addEventListener('click', () => {
      this.ui.toggleMovableBasket(false);
      this.ui.toggleExportModal(true);
    });
    document.getElementById('movableBasketStudioBtn')?.addEventListener('click', () => {
      this.ui.toggleMovableBasket(false);
      this.ui.setPage('studio');
    });
    document.getElementById('movableBasketClearDoneBtn')?.addEventListener('click', () => {
      this.clearCompleted();
    });
    const runQuickAdd = () => {
      const input = document.getElementById('movableBasketAddInput');
      const val = input?.value?.trim();
      if (!val) return;
      input.value = '';
      this.processCommand(val.toLowerCase().startsWith('add ') ? val : `add ${val}`, { source: 'text' });
    };
    document.getElementById('movableBasketAddBtn')?.addEventListener('click', runQuickAdd);
    document.getElementById('movableBasketAddInput')?.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') runQuickAdd();
    });
  }

  setCategoryFilter(category) {
    this.activeCategory = category;
    document.querySelectorAll('.cat-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.category === category);
    });
    this.ui.renderShoppingList();
  }

  toggleVoiceInput() {
    if (this.voiceRecognition.isListening) {
      this.voiceRecognition.stop();
    } else {
      this.voiceRecognition.start();
    }
  }

  async handleTextCommand() {
    const input = document.getElementById('textCommand');
    const text = input?.value.trim();
    if (!text) return;
    
    if (input) input.value = '';
    await this.processCommand(text);
  }

  recordVoiceCommand(command, { source = 'text', status = 'success', reply = '' } = {}) {
    const clean = String(command || '').trim();
    if (!clean) return;
    this.voiceCommandHistory.unshift({
      command: clean,
      source,
      status,
      reply: String(reply || '').trim(),
      timestamp: Date.now()
    });
    if (this.voiceCommandHistory.length > 6) {
      this.voiceCommandHistory.length = 6;
    }
    this.ui.renderVoiceCommandFeed?.(this.voiceCommandHistory);
  }

  clearVoiceCommandHistory() {
    this.voiceCommandHistory = [];
    this.ui.renderVoiceCommandFeed?.([]);
  }

  async processCommand(text, { source = 'text', confidence = null } = {}) {
    this.ui.showRecognizedText(text, true, { confidence });
    this.ui.setStatus('processing');
    this._lastMetaReply = '';

    if (this.handleMetaCommand(text)) {
      this.ui.setStatus('success');
      this.recordVoiceCommand(text, { source, status: 'success', reply: this._lastMetaReply });
      return;
    }

    try {
      const locale = document.getElementById('language')?.value || 'en-US';
      const intent = await this.intentParser.parse(text, locale);
      this.lastIntent = intent;
      this.ui.updateDiagnostics(intent);

      const phrases = await this.executeIntent(intent);
      this.ui.setStatus('success');
      this.recordVoiceCommand(text, { source, status: 'success', reply: Array.isArray(phrases) ? phrases.join('. ') : '' });
    } catch (error) {
      this.errorTracker?.captureException(error, {
        source: 'processCommand',
        commandLength: text.length
      });
      this.ui.setStatus('error');
      this.ui.showToast(error.message, 'error');
      this.speak("I couldn't process that command.");
      this.recordVoiceCommand(text, { source, status: 'error', reply: error.message });
    }
  }

  async runDiagnosticTest(text) {
    const normEl = document.getElementById('diagNormalizedOutput');
    const ruleParser = this.intentParser?.ruleParser?.commandParser;
    const normalized = typeof ruleParser?.normalizeVoiceInput === 'function'
      ? ruleParser.normalizeVoiceInput(text)
      : text;
    if (normEl) {
      normEl.textContent = normalized !== text.trim()
        ? `Normalized: "${text.trim()}" -> "${normalized}"`
        : `Normalized: "${normalized}" (no phonetic/Hinglish rewrite needed)`;
    }
    try {
      const locale = document.getElementById('language')?.value || 'en-US';
      const intent = await this.intentParser.parse(text, locale);
      this.lastIntent = intent;
      this.ui.updateDiagnostics(intent);
    } catch (error) {
      const jsonEl = document.getElementById('pageDiagJson');
      if (jsonEl) jsonEl.textContent = JSON.stringify({ error: error.message }, null, 2);
      this.ui.showToast(error.message, 'warning');
    }
  }

  handleMetaCommand(text) {
    const command = String(text || '')
      .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
      .replace(/।/g, '')
      .toLowerCase()
      .trim();
    const say = (message, type = 'info') => {
      this._lastMetaReply = message;
      this.ui.showToast(message, type);
      this.speak(message);
    };

    if (/^(?:undo|restore|bring back|wapas karo|pichla hatao)\b|^अंडू(?:$|\s)/.test(command)) {
      if (this.shoppingList.undo()) {
        this.ui.renderShoppingList();
        this.updateSuggestions();
        say('Undo complete', 'success');
      } else {
        say('Nothing to undo', 'warning');
      }
      return true;
    }

    if (/^(?:clear|remove)\s+(?:all\s+)?(?:completed|done|checked)\b/.test(command) ||
        /^(?:ho\s+gaye|complete\s+items?)\s+hatao\b/.test(command)) {
      this.clearCompleted();
      return true;
    }

    if (/^(?:clear|empty)\s+(?:all|everything|the\s+list|list)\b/.test(command) ||
        /^(?:poori\s+list|sab\s+kuch)\s+(?:saaf\s+karo|hatao)\b/.test(command)) {
      this.clearList();
      return true;
    }

    if (/^(?:what'?s|what is|show|calculate)?\s*(?:(?:the|my)\s+)?(?:total|cost|estimate|budget)\b/.test(command) ||
        /^(?:total\s+kitna\s+hai|kitna\s+hua|budget\s+batao|kharcha\s+kitna\s+hai)\b|^(?:कुल\s+कितना\s+है|बजट\s+बताओ)(?:$|\s)/.test(command)) {
      const summary = this.recommendationEngine.getBudgetSummary();
      const parts = [`Estimated total is ${this.ui.formatPrice(summary.estimatedTotalUsd)}`];
      if (summary.status === 'over_budget') {
        parts.push(`over budget by ${this.ui.formatPrice(summary.overspendUsd)}`);
      } else if (summary.status === 'near_limit' || summary.status === 'under_budget') {
        parts.push(`${this.ui.formatPrice(summary.headroomUsd)} remaining`);
      }
      if (summary.hasUnpricedItems) {
        parts.push(`excluding ${summary.unpricedItemCount} unpriced item${summary.unpricedItemCount === 1 ? '' : 's'}`);
      }
      say(`${parts.join(', ')}.`, summary.status === 'over_budget' ? 'warning' : 'success');
      return true;
    }

    if (/(?:how can i save|budget swaps?|cheaper alternatives?|save money|reduce my bill|cut costs?|paise\s+(?:kaise\s+)?bachaye|sasta\s+vikalp|saste\s+swaps?)\b/.test(command)) {
      const swaps = this.recommendationEngine.getBudgetSwaps({ limit: 3 });
      if (swaps.length === 0) {
        say('No comparable cheaper swaps found for your current list.', 'info');
      } else {
        const swapSummary = swaps
          .map(s => `${s.currentItem.name} to ${s.replacementProduct.name} (save ${this.ui.formatPrice(s.savingsUsd)})`)
          .join('; ');
        say(`Cheaper swaps: ${swapSummary}.`, 'info');
      }
      return true;
    }

    if (/^(?:help|commands|what can you do|madad|kya kar sakte ho)\b|^मदद(?:$|\s)/.test(command)) {
      say('Try: add 2 milk, remove bread, find organic under $5, total, undo, clear done', 'info');
      return true;
    }

    if (/^(?:read|what'?s on|show|list)\b.*\blist\b/.test(command) ||
        /^(?:meri\s+list\s+(?:padho|batao|dikhao)|list\s+(?:padho|batao|dikhao))\b|^सूची\s+(?:पढ़ो|दिखाओ)(?:$|\s)/.test(command)) {
      const items = this.shoppingList.getAll();
      if (items.length === 0) {
        say('Your shopping list is empty', 'info');
      } else {
        const names = items.slice(0, 8).map(item => `${item.quantity} ${item.unit} ${item.name}`).join(', ');
        say(`You have ${items.length} items: ${names}${items.length > 8 ? ', and more' : ''}`, 'info');
      }
      return true;
    }

    if (/(?:what|which|show|list|any)\b.*\boverdue\b|\boverdue\b\s+(?:items?|products?|groceries|reminders?)/.test(command)) {
      const overdue = this.recommendationEngine.getReplenishmentReminders({ limit: 10 })
        .filter(item => item.dueStatus === 'overdue');
      if (overdue.length === 0) {
        say('You have no overdue replenishment items right now.', 'info');
      } else {
        const names = overdue.slice(0, 5).map(item => item.name).join(', ');
        say(`Overdue items: ${names}.`, 'info');
      }
      return true;
    }

    if (/(?:what|which|show|list|any)\b.*\b(?:buy soon|due soon|need soon|replenish|replenishment|running low|restock)\b|\b(?:replenishment reminders?|due soon|kya\s+khatam\s+ho\s+raha\s+hai|kya\s+lena\s+hai|restock\s+dikhao)\b/.test(command)) {
      const reminders = this.recommendationEngine.getReplenishmentReminders({ limit: 10 });
      if (reminders.length === 0) {
        say('You have no replenishment reminders right now.', 'info');
      } else {
        const summary = reminders.slice(0, 5)
          .map(item => `${item.name} (${item.dueStatus === 'overdue' ? 'overdue' : 'due soon'})`)
          .join(', ');
        say(`Items to buy soon: ${summary}.`, 'info');
      }
      return true;
    }

    const snoozeMatch = command.match(/^(?:remind me(?:\s+later)?\s+to\s+buy|snooze)\s+(.+?)(?:\s+later|\s+for\s+(\d+)\s+days?)?$/);
    if (snoozeMatch) {
      const targetName = snoozeMatch[1].trim().replace(/\s+/g, ' ');
      const requestedDays = snoozeMatch[2] ? Number(snoozeMatch[2]) : 3;
      const activeReminders = this.recommendationEngine.getReplenishmentReminders({ limit: 20 });
      const match = activeReminders.find(r => r.name.toLowerCase().trim() === targetName) ||
        activeReminders.find(r => r.name.toLowerCase().includes(targetName) || targetName.includes(r.name.toLowerCase()));
      if (!match) {
        say(`No active replenishment reminder found for ${targetName}.`, 'warning');
      } else {
        try {
          this.recommendationEngine.snoozeReminder(match.productKey, { days: requestedDays });
          this.ui.renderReplenishmentReminders?.();
          say(`Snoozed ${match.name} for ${requestedDays} day${requestedDays === 1 ? '' : 's'}.`, 'success');
        } catch (err) {
          say(err.message, 'warning');
        }
      }
      return true;
    }

    const whyMatch = command.match(/^(?:why\s+(?:did\s+you\s+)?(?:recommend|suggest)|explain\s+(?:why\s+)?(?:you\s+recommended\s+)?|why\s+is\s+|why\s+)(.+?)(?:\s+(?:recommended|suggested))?[?!.]*$/) ||
      command.match(/^(.+?)\s+(?:kyun\s+(?:suggest|recommend)\s+kiya|kyun\s+bata(?:ya|rahe\s+ho)|kyun|क्यों)(?:\s+है)?[?!.]*$/);
    if (whyMatch) {
      const target = whyMatch[1].trim();
      if (target && !/^(?:is|are|the|this|that|it|my|not)$/.test(target)) {
        const lang = this.ui?.currentLanguage || document.getElementById('language')?.value || 'en-US';
        const currency = this.ui?.currentCurrency || 'USD';
        const explanation = this.recommendationEngine.explainRecommendation(target, { lang, currency });
        say(explanation.message, explanation.found ? 'info' : 'warning');
        return true;
      }
    }

    if (/(?:what\s+should\s+i\s+buy|what\s+do\s+i\s+need|any\s+suggestions|smart\s+suggestions|contextual\s+recommendations?|shopping\s+briefing|recommend\s+something|give\s+me\s+suggestions|kya\s+lena\s+chahiye|kya\s+kharidu|kya\s+kharidna\s+hai|aur\s+kya\s+chahiye|sujhav\s+do)/.test(command) ||
        /^(?:क्या\s+लेना\s+चाहिए|क्या\s+खरीदूं|सुझाव\s+दो)(?:$|\s)/.test(command)) {
      const lang = this.ui?.currentLanguage || document.getElementById('language')?.value || 'en-US';
      const currency = this.ui?.currentCurrency || 'USD';
      const briefing = this.recommendationEngine.getAssistantBriefing({ lang, currency });
      this.ui.renderSuggestions?.(briefing.recommendations);
      say(briefing.summaryText, 'info');
      return true;
    }

    if (/(?:approve\s+(?:the\s+)?weekly\s+plan|approve\s+(?:the\s+)?plan|confirm\s+(?:the\s+)?weekly\s+plan|weekly\s+plan\s+approve\s+karo)/.test(command) ||
        /^(?:साप्ताहिक\s+प्लान\s+स्वीकृत\s+करो)(?:$|\s)/.test(command)) {
      if (!this.recommendationEngine.getWeeklyPlan?.()) {
        const plan = this.generateWeeklyPlan();
        say(`Generated a ${plan.items.length}-item weekly plan draft. Review and approve when ready.`, 'info');
      } else {
        this.approveWeeklyPlan();
      }
      return true;
    }

    if (/(?:dismiss|cancel|close)\s+(?:the\s+)?weekly\s+plan|weekly\s+plan\s+(?:hatao|band\s+karo)/.test(command)) {
      if (this.recommendationEngine.getWeeklyPlan?.()) {
        this.dismissWeeklyPlan();
      } else {
        say('No active weekly plan draft to dismiss.', 'info');
      }
      return true;
    }

    if (/(?:weekly\s+shopping\s+plan|weekly\s+plan|plan\s+my\s+week|(?:create|generate|show|open|make)\s+(?:a\s+|my\s+)?weekly\s+plan|hafte\s+ka\s+plan|weekly\s+plan\s+(?:dikhao|banao|chahiye))/.test(command) ||
        /^(?:साप्ताहिक\s+प्लान|हफ्ते\s+का\s+प्लान)(?:$|\s)/.test(command)) {
      const plan = this.generateWeeklyPlan();
      if (plan.items.length === 0) {
        say('No new items needed for the next 7 days.', 'info');
      } else {
        say(`Weekly plan draft ready with ${plan.includedCount} selected item${plan.includedCount === 1 ? '' : 's'} (${this.ui.formatPrice(plan.planEstimatedTotalUsd)}). Review and approve to add.`, 'info');
      }
      return true;
    }

    const comparisonQueries = this._parseComparisonCommand(text);
    if (comparisonQueries) {
      const comparison = this.recommendationEngine.compareProducts(comparisonQueries);
      this.ui.renderComparison?.(comparison);
      if (comparison.status !== 'ok') {
        say(comparison.message, 'warning');
      } else {
        say(this._formatComparisonSpokenSummary(comparison), 'info');
      }
      return true;
    }

    if (/^(?:show|open|check)?\s*(?:my\s+)?notifications\b/.test(command)) {
      const unread = this.notificationManager.getUnreadCount({
        regionCode: this.ui.currentRegion,
        currencyCode: this.ui.currentCurrency,
        formatPrice: (usd) => this.ui.formatPrice(usd)
      });
      this.ui.toggleNotificationsModal(true);
      say(unread > 0 ? `You have ${unread} unread notification${unread === 1 ? '' : 's'}.` : 'You have no unread notifications.', 'info');
      return true;
    }

    if (/^(?:show|open|what are)?\s*(?:this week'?s|weekly)?\s*(?:offers|deals)\b/.test(command)) {
      const matched = this.offerEngine.getMatchedWeeklyOffers({
        shoppingList: this.shoppingList,
        recommendationEngine: this.recommendationEngine,
        regionCode: this.ui.currentRegion
      });
      this.ui.catalogDealsOnly = true;
      const cb = document.getElementById('catalogDealsOnly');
      if (cb) cb.checked = true;
      this.ui.setPage('catalog');
      const matchedCount = matched.matchedOnListCount + matched.matchedRestockCount;
      say(
        matchedCount > 0
          ? `Found ${matched.offers.length} weekly offers, with ${matchedCount} matching your basket or restock list.`
          : `Showing ${matched.offers.length} weekly offers.`,
        'info'
      );
      return true;
    }

    if (/^(?:show|open|browse|view)?\s*(?:all\s+)?recipes?\b|^(?:recipe\s+ideas|what\s+can\s+i\s+cook)\b/.test(command)) {
      this.ui.setPage('catalog');
      document.getElementById('recipeToCartSection')?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      const recipes = this.recipeEngine.getRecipes({ regionCode: this.ui.currentRegion });
      say(`Showing ${recipes.length} recipes. Pick one to add missing ingredients to your basket.`, 'info');
      return true;
    }

    const recipeIngMatch = command.match(/^(?:what(?:'s| is| do i need)|show\s+ingredients|ingredients)\s+(?:in|for)\s+(.+)$/i);
    if (recipeIngMatch) {
      const query = recipeIngMatch[1].trim();
      const recipe = this.recipeEngine.findRecipe(query);
      if (!recipe) {
        say(`No recipe found matching ${query}.`, 'warning');
      } else {
        this.ui.selectRecipe(recipe.id);
        this.ui.setPage('catalog');
        const plan = this.recipeEngine.buildRecipeCartPlan(recipe.id, { regionCode: this.ui.currentRegion });
        const ingList = plan.items.map((i) => `${i.name}${i.inCart ? ' (in basket)' : ''}`).join(', ');
        say(`${recipe.name} needs: ${ingList}.`, 'info');
      }
      return true;
    }

    const recipeAddMatch = command.match(/^(?:add\s+ingredients\s+for|cook|make|prepare|shop\s+for)\s+(.+)$/i);
    if (recipeAddMatch) {
      const query = recipeAddMatch[1].trim();
      const recipe = this.recipeEngine.findRecipe(query);
      if (recipe) {
        const res = this.addRecipeToCart(recipe.id, { onlyMissing: true });
        if (res) {
          this._lastMetaReply = res.addedItems.length > 0
            ? `Added ${res.addedItems.length} ingredient(s) for ${recipe.name}.`
            : `All ingredients for ${recipe.name} are already in your basket.`;
        }
        return true;
      }
    }

    return false;
  }

  _parseComparisonCommand(text) {
    const cleaned = String(text || '')
      .replace(/[०-९]/g, (d) => String('०१२३४५६७८९'.indexOf(d)))
      .replace(/।/g, '')
      .trim()
      .replace(/[?!.]+$/g, '')
      .replace(/\s+/g, ' ');
    if (!cleaned) return null;

    const stripPart = (part) => String(part || '').replace(/^[,;\s]+|[,;\s]+$/g, '').trim();

    // 1. "which is cheaper, A or B" / "which is cheaper A or B"
    let match = cleaned.match(/^which\s+(?:is|one\s+is)\s+(?:cheaper|better\s+value|less\s+expensive)[,:]?\s+(.+?)\s+or\s+(.+)$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 2. Hinglish: "A aur/ya B mein/me kaunsa/kaun sasta/behtar hai"
    match = cleaned.match(/^(.+?)\s+(?:aur|ya)\s+(.+?)\s+(?:mein|me)\s+(?:kaunsa|kaun\s+sa|kaun)\s+(?:sasta|behtar|accha)(?:\s+hai)?$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 3. "is A cheaper than B" / Hinglish "kya A B se sasta hai" / "A B se sasta hai kya"
    match = cleaned.match(/^is\s+(.+?)\s+cheaper\s+than\s+(.+)$/i) ||
      cleaned.match(/^(?:kya\s+)?(.+?)\s+(.+?)\s+se\s+sasta\s+hai(?:\s+kya)?$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 4. "what's the difference between A and B" / Hinglish "A aur B mein kya farq/antar hai"
    match = cleaned.match(/^(?:what(?:'s|\s+is)\s+the\s+)?difference\s+between\s+(.+?)\s+and\s+(.+)$/i) ||
      cleaned.match(/^(.+?)\s+aur\s+(.+?)\s+(?:mein|me)\s+kya\s+(?:farq|fark|antar)\s+hai$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 5. "compare A vs/versus/with/to/and/aur B" / Hinglish "A aur/vs B compare karo"
    match = cleaned.match(/^compare\s+(.+?)\s+(?:vs\.?|versus|with|to|and|aur)\s+(.+)$/i) ||
      cleaned.match(/^(.+?)\s+(?:aur|vs\.?|versus)\s+(.+?)\s+(?:compare\s+karo|ki\s+tulna\s+karo)$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 6. "A vs B" / "A vs. B" / "A versus B"
    match = cleaned.match(/^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i);
    if (match) {
      return [stripPart(match[1]), stripPart(match[2])].filter(Boolean);
    }

    // 7. Single-product alternatives: "alternatives to A" / "substitutes for A" / Hinglish "A ke vikalp/alternatives"
    match = cleaned.match(/^(?:compare\s+)?(?:alternatives?|substitutes?)\s+(?:to|for)\s+(.+)$/i) ||
      cleaned.match(/^(.+?)\s+(?:ke|ka)\s+(?:vikalp|alternatives?|substitutes?)(?:\s+dikhao|\s+batao)?$/i);
    if (match) {
      return [stripPart(match[1])].filter(Boolean);
    }

    // 8. Single-product compare: "compare A"
    match = cleaned.match(/^compare\s+(.+)$/i);
    if (match) {
      return [stripPart(match[1])].filter(Boolean);
    }

    return null;
  }

  _formatComparisonSpokenSummary(comparison) {
    if (!comparison || comparison.status !== 'ok') {
      return comparison?.message || 'Comparison unavailable.';
    }
    if (comparison.mode === 'pair' && comparison.items?.length === 2) {
      const [a, b] = comparison.items;
      const { packComparison, unitComparison } = comparison;
      if (unitComparison?.comparable && !unitComparison.isTie) {
        const cheaper = unitComparison.cheaperProductId === a.id ? a : b;
        const pricier = unitComparison.cheaperProductId === a.id ? b : a;
        return `${cheaper.name} is ${unitComparison.savingsPct}% cheaper per ${unitComparison.unitLabel} (${this.ui.formatPrice(cheaper.unitPriceUsd)} vs ${this.ui.formatPrice(pricier.unitPriceUsd)}).`;
      }
      if (packComparison?.comparable && !packComparison.isTie) {
        const cheaper = packComparison.cheaperProductId === a.id ? a : b;
        const pricier = packComparison.cheaperProductId === a.id ? b : a;
        return `${cheaper.name} has a ${packComparison.savingsPct}% lower pack price (${this.ui.formatPrice(cheaper.priceUsd)} vs ${this.ui.formatPrice(pricier.priceUsd)}).`;
      }
    }
    return comparison.summary || 'Product comparison ready.';
  }

  async executeIntent(intent) {
    if (intent.action !== 'search' && guardReadOnly(this)) return;
    const speechPhrases = [];

    switch (intent.action) {
      case 'add':
      case 'remove':
      case 'modify':
        for (const item of intent.items) {
          const phrase = await this.executeSingleItemCommand(intent.action, item);
          if (phrase) speechPhrases.push(phrase);
        }
        break;
      case 'multi': {
        const operations = Array.isArray(intent.operations) && intent.operations.length > 0
          ? intent.operations
          : intent.items.map(item => ({ action: 'add', ...item }));
        for (const operation of operations) {
          const phrase = await this.executeSingleItemCommand(operation.action || 'add', operation);
          if (phrase) speechPhrases.push(phrase);
        }
        break;
      }
      case 'search':
        await this.searchProducts(intent.searchFilters);
        speechPhrases.push(`Found search results for ${intent.searchFilters.query || 'products'}`);
        break;
      default:
        throw new Error(`Unknown action: ${intent.action}`);
    }

    if (intent.action !== 'search') {
      this.ui.renderShoppingList();
    }

    if (speechPhrases.length > 0) {
      this.speak(speechPhrases.join('. '));
    }
    return speechPhrases;
  }

  async executeSingleItemCommand(action, itemData) {
    const parsed = {
      action,
      item: itemData.item,
      quantity: itemData.quantity,
      unit: itemData.unit
    };

    switch (action) {
      case 'add':
        return await this.addItem(parsed);
      case 'remove':
        return await this.removeItem(parsed);
      case 'modify':
        return await this.modifyItem(parsed);
    }
  }

  async addItem(parsed) {
    const product = this.productCatalog.findBestMatch(parsed.item);
    const item = {
      id: crypto.randomUUID(),
      name: product?.name || parsed.item,
      category: product?.category || this.productCatalog.inferCategory(parsed.item),
      quantity: parsed.quantity || 1,
      unit: parsed.unit || (this.productCatalog.getDefaultSize?.(product) || product?.size || 'pcs'),
      productId: product?.id,
      completed: false
    };
    
    this.shoppingList.add(item);
    const message = `Added ${item.quantity} ${item.unit} of ${item.name}`;
    this.ui.showToast(message, 'success');
    this.updateSuggestions();
    return message;
  }

  async removeItem(parsed) {
    const item = this.shoppingList.findByName(parsed.item);
    if (!item) {
      throw new Error(`${parsed.item} not found in your list`);
    }
    
    this.shoppingList.remove(item.id);
    const message = `Removed ${item.name}`;
    this.ui.showToast(message, 'success');
    this.updateSuggestions();
    return message;
  }

  async modifyItem(parsed) {
    const item = this.shoppingList.findByName(parsed.item);
    if (!item) {
      throw new Error(`${parsed.item} not found in your list`);
    }
    
    if (parsed.quantity !== undefined) {
      item.quantity = parsed.quantity;
    }
    if (parsed.unit) {
      item.unit = parsed.unit;
    }
    
    this.shoppingList.update(item);
    const message = `Updated ${item.name} to ${item.quantity} ${item.unit}`;
    this.ui.showToast(message, 'success');
    this.updateSuggestions();
    return message;
  }

  async searchProducts(searchFilters) {
    const results = this.productCatalog.search({
      query: searchFilters.query,
      brand: searchFilters.brand,
      maxPrice: searchFilters.maxPrice,
      category: searchFilters.category,
      isOrganic: searchFilters.isOrganic
    });
    
    this.ui.showSearchResults(results, searchFilters);
  }

  toggleItemCompleted(id) {
    if (guardReadOnly(this)) {
      this.ui.renderShoppingList();
      return;
    }
    const item = this.shoppingList.toggleCompleted(id);
    if (item) {
      if (item.completed) {
        this.recommendationEngine.recordCompletion(item);
      } else {
        this.recommendationEngine.revertCompletion(item.id);
      }
      this.updateSuggestions();
      this.ui.renderShoppingList();
    }
  }

  adjustQuantity(id, delta) {
    if (guardReadOnly(this)) return;
    const updated = this.shoppingList.incrementQuantity(id, delta);
    this.ui.renderShoppingList();
    this.updateSuggestions();
  }

  addReminderItem(reminder) {
    if (guardReadOnly(this)) return false;
    if (!reminder) return false;
    const currentItems = this.shoppingList.getAll();
    const targetName = String(reminder.name || '').toLowerCase().trim();
    const alreadyOnList = currentItems.some(item =>
      (reminder.productId != null && item.productId != null && String(item.productId) === String(reminder.productId)) ||
      String(item.name || '').toLowerCase().trim() === targetName
    );
    if (alreadyOnList) {
      this.ui.renderReplenishmentReminders?.();
      this.ui.showToast(`${reminder.name} is already on your shopping list`, 'info');
      return false;
    }

    const product = (reminder.productId != null && this.productCatalog?.getById?.(reminder.productId)) ||
      this.productCatalog?.findBestMatch?.(reminder.name) || null;
    const newItem = {
      id: crypto.randomUUID(),
      name: product?.name || reminder.name,
      category: product?.category || reminder.category || 'Other',
      quantity: 1,
      unit: this.productCatalog?.getDefaultSize?.(product) || product?.size || 'pcs',
      productId: product?.id ?? reminder.productId ?? undefined,
      completed: false
    };

    try {
      const result = this.shoppingList.add(newItem);
      if (result === false) {
        this.ui.showToast(`Could not add ${reminder.name} to your shopping list`, 'error');
        return false;
      }
    } catch (error) {
      this.ui.showToast(error?.message || `Could not add ${reminder.name}`, 'error');
      return false;
    }

    this.recommendationEngine.markReminderAdded(reminder.productKey);
    this.ui.render();
    const message = `Added ${newItem.name} to your shopping list`;
    this.ui.showToast(message, 'success');
    this.speak(message);
    return true;
  }

  snoozeReminderItem(reminder, days = 3) {
    if (!reminder) return null;
    try {
      const record = this.recommendationEngine.snoozeReminder(reminder.productKey, { days });
      this.ui.renderReplenishmentReminders?.();
      if (record) {
        const message = `Snoozed ${reminder.name} for ${days} day${days === 1 ? '' : 's'}`;
        this.ui.showToast(message, 'info');
        this.speak(message);
      }
      return record;
    } catch (error) {
      this.ui.showToast(error.message, 'warning');
      return null;
    }
  }

  dismissReminderItem(reminder) {
    if (!reminder) return null;
    const record = this.recommendationEngine.dismissReminder(reminder.productKey);
    this.ui.renderReplenishmentReminders?.();
    if (record) {
      const message = `Dismissed reminder for ${reminder.name}`;
      this.ui.showToast(message, 'info');
      this.speak(message);
    }
    return record;
  }

  applyBudgetSwap(swap) {
    if (guardReadOnly(this)) return false;
    if (!swap?.currentItem?.id || !swap?.replacementProduct) return false;
    const current = this.shoppingList.getAll().find(i => i.id === swap.currentItem.id);
    if (!current) return false;

    const previousItem = { ...current };
    const updated = {
      ...current,
      name: swap.replacementProduct.name,
      category: swap.replacementProduct.category || current.category,
      productId: swap.replacementProduct.id
    };
    this.shoppingList.update(updated);
    this.ui.render();
    const message = `Swapped ${previousItem.name} for ${updated.name} (saves ${this.ui.formatPrice(swap.savingsUsd)})`;
    this.ui.showToast(message, 'success', () => {
      this.shoppingList.update(previousItem);
      this.ui.render();
      this.ui.showToast(`Restored ${previousItem.name}`, 'info');
    });
    this.speak(`Swapped ${previousItem.name} for ${updated.name}`);
    return true;
  }

  addComparisonProduct(product) {
    if (guardReadOnly(this)) return false;
    if (!product?.name) return false;
    const currentItems = this.shoppingList.getAll();
    const targetName = String(product.name).toLowerCase().trim();
    const alreadyOnList = currentItems.some(item =>
      (product.id != null && item.productId != null && String(item.productId) === String(product.id)) ||
      String(item.name || '').toLowerCase().trim() === targetName
    );
    if (alreadyOnList) {
      this.ui.showToast(`${product.name} is already on your shopping list`, 'info');
      return false;
    }

    const newItem = {
      id: crypto.randomUUID(),
      name: product.name,
      category: product.category || this.productCatalog?.inferCategory?.(product.name) || 'Other',
      quantity: 1,
      unit: this.productCatalog?.getDefaultSize?.(product) || product.size || 'pcs',
      productId: product.id,
      completed: false
    };
    const result = this.shoppingList.add(newItem);
    if (result === false) {
      this.ui.showToast(`Could not add ${product.name} to your shopping list`, 'error');
      return false;
    }

    this.ui.render();
    const message = `Added ${product.name} to your shopping list`;
    this.ui.showToast(message, 'success');
    this.speak(message);
    return true;
  }

  closeComparison() {
    this.ui.hideComparison?.();
  }

  dismissSuggestionItem(suggestion) {
    if (!suggestion) return false;
    const name = suggestion.product?.name || suggestion.name || '';
    const ok = this.recommendationEngine.dismissSuggestion?.(suggestion);
    if (!ok) return false;
    this.updateSuggestions();
    const lang = this.ui?.currentLanguage || 'en-US';
    this.ui.showToast(formatMessage('dismissedSuggestionToast', { name }, lang), 'info');
    return true;
  }

  generateWeeklyPlan() {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    const plan = this.recommendationEngine.generateWeeklyPlan({ lang, currency });
    this.ui.renderWeeklyPlan?.(plan);
    return plan;
  }

  toggleWeeklyPlanItem(planItemId, included) {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    const plan = this.recommendationEngine.updateWeeklyPlanItem(planItemId, { included }, { lang, currency });
    this.ui.renderWeeklyPlan?.(plan);
    return plan;
  }

  updateWeeklyPlanItemQuantity(planItemId, quantity) {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    try {
      const plan = this.recommendationEngine.updateWeeklyPlanItem(planItemId, { quantity }, { lang, currency });
      this.ui.renderWeeklyPlan?.(plan);
      return plan;
    } catch (error) {
      this.ui.showToast(error.message, 'warning');
      this.ui.renderWeeklyPlan?.();
      return null;
    }
  }

  swapWeeklyPlanItem(planItemId, replacementProductId) {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    try {
      const plan = this.recommendationEngine.swapWeeklyPlanItem(planItemId, replacementProductId, { lang, currency });
      this.ui.renderWeeklyPlan?.(plan);
      return plan;
    } catch (error) {
      this.ui.showToast(error.message, 'warning');
      return null;
    }
  }

  removeWeeklyPlanItem(planItemId) {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    const plan = this.recommendationEngine.updateWeeklyPlanItem(planItemId, { remove: true }, { lang, currency });
    this.ui.renderWeeklyPlan?.(plan);
    return plan;
  }

  approveWeeklyPlan() {
    if (guardReadOnly(this)) {
      return { addedItems: [], skippedItems: [], failedItems: [] };
    }
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    const result = this.recommendationEngine.approveWeeklyPlan({ lang, currency });
    this.ui.render();
    if (result.failedItems.length > 0) {
      this.ui.showToast(`Added ${result.addedItems.length} item(s); ${result.failedItems.length} failed and stayed in draft.`, 'warning');
      return result;
    }
    if (result.addedItems.length > 0) {
      const msg = formatMessage('weeklyPlanApprovedToast', { added: result.addedItems.length }, lang);
      this.ui.showToast(msg, 'success');
      this.speak(msg);
    } else if (result.skippedItems.length > 0) {
      const msg = formatMessage('weeklyPlanSkippedToast', { skipped: result.skippedItems.length }, lang);
      this.ui.showToast(msg, 'info');
    }
    return result;
  }

  dismissWeeklyPlan() {
    const lang = this.ui?.currentLanguage || 'en-US';
    const dismissed = this.recommendationEngine.dismissWeeklyPlan();
    this.ui.renderWeeklyPlan?.(null);
    if (dismissed) {
      const msg = formatMessage('weeklyPlanDismissedToast', {}, lang);
      this.ui.showToast(msg, 'info');
    }
    return dismissed;
  }

  addOfferProduct(offer) {
    const product = offer?.product || offer;
    if (!product?.name) return false;
    return this.addComparisonProduct(product);
  }

  addRecipeToCart(recipeOrId, options = {}) {
    if (guardReadOnly(this)) return null;
    try {
      const result = this.recipeEngine.addRecipeToCart(recipeOrId, {
        ...options,
        regionCode: this.ui.currentRegion
      });
      this.ui.render();
      this.updateSuggestions();
      const count = result.addedItems.length;
      const message = count > 0
        ? `Added ${count} ingredient${count === 1 ? '' : 's'} for ${result.recipe.name}`
        : `All ingredients for ${result.recipe.name} are already in your basket`;
      this.ui.showToast(message, count > 0 ? 'success' : 'info');
      this.speak(message);
      return result;
    } catch (error) {
      this.ui.showToast(error.message, 'warning');
      return null;
    }
  }

  updateSuggestions() {
    const lang = this.ui?.currentLanguage || 'en-US';
    const currency = this.ui?.currentCurrency || 'USD';
    const suggestions = typeof this.recommendationEngine.getContextualRecommendations === 'function'
      ? this.recommendationEngine.getContextualRecommendations({ lang, currency })
      : this.recommendationEngine.getSuggestions();
    this.ui.renderSuggestions(suggestions);
    this.ui.renderReplenishmentReminders?.();
    this.recommendationEngine.refreshWeeklyPlanDerivedTotals?.({ lang, currency });
    this.ui.renderWeeklyPlan?.();
    this.ui.renderBudgetInsights?.();
    this.ui.updateNotificationBadge?.();
    this.notificationManager?.dispatchBrowserNotifications?.({
      regionCode: this.ui?.currentRegion,
      currencyCode: currency,
      formatPrice: (usd) => this.ui.formatPrice(usd)
    });
  }

  async copyList(format) {
    const markdown = format === 'markdown';
    const options = this.ui.getExportOptions?.() || {};
    const text = markdown
      ? this.shoppingList.exportAsMarkdown(options)
      : this.shoppingList.exportAsText(options);
    try {
      await navigator.clipboard.writeText(text);
      this.ui.showToast(markdown ? 'Copied Markdown!' : 'Copied to clipboard!', 'success');
    } catch {
      this.ui.showToast('Clipboard unavailable. Select the preview text to copy it.', 'warning');
    }
  }

  async shareList() {
    const options = this.ui.getExportOptions?.() || {};
    const text = this.shoppingList.exportAsText(options);
    if (!navigator.share) return this.copyList('text');
    try {
      await navigator.share({ title: 'My Shopping List', text });
    } catch (error) {
      if (error.name !== 'AbortError') {
        this.ui.showToast('Sharing unavailable. Copy the list instead.', 'warning');
      }
    }
  }

  async copyCSV() {
    const options = this.ui.getExportOptions?.() || {};
    const csv = this.shoppingList.exportAsCSV(options);
    if (!csv) {
      this.ui.showToast('Nothing to export', 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(csv);
      this.ui.showToast('CSV copied to clipboard', 'success');
    } catch {
      this.ui.showToast('Clipboard unavailable — use Download CSV', 'warning');
    }
  }

  downloadCSV() {
    const options = this.ui.getExportOptions?.() || {};
    const csv = this.shoppingList.exportAsCSV(options);
    if (!csv) {
      this.ui.showToast('Nothing to export', 'warning');
      return;
    }
    this._triggerFileDownload(csv, 'shopping-list.csv', 'text/csv;charset=utf-8');
    this.ui.showToast('CSV downloaded', 'success');
  }

  downloadActiveExport() {
    if (this.shoppingList.items.length === 0) {
      this.ui.showToast('Nothing to export', 'warning');
      return;
    }
    const tab = this.ui.activeExportTab || 'receipt';
    if (tab === 'csv') return this.downloadCSV();
    const options = this.ui.getExportOptions?.() || {};
    if (tab === 'markdown') {
      const md = this.shoppingList.exportAsMarkdown(options);
      this._triggerFileDownload(md, 'shopping-list.md', 'text/markdown;charset=utf-8');
      this.ui.showToast('Markdown downloaded', 'success');
      return;
    }
    const text = this.shoppingList.exportAsText(options);
    this._triggerFileDownload(text, 'shopping-receipt.txt', 'text/plain;charset=utf-8');
    this.ui.showToast('Receipt text downloaded', 'success');
  }

  _triggerFileDownload(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  clearCompleted() {
    if (guardReadOnly(this)) return;
    const removedIds = this.shoppingList.clearCompleted();
    if (removedIds.length === 0) return;

    this.recommendationEngine.startNewBasket?.();
    this.ui.renderShoppingList();
    this.updateSuggestions();
    const message = `Cleared ${removedIds.length} completed item${removedIds.length === 1 ? '' : 's'}`;
    this.ui.showToast(message, 'info');
    this.speak(message);
  }

  clearList() {
    if (guardReadOnly(this)) return;
    if (this.shoppingList.items.length === 0) return;
    
    if (confirm('Clear entire shopping list?')) {
      this.shoppingList.clear();
      this.ui.renderShoppingList();
      this.ui.showToast('Shopping list cleared', 'info');
      this.speak('Shopping list cleared');
      this.updateSuggestions();
    }
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    window.app = new App();
  });
}

export { App };
