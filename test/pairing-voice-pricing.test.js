import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PairingManager,
  PAIRING_CODE_PATTERN,
  formatPairingCode,
  normalizePairingCode,
} from '../public/js/pairing-manager.js';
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
      collection: (_db, ...segments) => ({ path: segments.join('/') }),
      serverTimestamp: () => 'SERVER_TS',
      setDoc: async (ref, data) => {
        store.set(keyOf(ref), data);
      },
      getDoc: async (ref) => ({
        exists: () => store.has(keyOf(ref)),
        data: () => store.get(keyOf(ref)),
      }),
      getDocs: async (colRef) => {
        const prefix = `${colRef.path}/`;
        const rows = [];
        for (const [k, v] of store.entries()) {
          if (k.startsWith(prefix)) {
            rows.push({ id: k.slice(prefix.length), data: () => v });
          }
        }
        return { forEach: (cb) => rows.forEach(cb) };
      },
      deleteDoc: async (ref) => {
        store.delete(keyOf(ref));
      },
      runTransaction: async (_db, fn) => {
        const tx = {
          get: async (ref) => ({
            exists: () => store.has(keyOf(ref)),
            data: () => store.get(keyOf(ref)),
          }),
          set: (ref, data) => { store.set(keyOf(ref), data); },
          update: (ref, patch) => {
            const cur = store.get(keyOf(ref)) || {};
            store.set(keyOf(ref), { ...cur, ...patch });
          },
          delete: (ref) => { store.delete(keyOf(ref)); },
        };
        return fn(tx);
      },
    }),
  };
}

describe('PairingManager, VoiceRecognition & Unit-Aware Pricing', () => {
  it('uses Web Crypto, formats 8-char codes, retries collisions, claims atomically, throttles, and revokes members', async () => {
    const fake = createFakeFirestore();
    let clock = 1_000_000;
    const manager = new PairingManager({
      loadFirestore: fake.api,
      now: () => clock,
    });

    const created = await manager.createCode({ db: {}, authUid: 'uid-host' });
    assert.match(created.code, PAIRING_CODE_PATTERN);
    assert.equal(formatPairingCode(created.code), `${created.code.slice(0, 4)}-${created.code.slice(4)}`);
    assert.equal(normalizePairingCode(` ${created.code.slice(0, 4).toLowerCase()}-${created.code.slice(4).toLowerCase()} `), created.code);
    assert.ok(fake.store.has(`pairings/${created.code}`));

    // Collision retry: pre-seed 'KKKKKKKK' (alphabet index 16 for 0.5) owned by someone else
    fake.store.set('pairings/KKKKKKKK', { ownerId: 'other-user', expiresAt: clock + 60_000, claimedBy: null });
    let seq = 0;
    const collidingManager = new PairingManager({
      loadFirestore: fake.api,
      now: () => clock,
      random: () => (seq++ < 8 ? 0.5 : 0.75),
    });
    const retried = await collidingManager.createCode({ db: {}, authUid: 'uid-host-2' });
    assert.notEqual(retried.code, 'KKKKKKKK');

    await assert.rejects(
      () => manager.claimCode({ db: {}, authUid: 'uid-host', code: created.code }),
      /Cannot pair a device with itself/
    );

    const claimed = await manager.claimCode({
      db: {},
      authUid: 'uid-guest',
      code: formatPairingCode(created.code).toLowerCase(),
    });
    assert.equal(claimed.ownerId, 'uid-host');
    assert.equal(fake.store.has(`pairings/${created.code}`), false);
    assert.ok(fake.store.has('users/uid-host/members/uid-guest'));

    // Owner lists and revokes member
    const members = await manager.listMembers({ db: {}, authUid: 'uid-host' });
    assert.equal(members.length, 1);
    assert.equal(members[0].uid, 'uid-guest');
    await manager.revokeMember({ db: {}, authUid: 'uid-host', memberUid: 'uid-guest' });
    assert.equal(fake.store.has('users/uid-host/members/uid-guest'), false);

    // Expiry check
    const created2 = await manager.createCode({ db: {}, authUid: 'uid-host' });
    clock += 11 * 60 * 1000;
    await assert.rejects(
      () => manager.claimCode({ db: {}, authUid: 'uid-guest', code: created2.code }),
      /expired/
    );

    // Client-side attempt throttling after 5 failed claims
    const throttled = new PairingManager({ loadFirestore: fake.api, now: () => clock });
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(() => throttled.claimCode({ db: {}, authUid: 'uid-guest', code: 'bad' }));
    }
    await assert.rejects(
      () => throttled.claimCode({ db: {}, authUid: 'uid-guest', code: '23456789' }),
      /Too many pairing attempts/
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
