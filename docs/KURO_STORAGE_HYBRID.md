# KURO hybrid backend and file storage policy

## Current production boundary

- Cloudflare Workers serves KURO Lab and provides the application's API relay.
- Supabase remains the production system for Auth, Postgres/Data API, Realtime, and Edge Functions until each replacement has passed parity and security checks.
- Supabase Storage remains the source of truth for uploaded file binaries. Existing bucket names, object keys, access modes, and stored URLs are preserved.
- The Cloudflare D1 database named `kuro-migration-copy` is a migration/staging copy only. It is attached to the production Worker as `KURO_MIGRATION_DB` solely for admin-only, read-only migration diagnostics; regular application API traffic is not routed to it. It is not the live application database.
- A separate D1 database named `kuro-app-data-mirror` is bound as `KURO_APP_DB`. It is a one-way, read-only mirror of 61 allowlisted Supabase tables, refreshed by the scheduled outbox sync Worker. Only explicit read-only Worker routes use it; Supabase remains authoritative for all writes.
- Cloudflare R2 is not required for this architecture and must not be enabled by registering a payment card solely for this migration.

## Storage-only relay

The Worker exposes `POST /api/kuro-storage-relay` for Supabase Storage API requests and `GET /api/kuro-storage-relay?resource=...` for media reads.

The endpoint validates that all upstream paths belong to `/storage/v1/`. It rejects PostgREST, Auth, Realtime, and Edge Function paths. Read access remains restricted by the existing public-object and token-signed KURO SNS private-media checks. Uploads, deletes, and signed URL creation continue to be authorized by Supabase Storage policies and the user's session.

Application clients route Storage API calls through this endpoint while their non-Storage Supabase requests continue through the existing `/api/cloudflare-relay` route. Public media URLs used by the application are normalized to the Storage-only endpoint. The file bytes are still stored in Supabase; the Worker only relays requests and responses.

## Existing application media areas

The integration preserves the existing Storage usage for:
- account avatars
- KURO Store assets
- KURO SNS public media
- KURO SNS private media

Do not rename buckets, move files, rewrite object keys, change public/private settings, or delete objects as part of the database migration.

## Next migration stages

1. Keep the current production Supabase Auth and database active while the Cloudflare D1 copy is audited.
2. Port API operations to Workers/D1 in small groups. Implement equivalent ownership checks, validation, authorization, and audit logging before routing production traffic to D1.
3. Test login/session behavior, profile updates, SNS posts and private messages, shop purchases/inventory, KC and point records, game rankings, matchmaking, and notifications.
4. Use shadow reads or an isolated test environment to compare old and new results. Never allow a partially migrated writer to split authoritative records across production systems.
5. Only after parity, security review, backup, and rollback checks should a production feature be switched from Supabase Postgres to D1.
6. Keep Supabase Storage as the file origin unless a separately approved storage migration is planned.

## Safety and rollback

- No production data is deleted or moved by the Storage-only relay.
- No Supabase database or authentication endpoint is moved by this change.
- No R2 bucket, paid subscription, or payment-card registration is needed.
- To roll back the routing change, revert the Storage endpoint references and Worker route together; the underlying Supabase objects remain unchanged.

## Active application read mirror (2026-11-28)

The production Worker also has the separate `KURO_APP_DB` binding for the live-current-state mirror. The mirror is updated from Supabase outbox events once per minute. Current read-only application routes include home banners, authenticated portal history, public player XP/level/KC summary, the public level leaderboard, and public game leaderboards for the main ranking page/homepage showcase. The data may be briefly behind Supabase. The authenticated KC balance/history view also uses `/api/kuro-d1/coin-summary` first, but automatically falls back to the existing Supabase Edge Function until the initial ledger snapshot is confirmed complete.

No XP award, KC award, shop purchase/refund, admin adjustment, game result, or matchmaking write is handled by this D1 read mirror. Mirroring ledgers does not change write authority; award, spend, admin, milestone, and notification transactions remain on Supabase until they can move together with their idempotency and verification rules. Game Studio create/edit/publish writes also remain on Supabase; the new D1 game catalogue/content routes are read-only. Their existing Supabase triggers, routines, Edge Functions, and transaction boundaries remain authoritative.

## D1 read-only diagnostic stage (2026-11-28)

