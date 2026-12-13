# Security Specification — Phase 0 (Payload-First Security TDD)

## 1. Data Invariants

1. **PII & Workspace Isolation (`/users/{userId}`)**:
   - Every `/users/{userId}` document contains PII (`email`, `displayName`). Reads (`get`) are strictly restricted to the authenticated owner (`request.auth.uid == userId`). Blanket `list` queries on `/users` are denied (`allow list: if false`).
   - `ownerUid` must equal `request.auth.uid` on creation and is immutable on update.
   - `createdAt` must equal `request.time` on creation and is immutable on update; `updatedAt` must equal `request.time` on both creation and update.
   - Bounded lists (`companies` <= 50, `years` <= 50, `mizanCategories` <= 200) prevent unbounded array growth / Denial of Wallet.

2. **Master Gate & Relational Sync (`/users/{userId}/stockItems`, `/movements`, `/issuedInvoices`)**:
   - No subcollection record may exist or be modified unless the parent `/users/{userId}` document exists (or is committed atomically in the same batch via `getAfter()`) and belongs to `request.auth.uid` (`ownerUid == request.auth.uid`).
   - Every subcollection write requires `request.auth.token.email_verified == true`.
   - Every subcollection `allow list` rule enforces `isOwner(userId) && resource.data.ownerUid == request.auth.uid` on the server—never trusting client-only filters.

3. **Strict Keys, Path Hardening, & Temporal Integrity**:
   - Document IDs (`userId`, `itemId`, `movementId`, `invoiceId`) must match `^[a-zA-Z0-9_\-]+$` with length <= 128.
   - Creates enforce `keys().hasAll(...) && keys().hasOnly(...)` to block shadow/ghost fields.
   - Updates enforce standalone `isValid[Entity](incoming())` AND `incoming().diff(existing()).affectedKeys().hasOnly(...)` with immutable `id`, `ownerUid`, and `createdAt`.
   - No binary/base64 `fileDataUrl` blobs are accepted in `issuedInvoices`.

---

## 2. The "Dirty Dozen" Attack Payloads

1. **Identity Spoofing on Workspace Create**: Unauthenticated or wrong UID creates `/users/victim_uid` with `ownerUid: "attacker_uid"`. -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Authenticated user with `email_verified: false` tries to create `/users/{uid}/stockItems/item1`. -> `PERMISSION_DENIED`.
3. **PII Cross-User Read**: Authenticated User B calls `get(/users/userA)` to read User A's email/companies. -> `PERMISSION_DENIED`.
4. **Blanket User List Scraping**: Authenticated User B queries `collection(db, "users")` (`list`). -> `PERMISSION_DENIED`.
5. **Shadow / Ghost Field Injection**: Owner creates stock item with extra `{ isAdmin: true, verified: true }`. -> `PERMISSION_DENIED` (`hasOnly` rejects).
6. **Document ID Poisoning (1KB+ junk ID)**: Owner writes `/users/{uid}/stockItems/${"a".repeat(500)}`. -> `PERMISSION_DENIED` (`isValidId` rejects).
7. **Orphaned Subcollection Write (Bypassing Master Gate)**: User writes `/users/{uid}/movements/mov1` when parent `/users/{uid}` does not exist (and isn't in batch). -> `PERMISSION_DENIED` (`getAfter` parent check rejects).
8. **Immutable Field Tampering (`ownerUid` / `createdAt` overwrite)**: Owner updates stock item changing `ownerUid` or `createdAt`. -> `PERMISSION_DENIED` (`affectedKeys().hasOnly(...)` + immutability check rejects).
9. **Client Timestamp Forgery**: Owner sends `updatedAt: "2020-01-01T00:00:00Z"` or client `Date` instead of `request.time`. -> `PERMISSION_DENIED` (`incoming().updatedAt == request.time` rejects).
10. **Type & Boundary Poisoning (1MB string)**: Owner updates `urunAdi` to a 5,000-character string or sets `kdvOrani: 999`. -> `PERMISSION_DENIED` (`isValidStockItem` rejects).
11. **Unbounded Array / Denial of Wallet**: Owner updates `/users/{uid}` with `mizanCategories` containing 500 elements or non-string first element `[123]`. -> `PERMISSION_DENIED`.
12. **Binary Blob / Enum Tampering on Movement/Invoice**: Owner writes `islemTipi: "hack"` on movement or injects disallowed `fileDataUrl` field on `issuedInvoices`. -> `PERMISSION_DENIED`.
