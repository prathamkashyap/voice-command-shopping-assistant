const PAIRED_OWNER_PREFIX = 'voice_shopping_paired_owner_';
const PAIRING_TTL_MS = 10 * 60 * 1000;
const MAX_CREATE_ATTEMPTS = 5;
const MAX_CLAIM_ATTEMPTS = 5;
const CLAIM_COOLDOWN_MS = 60 * 1000;
export const PAIRING_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const PAIRING_CODE_LENGTH = 8;
export const PAIRING_CODE_PATTERN = /^[2-9A-HJ-NP-Z]{8}$/;
export const PAIRING_ROLES = ['editor', 'viewer'];
export const DEFAULT_PAIRING_ROLE = 'editor';

export function normalizePairingRole(role) {
  return role === 'viewer' ? 'viewer' : 'editor';
}

export function normalizePairingCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[\s-]+/g, '');
}

export function formatPairingCode(code) {
  const clean = normalizePairingCode(code);
  if (!PAIRING_CODE_PATTERN.test(clean)) return String(code || '');
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

export function generatePairingCode(randomSource = null) {
  const len = PAIRING_ALPHABET.length;
  if (typeof randomSource === 'function') {
    let out = '';
    for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
      const idx = Math.min(len - 1, Math.max(0, Math.floor(randomSource() * len)));
      out += PAIRING_ALPHABET[idx];
    }
    return out;
  }
  const webCrypto = globalThis.crypto;
  if (!webCrypto || typeof webCrypto.getRandomValues !== 'function') {
    throw new Error('Secure random number generator unavailable.');
  }
  const maxUnbiased = Math.floor(256 / len) * len;
  const buf = new Uint8Array(1);
  let out = '';
  while (out.length < PAIRING_CODE_LENGTH) {
    webCrypto.getRandomValues(buf);
    if (buf[0] < maxUnbiased) {
      out += PAIRING_ALPHABET[buf[0] % len];
    }
  }
  return out;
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
  constructor({ loadFirestore, now = () => Date.now(), random = null } = {}) {
    this.loadFirestore = loadFirestore;
    this.now = now;
    this.random = random;
    this.activeCode = null;
    this.activeExpiresAt = null;
    this.failedClaimTimestamps = [];
  }

  _checkClaimThrottle() {
    const cutoff = this.now() - CLAIM_COOLDOWN_MS;
    this.failedClaimTimestamps = this.failedClaimTimestamps.filter((ts) => ts > cutoff);
    if (this.failedClaimTimestamps.length >= MAX_CLAIM_ATTEMPTS) {
      throw new Error('Too many pairing attempts. Please wait 60 seconds before trying again.');
    }
  }

  _recordFailedClaim() {
    this.failedClaimTimestamps.push(this.now());
  }

  async createCode({ db, authUid, role = DEFAULT_PAIRING_ROLE } = {}) {
    if (!db || !authUid) {
      throw new Error('Cloud sync must be connected to generate a pairing code.');
    }
    const normalizedRole = normalizePairingRole(role);
    const { doc, deleteDoc, runTransaction, serverTimestamp } = await this.loadFirestore();

    if (this.activeCode) {
      try {
        await deleteDoc(doc(db, 'pairings', this.activeCode));
      } catch {
        // Ignore cleanup failures for expired/missing codes
      }
      this.activeCode = null;
      this.activeExpiresAt = null;
    }

    for (let attempt = 0; attempt < MAX_CREATE_ATTEMPTS; attempt += 1) {
      const code = generatePairingCode(this.random);
      const pairingRef = doc(db, 'pairings', code);
      const expiresAt = this.now() + PAIRING_TTL_MS;

      const created = await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(pairingRef);
        if (existing.exists()) {
          const data = existing.data();
          if (Number(data?.expiresAt) > this.now()) {
            return false;
          }
          if (data?.ownerId === authUid) {
            transaction.delete(pairingRef);
          } else {
            return false;
          }
        }
        transaction.set(pairingRef, {
          ownerId: authUid,
          expiresAt,
          claimedBy: null,
          role: normalizedRole,
          createdAt: serverTimestamp(),
        });
        return true;
      });

      if (created) {
        this.activeCode = code;
        this.activeExpiresAt = expiresAt;
        return { code, expiresAt, role: normalizedRole };
      }
    }

    throw new Error('Could not allocate a unique pairing code. Please try again.');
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

  async claimCode({ db, authUid, code, deviceLabel = null } = {}) {
    if (!db || !authUid) {
      throw new Error('Cloud sync must be connected to pair devices.');
    }
    this._checkClaimThrottle();

    const cleanCode = normalizePairingCode(code);
    if (!PAIRING_CODE_PATTERN.test(cleanCode)) {
      this._recordFailedClaim();
      throw new Error('Enter a valid 8-character pairing code.');
    }

    const { doc, deleteDoc, runTransaction, serverTimestamp } = await this.loadFirestore();
    const pairingRef = doc(db, 'pairings', cleanCode);

    try {
      const result = await runTransaction(db, async (transaction) => {
        const snap = await transaction.get(pairingRef);
        if (!snap.exists()) {
          throw new Error('Pairing code not found or already used.');
        }

        const data = snap.data();
        if (!data?.ownerId) {
          throw new Error('Invalid pairing record.');
        }
        if (data.claimedBy) {
          throw new Error('Pairing code already used.');
        }
        if (Number(data.expiresAt) <= this.now()) {
          throw new Error('Pairing code expired. Generate a new code.');
        }
        if (data.ownerId === authUid) {
          throw new Error('Cannot pair a device with itself.');
        }

        const role = normalizePairingRole(data.role);
        const memberRecord = {
          code: cleanCode,
          role,
          joinedAt: serverTimestamp(),
        };
        const cleanLabel = typeof deviceLabel === 'string' ? deviceLabel.trim().slice(0, 60) : '';
        if (cleanLabel) {
          memberRecord.deviceLabel = cleanLabel;
        }

        transaction.update(pairingRef, { claimedBy: authUid });
        transaction.set(doc(db, 'users', data.ownerId, 'members', authUid), memberRecord);

        return { ownerId: data.ownerId, code: cleanCode, role };
      });

      try {
        await deleteDoc(pairingRef);
      } catch {
        // Non-fatal if cleanup fails; claimedBy already prevents replay
      }

      this.failedClaimTimestamps = [];
      return result;
    } catch (error) {
      this._recordFailedClaim();
      throw error;
    }
  }

  async listMembers({ db, authUid }) {
    if (!db || !authUid) return [];
    const { collection, getDocs } = await this.loadFirestore();
    const snap = await getDocs(collection(db, 'users', authUid, 'members'));
    const members = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data() || {};
      members.push({
        uid: docSnap.id,
        ...data,
        role: normalizePairingRole(data.role),
      });
    });
    return members;
  }

  async updateMemberRole({ db, authUid, memberUid, role }) {
    if (!db || !authUid || !memberUid) {
      throw new Error('Owner and member IDs are required to update role.');
    }
    if (!PAIRING_ROLES.includes(role)) {
      throw new Error('Role must be editor or viewer.');
    }
    const { doc, updateDoc, serverTimestamp } = await this.loadFirestore();
    await updateDoc(doc(db, 'users', authUid, 'members', memberUid), {
      role,
      updatedAt: serverTimestamp(),
    });
    return { memberUid, role };
  }

  async revokeMember({ db, authUid, memberUid }) {
    if (!db || !authUid || !memberUid) {
      throw new Error('Owner and member IDs are required to revoke access.');
    }
    const { doc, deleteDoc } = await this.loadFirestore();
    await deleteDoc(doc(db, 'users', authUid, 'members', memberUid));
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