- The existing database `kuro-migration-copy` is attached to the production Worker as `KURO_MIGRATION_DB`.
- The new `GET /api/migration/health` route is admin-only. It verifies the live admin role through the existing Supabase Security Gate, not through the copied `admin_users` table.
- The route executes only `SELECT COUNT(*)` statements against the D1 schema manifest's validated table names. It compares the actual D1 row count for each of the 89 copied tables with the manifest's copied row count.
- The diagnostic returns only counts, table names with count differences, and copy timestamps. It never returns user records or personal data and performs no writes to D1. The live Security Gate may write its normal audit event to Supabase.
- `/admin/migration.html` displays these checks. It requires an existing admin login.
- This diagnostic verifies internal D1 copy integrity, not live parity with Supabase. Source row estimates are approximate and are displayed separately from actual D1 count mismatches.
- This section describes the isolated `KURO_MIGRATION_DB` diagnostics database only. No application reads or writes are routed to that staging database. The separate `KURO_APP_DB` mirror serves only the explicitly documented read-only projections; Supabase Auth, Postgres writes, Realtime, Edge Functions, and Storage remain production sources of truth.
- Do not switch any production feature to D1 until per-feature read/write parity, authorization/RLS equivalence, transactional behavior, rollback, and live-data synchronization have been implemented and tested.

## D1 structural readiness audit (2026-11-28)

The admin-only `GET /api/migration/structure` endpoint measures D1 catalog metadata using read-only queries. It returns aggregate schema counts only and does not return user rows or perform D1 writes. Authorization is checked against the live Supabase Security Gate; copied D1 admin records are never trusted for access control.

PostgreSQL source snapshot captured on 2026-11-28:

- 89 public base tables and 642 base-table columns; one view (`kuro_public_game_rewards`) with 8 columns.
- 89 tables have RLS enabled, with 136 policies.
- 257 PostgreSQL indexes, 150 foreign-key constraints, 89 primary-key constraints spanning 117 primary-key columns, 17 unique constraints, and 197 check constraints.
- 119 user-defined triggers and 92 SQL routines.

D1 live catalog audit:

- 89 manifest tables exist, with 642 columns and 117 primary-key columns. The per-table column counts were checked against the PostgreSQL base-table inventory and matched.
- D1 currently reports 82 indexes, zero foreign-key constraints, and zero triggers. The `kuro_public_game_rewards` view has since been created in the staging copy and verified to expose 8 columns and 5 rows, matching the Supabase view's row count at the time of comparison.
- SQLite/D1 does not provide PostgreSQL Row Level Security policies or PostgreSQL SQL routines as drop-in equivalents. Their required authorization and business logic must be inventoried and implemented in Workers (or another explicitly tested equivalent).
- Index counts are not expected to be copied one-for-one; all query paths must be reviewed and indexed for the D1 workload.

The dashboard deliberately reports `cutoverAllowed: false` for the isolated migration staging copy. Matching table/column counts is only a structural checkpoint, not proof of type/default/constraint/transaction/RLS/business-logic parity. This status does not disable the separate `KURO_APP_DB` read-only mirror endpoints. Keep all writes and non-migrated reads on Supabase until every relevant policy, constraint, trigger, view, and routine has been reviewed and replaced, and functional/security parity plus rollback tests pass.

## First PostgreSQL view port (2026-11-28)

The read-only PostgreSQL view `public.kuro_public_game_rewards` was ported to the isolated D1 staging copy as `kuro_public_game_rewards`:

```sql
CREATE VIEW IF NOT EXISTS kuro_public_game_rewards AS
SELECT game_id, mode, reward_amount, enabled, required_cpu_difficulty,
       reward_label, reward_type, score_tiers
FROM kuro_coin_game_rewards
WHERE enabled = 1 AND reward_amount > 0;
```

Verification:
- PostgreSQL source view: 8 columns and 5 rows at comparison time.
- D1 staged view: 8 columns and 5 rows.
- D1 staged view row count equals the qualifying base-table row count (enabled and positive reward amount).
- The Worker structure endpoint compares the view and column counts. This is a staging migration only; no production API read has been rerouted.

## PostgreSQL routine, trigger, and RLS inventory (2026-11-28)

Read-only catalog inspection identified:
- 92 public routines: 72 marked `SECURITY DEFINER`, 86 written in PL/pgSQL and 6 in SQL.
- 119 user-defined triggers across 29 trigger functions.
- 136 public RLS policies across 41 tables; all 89 public base tables currently have RLS enabled.
- A single source view was found and has been ported to D1 staging as described above.

