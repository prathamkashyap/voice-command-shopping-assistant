# Cross-Device 6-Digit Pairing Protocol

The 6-digit pairing flow lets a user link a phone and laptop shopping list using Firebase Anonymous Auth and Firestore without creating an account or requiring Cloud Functions (compatible with the $0 Spark Plan).

## Handshake Flow

1. **Device A (Host)** clicks **Pair another device → Generate Code**.
   - `PairingManager.createCode()` writes a short-lived document at `pairings/{code}` (`^[0-9]{6}$`) with `{ ownerId: authUidA, expiresAt: now + 10m, claimedBy: null, createdAt: serverTimestamp() }`.
2. **Device B (Guest)** enters the 6-digit code and clicks **Join List**.
   - `PairingManager.claimCode()` reads `pairings/{code}`, verifies it exists, has not expired, and is not owned by the same `authUidB`.
   - It writes `users/{ownerId}/members/{authUidB}` with `{ code, joinedAt: serverTimestamp() }`, deletes the temporary `pairings/{code}` document, and persists `ownerId` in `localStorage` under `voice_shopping_paired_owner_{authUidB}`.
3. **Sync Handover**:
   - `SyncManager.init()` resolves `userId = readPairedOwner(authUid) || authUid`, enters the shared account outbox, and attaches the realtime Firestore listener on `users/{ownerId}/shoppingList`.
4. **Unpairing & Local Mode**:
   - Clicking **Leave Shared List** deletes `users/{ownerId}/members/{authUidB}` (when online), clears the local pairing key, and re-initializes `SyncManager` back to `authUidB`.
   - `Device list` (`?mode=local`) remains isolated for purely offline/local usage.

## Security & Edge Cases
- **Delete Authorization**: `pairings/{code}` deletion is permitted only to the `ownerId` or a device that has already created its `users/{ownerId}/members/{authUidB}` record, preventing arbitrary unauthenticated or outsider deletion.
- **Concurrent Claims**: Because `claimCode()` deletes `pairings/{code}` after creating membership, a second concurrent claim either fails with `Pairing code not found or already used.` or is rejected if expired (`expiresAt <= now`).
- **Offline Unpair**: If a guest unpairs while offline, the local pairing key is cleared immediately; the `members/{authUidB}` document can be removed later or revoked by the host.
