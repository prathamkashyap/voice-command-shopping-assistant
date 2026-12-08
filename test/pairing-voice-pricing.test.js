import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PairingManager } from '../public/js/pairing-manager.js';
import { VoiceRecognition, detectRestrictedContinuousVoice } from '../public/js/voice-recognition.js';
import { ProductCatalog } from '../public/js/product-catalog.js';
import { ShoppingList } from '../public/js/shopping-list.js';

function createFakeFirestore() {
  const store = new Map();
  const keyOf = (ref) => ref.path;
  return {
    store,
    api: async () => ({
      doc: (_db, ...segments) => ({ path: segments.join('/') }),
      serverTimestamp: () => 'SERVER_TS',
      setDoc: async (ref, data) => {
        store.set(keyOf(ref), data);
      },
      getDoc: async (ref) => ({
        exists: () => store.has(keyOf(ref)),
        data: () => store.get(keyOf(ref)),
      }),
      deleteDoc: async (ref) => {
        store.delete(keyOf(ref));
      },
    }),
  };
}

describe('PairingManager, VoiceRecognition & Unit-Aware Pricing', () => {
  it('creates, claims, rejects expired/self-pair codes, and cleans up pairing docs', async () => {
    const fake = createFakeFirestore();
    let clock = 1_000_000;
    const manager = new PairingManager({
      loadFirestore: fake.api,
      now: () => clock,
      random: () => 0.5,
    });

    const created = await manager.createCode({ db: {}, authUid: 'uid-host' });
    assert.equal(created.code, '550000');
    assert.ok(fake.store.has('pairings/550000'));

    await assert.rejects(
      () => manager.claimCode({ db: {}, authUid: 'uid-host', code: '550000' }),
      /Cannot pair a device with itself/
    );

    const claimed = await manager.claimCode({ db: {}, authUid: 'uid-guest', code: '550000' });
    assert.equal(claimed.ownerId, 'uid-host');
    assert.equal(fake.store.has('pairings/550000'), false);
    assert.ok(fake.store.has('users/uid-host/members/uid-guest'));

    const created2 = await manager.createCode({ db: {}, authUid: 'uid-host' });
    clock += 11 * 60 * 1000;
    await assert.rejects(
      () => manager.claimCode({ db: {}, authUid: 'uid-guest', code: created2.code }),
      /expired/
    );
  });

  it('hardens VoiceRecognition lifecycle, continuous pause/resume, and destroy', () => {
    let instance;
    class FakeSpeech {
      constructor() {
        this.starts = 0;
        this.stops = 0;
        instance = this;
      }
      start() {
        this.starts += 1;
        this.onstart?.();
      }
      stop() {
        this.stops += 1;
        this.onend?.();
      }
    }

    const results = [];
    const vr = new VoiceRecognition({
      SpeechRecognitionCtor: FakeSpeech,
      silenceTimeoutMs: 0,
      onResult: (t) => results.push(t),
    });

    vr.setContinuous(true);
    vr.start();
    assert.equal(vr.state, 'listening');
    assert.equal(vr.pauseForSpeech(), true);
    assert.equal(vr.isListening, false);
    vr.resumeAfterSpeech();
    assert.equal(vr.isListening, true);

    vr.destroy();
    assert.equal(vr.destroyed, true);
    instance.onresult?.({
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: 'add milk' } }],
    });
    assert.deepEqual(results, []);
  });

  it('estimates unit-aware prices across g/kg, ml/l, and dozen/pcs', () => {
    const catalog = new ProductCatalog();
    catalog.products = [
      { id: 1, name: 'Milk', category: 'Dairy', size: '1L', price: 4.0, keywords: ['milk'], substitutes: [] },
      { id: 2, name: 'Apples', category: 'Produce', size: '1kg', price: 6.0, keywords: ['apples'], substitutes: [] },
      { id: 3, name: 'Eggs', category: 'Dairy', size: '1 dozen', price: 3.6, keywords: ['eggs'], substitutes: [] },
    ];

    assert.equal(catalog.estimateItemPrice({ name: 'Milk', quantity: 500, unit: 'ml' }), 2.0);
    assert.equal(catalog.estimateItemPrice({ name: 'Apples', quantity: 250, unit: 'g' }), 1.5);
    assert.equal(catalog.estimateItemPrice({ name: 'Eggs', quantity: 6, unit: 'pcs' }), 1.8);
    assert.equal(catalog.getDeal({ name: 'Milk', price: 4.0 })?.badge, '15% OFF');
    assert.equal(catalog.getDeal({ name: 'Unknown', price: 4.0 }), null);

    const list = new ShoppingList();
    list.items = [
      { id: 'a', name: 'Milk', category: 'Dairy', quantity: 500, unit: 'ml' },
      { id: 'b', name: 'Apples', category: 'Produce', quantity: 250, unit: 'g' },
    ];
    assert.equal(list.getEstimatedTotal(catalog), 3.5);
  });

  it('detects restricted continuous voice on iOS Safari and maps dietary substitutes', () => {
    assert.equal(detectRestrictedContinuousVoice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', maxTouchPoints: 5 }), true);
    assert.equal(detectRestrictedContinuousVoice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36', maxTouchPoints: 0 }), false);

    const catalog = new ProductCatalog();
    catalog.products = [
      { id: 1, name: 'Bread', category: 'Bakery', size: '400g', price: 2.5, keywords: ['bread'], substitutes: [] },
      { id: 2, name: 'Multigrain Bread', category: 'Bakery', size: '400g', price: 3.2, keywords: ['bread'], substitutes: [] },
    ];
    assert.deepEqual(catalog.getSubstitutes('Bread').map(p => p.name), ['Multigrain Bread']);
  });
});
