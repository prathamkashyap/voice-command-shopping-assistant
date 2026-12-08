const PAIRED_OWNER_PREFIX = 'voice_shopping_paired_owner_';
const PAIRING_TTL_MS = 10 * 60 * 1000;

export function generatePairingCode(randomFn = Math.random) {
  const num = Math.floor(100000 + randomFn() * 900000);
  return String(num).slice(0, 6);
}

export function getPairedOwnerStorageKey(authUid) {
  return `${PAIRED_OWNER_PREFIX}${authUid}`;
}

export function readPairedOwner(authUid, storage = globalThis.localStorage) {
  if (!authUid) return null;
  try {
    return storage?.getItem(getPairedOwnerStorageKey(authUid)) || null;
  } catch {
    return null;
  }
}

export function savePairedOwner(authUid, ownerId, storage = globalThis.localStorage) {
  if (!authUid) return;
  try {
    if (ownerId && ownerId !== authUid) {
      storage?.setItem(getPairedOwnerStorageKey(authUid), ownerId);
    } else {
      storage?.removeItem(getPairedOwnerStorageKey(authUid));
    }
  } catch {
    // Ignore storage errors
  }
}

export class PairingManager {
  constructor({ loadFirestore, now = () => Date.now(), random = Math.random } = {}) {
    this.loadFirestore = loadFirestore;
    this.now = now;
    this.random = random;
    this.activeCode = null;
    this.activeExpiresAt = null;
  }

  async createCode({ db, authUid }) {
    if (!db || !authUid) {
      throw new Error('Cloud sync must be connected to generate a pairing code.');
    }
    const { doc, setDoc, deleteDoc, serverTimestamp } = await this.loadFirestore();

    if (this.activeCode) {
      try {
        await deleteDoc(doc(db, 'pairings', this.activeCode));
      } catch {
        // Ignore cleanup failures for expired/missing codes
      }
    }

    const code = generatePairingCode(this.random);
    const expiresAt = this.now() + PAIRING_TTL_MS;
    await setDoc(doc(db, 'pairings', code), {
      ownerId: authUid,
      expiresAt,
      claimedBy: null,
      createdAt: serverTimestamp(),
    });

    this.activeCode = code;
    this.activeExpiresAt = expiresAt;
    return { code, expiresAt };
  }

  async cancelCode({ db }) {
    if (!db || !this.activeCode) return;
    const code = this.activeCode;
    this.activeCode = null;
    this.activeExpiresAt = null;
    try {
      const { doc, deleteDoc } = await this.loadFirestore();
      await deleteDoc(doc(db, 'pairings', code));
    } catch {
      // Ignore cleanup errors
    }
  }

  async claimCode({ db, authUid, code }) {
    if (!db || !authUid) {
      throw new Error('Cloud sync must be connected to pair devices.');
    }
    const cleanCode = String(code || '').trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new Error('Enter a valid 6-digit pairing code.');
    }

    const { doc, getDoc, setDoc, deleteDoc, serverTimestamp } = await this.loadFirestore();
    const pairingRef = doc(db, 'pairings', cleanCode);
    const snap = await getDoc(pairingRef);
    if (!snap.exists()) {
      throw new Error('Pairing code not found or already used.');
    }

    const data = snap.data();
    if (!data?.ownerId) {
      throw new Error('Invalid pairing record.');
    }
    if (Number(data.expiresAt) <= this.now()) {
      try {
        await deleteDoc(pairingRef);
      } catch {
        // Ignore cleanup errors
      }
      throw new Error('Pairing code expired. Generate a new code.');
    }
    if (data.ownerId === authUid) {
      throw new Error('Cannot pair a device with itself.');
    }

    await setDoc(doc(db, 'users', data.ownerId, 'members', authUid), {
      code: cleanCode,
      joinedAt: serverTimestamp(),
    });

    try {
      await deleteDoc(pairingRef);
    } catch {
      // Non-fatal if cleanup fails
    }

    return { ownerId: data.ownerId, code: cleanCode };
  }

  async unpair({ db, authUid, ownerId }) {
    savePairedOwner(authUid, null);
    if (!db || !authUid || !ownerId || ownerId === authUid) return;
    try {
      const { doc, deleteDoc } = await this.loadFirestore();
      await deleteDoc(doc(db, 'users', ownerId, 'members', authUid));
    } catch {
      // Local unpair still succeeds even if offline
    }
  }
}
