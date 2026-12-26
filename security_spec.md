# Security Specification & Data Invariants — Kestrel Desk

## Data Invariants
1. **Strict Owner Isolation (Zero Trust)**: Every document in `/users/{userId}`, `/botConfigs/{configId}`, `/trades/{tradeId}`, and `/brokerProfiles/{profileId}` belongs to a single verified `request.auth.uid`. Non-owners cannot `get`, `list`, `create`, `update`, or `delete` another trader's records.
2. **PII Isolation**: User email addresses exist strictly inside `/users/{userId}` and are readable only by `userId == request.auth.uid`.
3. **No Secret Storage in Firestore**: API keys, secrets, and bearer tokens for Binance and MetaTrader 5 are never accepted in Firestore documents (`brokerProfiles` uses strict `hasOnly` allowlisting).
4. **Immutable Ownership & Temporal Integrity**: `ownerId` and `createdAt` cannot be modified after creation. `createdAt` on create and `updatedAt` on create/update must equal server `request.time`.
5. **Terminal State Locking**: Closed or cancelled trade records (`status in ['closed', 'cancelled']`) cannot be mutated afterwards.
6. **Verified Identity**: All write operations require `request.auth.token.email_verified == true`.
7. **Action-Based Updates & Strict Boundaries**: Updates must satisfy `isValid[Entity](incoming())` and restrict changed keys using `affectedKeys().hasOnly(...)`. Every string has `.size()` bounds and arrays are capped (`symbols.size() <= 10`).

## Dirty Dozen Adversarial Payloads
1. **Identity Spoofing on User Create**: Creating `/users/alice` with `ownerId: "bob"`. -> `PERMISSION_DENIED`
2. **Shadow Field / Ghost Key Injection**: Creating a `brokerProfile` with an extra `apiSecret: "sk_live_xxx"` key. -> `PERMISSION_DENIED`
3. **Unverified Email Write**: Creating a `botConfig` when `request.auth.token.email_verified == false`. -> `PERMISSION_DENIED`
4. **Cross-User Query Scraping**: Listing `/trades` without filtering `where('ownerId', '==', auth.uid)`. -> `PERMISSION_DENIED`
5. **ID Poisoning**: Creating `/botConfigs/` with a 500-char ID containing invalid characters (`../bad`). -> `PERMISSION_DENIED`
6. **Ownership Transfer on Update**: Updating a `botConfig` to change `ownerId` from `alice` to `bob`. -> `PERMISSION_DENIED`
7. **Client Timestamp Forgery**: Creating a `trade` with `createdAt` backdated to `2020-01-01`. -> `PERMISSION_DENIED`
8. **Terminal State Tampering**: Updating a `trade` whose existing status is `'closed'` to change `realizedPnl`. -> `PERMISSION_DENIED`
9. **Unbounded Array Flood**: Creating a `botConfig` with `symbols` containing 50 strings. -> `PERMISSION_DENIED`
10. **Value Poisoning on Update**: Updating `riskPerTradePct` to `"not-a-number"` or `999`. -> `PERMISSION_DENIED`
11. **PII Cross-Read**: Signed-in user `bob` attempting `get /users/alice`. -> `PERMISSION_DENIED`
12. **Immutable CreatedAt Rewrite**: Updating `brokerProfile.createdAt` to a new timestamp. -> `PERMISSION_DENIED`