High-risk routine groups that need feature-level migration plans:
- Game state and matchmaking: Daifugo, Sevens, UNON, Werewolf, and online room joins/leaves.
- Game results and economy: score submission, verified Tic-Tac-Toe/number results, win events, KC awards, level/XP awards, and related ledger updates.
- Store and entitlements: purchase, free item claim, inventory discard, equipped item changes, and studio membership.
- Account/security: IP ban administration/checks, username rate limiting, account suspension enforcement, and new-user setup.
- Notifications and SNS: chat/post notification triggers and reply creation.

Important migration rule:
- The 72 `SECURITY DEFINER` routines must not be copied as if they were ordinary SQL. Each needs a documented caller, authenticated identity source, authorization check, transaction boundary, idempotency key where needed, and expected side effects before a Worker replacement is enabled.
- Triggers must be mapped to the operations that currently fire them. In particular, score-to-record synchronization, reward and level ledger writes, notifications, and account-suspension guards must remain atomic with their parent operation.
- RLS policy migration is per table and action (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), not a single generic authenticated-user check.
- Pure read-only utilities can be ported separately, but are not production-routed until output parity and authorization behavior are tested.

Recommended sequence:
1. Finish the routine-to-caller and trigger-to-write-operation map for one feature at a time.
2. Port low-risk read-only projections and verify result parity.
3. Implement one feature's Worker handlers with explicit user identity derived from verified sessions, ownership checks, and D1 transactions.
4. Run functional, negative-authorization, concurrency, and rollback tests in staging.
5. Only then consider switching that feature's production traffic.

## Read-only level calculation routine port (2026-11-28)

Two deterministic read-only routines have been ported into the admin-only Worker preview:
- `kuro_level_xp_required`: reads the copied `kuro_level_thresholds` rows and applies the PostgreSQL fallback curve above the highest explicit threshold.
- `kuro_level_for_xp`: resolves the highest configured level for the supplied total XP, then advances through the same fallback curve.

The admin-only `GET /api/migration/level-preview` route:
- Reads only the ten copied threshold rows from D1.
- Checks that those threshold rows match the PostgreSQL source snapshot.
- Compares ten known XP-to-level cases captured from the live PostgreSQL routines.
- Returns only the deterministic test values and parity status.
- Does not write D1 or Supabase data and does not change any production route.

The preview is not a replacement for XP award/ledger routines. Those writes remain on Supabase until their trigger, transaction, and authorization semantics are ported and tested.


## KURO SNS profile, follows and notifications cutover — 2026-11-29

- KURO SNS profile editing and the authenticated `my-profile` endpoint use Supabase `public.profiles` as the canonical account record. The Worker verifies the current Supabase Auth session, reads and updates only the caller's profile through PostgREST/RLS, and updates the legacy `display_name` alias with `username`. D1 `profiles` rows remain an outbox-fed projection for service joins, leaderboards, and historical reads; they are not the write authority.
- Profile edits propagate to all six active D1 profile mirrors. Case-insensitive username uniqueness is enforced by indexes on all six D1 databases. Supabase outbox replay compares `updated_at` to prevent an older profile event from reverting a newer D1 edit.
- Follow/unfollow, follow counts/lists and first-login official-account follow now use the authenticated Cloudflare social API. Supabase follow events are no longer replayed over the SNS D1 follow table.
- Notifications are read, marked read and deleted from SNS D1. New follow, post-like, reply, direct-message and group-mention notifications are copied with the same ID to Backend, Admin and Store D1. Read/delete changes are applied to those mirrors too.
- Supabase Auth remains the identity provider. Supabase Storage remains the existing file store for profile avatars and all other image binaries. Existing image upload/removal behavior and media paths were left unchanged.


### Notification aggregation and deletion parity — 2026-11-29

- The SNS notification API merges the latest notifications from SNS, Backend, Admin and Store D1 by notification ID. If any existing copy is marked read, the merged view also displays it as read.
- Notification read/delete writes update all four notification D1s. New SNS/chat notices are copied idempotently to Backend, Admin and Store. Deleting a direct or group chat message/group also removes its mirrored notification copies, preventing old chat notices from reappearing in the merged view.
- Store-generated coin/level notices are included in the SNS view even when those trigger-generated rows exist only in Store D1.


- Notification GET merges rows from SNS, Backend, Admin and Store D1 by notification ID, and reconciles the visible read state across copies. Chat-message and group deletion now remove their notification copies from the other D1 mirrors as well.


## KURO SNS hybrid migration decision — 2026-11-29

The approved target for KURO SNS is a hybrid architecture: Cloudflare owns SNS application data and application APIs; Supabase Storage remains the only Supabase service intentionally retained for SNS image/file binaries.


### Data and service boundary

