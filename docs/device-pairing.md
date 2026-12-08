# Cross-Device 8-Character Pairing Protocol

The pairing flow lets a user link a phone and laptop shopping list using Firebase Anonymous Auth and Firestore without creating an account or requiring Cloud Functions (compatible with the $0 Spark Plan).

## Handshake Flow

1. **Device A (Host)** clicks **Pair another device → Generate Code**.
   - `PairingManager.createCode()` generates an 8-character Base32 code (`^[2-9A-HJ-NP-Z]{8}$`, 32-character alphabet excluding ambiguous `0/O/1/I`, 40 bits of entropy) using `crypto.getRandomValues()` with rejection sampling.
   - It writes a short-lived document at `pairings/{code}` with `{ ownerId: authUidA, expiresAt: now + 10m, claimedBy: null, createdAt: serverTimestamp() }`.
2. **Device B (Guest)** enters the 8-character code (hyphens/case optional, e.g. `ABCD-EFGH`) and clicks **Join List**.
   - `PairingManager.claimCode()` runs a Firestore transaction (`runTransaction`) on `pairings/{code}`, verifying it exists, `claimedBy == null`, `expiresAt > now`, and `ownerId !== authUidB`.
   - In the same transaction, it sets `claimedBy: authUidB` on `pairings/{code}` and creates `users/{ownerId}/members/{authUidB}` with `{ code, joinedAt: serverTimestamp() }`.
   - After commit, it deletes the temporary `pairings/{code}` document and persists `ownerId` in `localStorage` under `voice_shopping_paired_owner_{authUidB}`.
3. **Sync Handover**:
   - `SyncManager.init()` resolves `userId = readPairedOwner(authUid) || authUid`, enters the shared account outbox, and attaches the realtime Firestore listener on `users/{ownerId}/shoppingList`.
4. **Unpairing, Revocation & Local Mode**:
   - Clicking **Leave Shared List** deletes `users/{ownerId}/members/{authUidB}` (when online), clears the local pairing key, and re-initializes `SyncManager` back to `authUidB`.
   - The host can list and revoke paired devices at any time via `PairingManager.listMembers()` and `PairingManager.revokeMember()`.
   - `Device list` (`?mode=local`) remains isolated for purely offline/local usage.

## Security Model & Edge Cases
- **No Collection Enumeration**: `firestore.rules` sets `allow list: if false;` on `pairings/{code}`, blocking `getDocs(collection(db, 'pairings'))`. Single-document `allow get` requires authentication and a valid 8-character format (`^[2-9A-HJ-NP-Z]{8}$`), where 40-bit entropy (`32^8 ≈ 1.1 × 10^12`) defeats practical guessing within the 10-minute TTL.
- **Server-Side Expiry & Replay Protection**: `firestore.rules` enforces `expiresAt > request.time.toMillis()`, `expiresAt <= request.time.toMillis() + 600000`, `createdAt == request.time`, atomic `claimedBy == null -> request.auth.uid` updates, immutable `members` updates, and `userId != memberUid`.
- **Client Throttling Boundary**: The 5-attempt / 60-second cooldown in `PairingManager` is UX-level throttling only (bypassable by modified clients); real enforcement lives in `firestore.rules`.
- **Concurrent Claims**: Because `claimCode()` uses `runTransaction` and `firestore.rules` requires `claimedBy == null` on update, a second concurrent claim cannot overwrite `claimedBy` or create a second membership.
- **Delete Authorization**: `pairings/{code}` deletion is permitted only to `ownerId`, `claimedBy`, or a device with an existing `users/{ownerId}/members/{authUidB}` record.
- **Offline Unpair**: If a guest unpairs while offline, the local pairing key is cleared immediately; the `members/{authUidB}` document can be removed later or revoked by the host.