- Cloudflare Worker: SNS API routing, validation, access checks, and application logic.
- Cloudflare D1: authoritative SNS profiles, posts, likes, replies, follows, notifications, direct/group chat data, push-subscription records, and migrated activity data, as documented by the feature cutovers.
- Supabase Storage: image/file bytes only for existing SNS media buckets. Keep the existing public/private buckets, object paths, storage policies, and signed URL behavior. Do not migrate, rename, or delete existing objects as part of this cutover.
- Supabase Auth: remains the identity/session provider during this phase. Workers derive identity from a verified Auth token; D1 authorization is never based on browser-supplied user IDs.
- Supabase Realtime and Edge Functions: transitional dependencies only where still actively called. Each remaining dependency must be inventoried and migrated individually before removal; this decision does not authorize breaking or disabling them prematurely.

### Image handling rules

- Keep profile/avatar, post, DM, group chat, public chat, and other SNS image uploads on Supabase Storage.
- Continue using the storage-only Worker relay for Storage API requests and media reads. Do not route Storage paths through the general Supabase data relay.
- Retain existing compression, size/type checks, public/private bucket selection, and signed private-media URL behavior.
- Store image references (bucket/path and related metadata) in SNS D1 records as needed; image binary data must not be stored in D1.
- No R2 bucket is required for this decision. Do not enable R2 or incur a paid plan solely to move SNS images.

### SNS migration status at this decision

- SNS core data operations (posts, likes, replies, follows, profiles, notification read/delete, direct/group chat) have D1-side authoritative handlers/cutovers already documented. Avoid re-migrating these or introducing dual writers.
- Push subscription records and push delivery are handled by Cloudflare D1 and the authenticated Worker route `POST /api/kuro-d1/push`; the old Supabase Edge Function is retained only as a rollback path until production device delivery is verified.
- Auth is not replaced in this phase.
- Realtime is not replaced in this phase; clients and relay paths must be audited before changing transport.
- Supabase Storage is intentionally retained, not an unfinished image migration.

### Rollback and guardrails

- Keep object keys and media URLs compatible. No mass URL rewriting, object movement, bucket deletion, or permission changes.
- Make future Supabase-to-Worker changes per endpoint, with functional, authorization, privacy, and rollback tests.
- If a new SNS feature needs images, use the existing Storage integration and attach the reference to its D1 record; do not create a new image database or storage system.


## Push delivery migration — 2026-11-29

Current implementation:
- Cloudflare Worker `POST /api/kuro-d1/push` manages D1 subscriptions (`upsert` / `delete`) and now sends notifications directly (`send`).
- Worker delivery uses the Cloudflare `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` bindings. It creates ES256 VAPID JWTs, encrypts Web Push payloads with the `aes128gcm` content encoding, and sends to the browser push service.
- The Worker resolves the sender and recipient from Supabase Auth plus SNS D1 rows; the client cannot choose arbitrary recipients for message, group, follow, or like notifications.
- HTTP 404/410 subscription endpoints are pruned from Backend D1 after delivery attempts. Delivery work is concurrency-limited to avoid opening hundreds of provider requests at once.
- KURO SNS PC and mobile pages and the shared profile chat now call the Cloudflare Worker directly. The old Supabase Edge Function caller path is no longer used by these clients.
- The Supabase `send-chat-push` Edge Function is intentionally retained as an inactive rollback path until production push delivery has been verified.

Cutover checks:
1. Confirm the Cloudflare private VAPID secret matches the configured public VAPID variable by enabling notifications on a test device and receiving its test push.
2. Existing subscriptions created with the old public key are automatically rotated when the user next enables notifications.
3. After a successful device test, the old Edge Function and its relay allowlist entry can be retired separately.

## KURO SNS per-device notification settings — 2026-11-30

- The PC and mobile SNS notification panel now exposes the same per-device controls: enable, status, test, and disable.
- A bell shortcut is also available from the user's own profile screen.
- The status display checks browser notification permission and the current origin's Service Worker Push Subscription. A granted browser permission alone is not reported as fully enabled unless a subscription exists.
- Enable registers or rotates the current device's VAPID subscription and saves it through the authenticated Cloudflare Worker endpoint.
- Disable removes the current device's endpoint from Backend D1 and unsubscribes the browser subscription. It does not disable other devices on the same account.
- The test action sends the authenticated test event to all currently registered devices for that account; it does not prove OS-level display until the user confirms receipt on the device.
- iOS web push still requires an installed Home Screen web app. PC and mobile browsers must each be enabled separately.
