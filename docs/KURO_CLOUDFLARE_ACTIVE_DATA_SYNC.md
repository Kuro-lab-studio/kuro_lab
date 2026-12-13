# KURO Supabase → Cloudflare D1 automatic mirror sync

## Latest schema cleanup checkpoint — 2026-12-03

This section supersedes older table counts and migration-stage descriptions below where they conflict with the current production state.

- Supabase `public` now retains 36 tables: 34 retained account/SNS/admin/support tables plus the private sync configuration and outbox tables. Supabase Auth remains the canonical identity and session provider.
- The 54 game, economy, Store, portal, public-lobby-chat, and usage-event tables removed from `public` were copied into `cleanup_backup_20261203` before removal. This is a data-only rescue copy: it does not preserve the original indexes, constraints, triggers, grants, or RLS policies.
- Same-named live game, economy, Store, and portal tables may still exist in Cloudflare D1. The cleanup removed their Supabase `public` copies only; it did not delete the D1 data or D1 handlers.
- `kuro-data-sync` must route only the retained Supabase tables listed in `SYNC_TARGETS`. Delayed outbox events from removed tables are listed in `RETIRED_SYNC_TABLES` and acknowledged without replaying them into D1.
- The Worker allowlist is derived from `Object.keys(SYNC_TARGETS)`; it must not contain empty array slots or D1-internal bookkeeping tables as Supabase sources.
- KURO Admin's overview already obtains DM and group-chat daily counts from Cloudflare D1. It must not query the removed `public_chat_messages` or `public_chat_daily_stats` tables.

The dated sections below are historical migration checkpoints. Their table counts and older authority descriptions should not be read as the current live schema.


## Architecture

- Supabase remains the authoritative source of truth.
- Row-level Postgres triggers write changes from the retained Supabase account/SNS mirror tables into a private outbox.
- The dedicated Cloudflare Worker `kuro-data-sync` runs every minute through a Cron Trigger.
- Each run requests up to 1000 oldest outbox events, applies them to the APAC D1 database `kuro-app-data-mirror`, then acknowledges those exact event IDs.
- If a D1 batch fails, the events are not acknowledged and will be retried. If the acknowledgement RPC fails after the D1 commit, replay is idempotent because D1 uses primary-key upserts/deletes.
- The queue is acknowledged by event IDs rather than a maximum-ID cursor, avoiding skipped events when concurrent Postgres transactions commit out of sequence.
- The KuroGames homepage ticker reads only the public active-banner projection from D1 through `/api/kuro-d1/home-banners`.
- Authenticated portal history reads use `/api/kuro-d1/portal-history`; the Worker validates the Supabase access token and derives the user ID from Auth before querying D1.
- Public game/profile read projections use `/api/kuro-d1/public-player-summary` for the existing public KC balance, XP/level state, and thresholds, and `/api/kuro-d1/level-leaderboard` for the top 50 level entries with public profile display fields.
- Public game rankings use `/api/kuro-d1/leaderboard` from the main ranking page and homepage showcase. The endpoint validates that the game is published and ranking is enabled, then applies the same canonical metric and verified-source conditions as the existing leaderboard handler. Signed-in clients send their session marker; modes requiring pending verified-session reconciliation are deliberately sent back to the existing Supabase action.
- The economy backfill includes a final private `__kuro_economy_mirror_control` marker. The D1 coin-summary endpoint returns an initializing response until that marker arrives, ensuring the initial ledgers are not shown half-synchronized.\n- `GET /api/kuro-d1/coin-summary` validates the Supabase access token, derives the user ID from Auth, checks the canonical `public.account_suspensions` row through the caller's RLS-scoped access token, and returns only that user's KC balance plus the latest 20 transactions. The points page and KuroGames mypage use this endpoint first and retain the existing Edge Function as fallback.\n- The active allowlist now mirrors `kuro_coin_ledger`, `kuro_level_ledger`, `kuro_level_coin_reward_claims`, and `kuro_coin_verified_game_events`, plus private `account_suspensions` for account-state checks. These rows are mirrored for read parity only; all economy writes remain Supabase-authoritative in this stage.

## Security

- No Supabase service-role key is used in the Worker.
- The Worker uses the project's publishable API key plus a separate random sync secret stored as a Cloudflare Worker Secret.
- Supabase stores only the SHA-256 hash of that secret in a table with RLS enabled and no client grants.
- Pull/ack RPCs are SECURITY DEFINER with an empty search path and require the shared secret.
- The outbox table has RLS enabled and no direct client grants.
- The Worker has an explicit retained-table route map and a separate retired-table acknowledgement set; it validates SQL identifiers before generating prepared D1 statements.
- Auth identities/passwords/sessions, Storage binaries, audit/security/transaction ledgers, analytics history and archives are not part of the sync allowlist.

## Operational behavior

- Cron cadence: once per minute (UTC).
- Max events per run: 100.
- Updates are applied as delete-old-primary-key then insert-or-replace-new-row, covering primary-key changes as well as ordinary updates.
- Deletes remove the row by its old primary key.
- Worker state is recorded in D1 table `__kuro_cloudflare_sync_state`.
- Public `/health` exposes only worker health and non-row-level sync status, not user content or secrets.

## Scope and limitations

- This is one-way Supabase → Cloudflare synchronization. Cloudflare D1 is not yet the write authority; economy ledgers are included as synchronized read projections only.
- Supabase remains the authoritative write source. Only the explicit read-only endpoints listed above use D1; all other app reads and all writes continue to use Supabase until per-feature authorization, triggers, RPCs and integrity rules have been ported and tested.
- Client reads automatically fall back to the existing Supabase query/function path if an individual D1 read projection fails. The authenticated KuroGames SDK's ranking calls and all ranking submissions remain on the existing Edge Function path; only the public web ranking surfaces are D1-first.
- If the source schema changes, apply the corresponding D1 schema migration before allowing the Worker to sync those new columns. Schema mismatches deliberately stop and retain the event for retry.
- A backlog larger than 100 events is processed over multiple Cron runs.
## Economy and Store write-authority cutover

- The initial snapshot remains a one-way mirror until the explicit D1 authority flag is enabled.
- `kuro-data-sync` keeps mirroring KC/XP balances, ledgers, reward settings, claims, Store inventory, equipment and transactions while `__kuro_economy_mirror_control.d1_write_authority` is `0`.
- The D1 economy API rejects all economy and Store mutations with HTTP 503 while the flag is `0`; read endpoints remain available. This is an intentional fail-closed gate during deployment.
- Only after the new `kuro-lab` Worker and updated Supabase Edge Functions are deployed, the initial cutover migration is applied, D1 schema version 5 is present, parity and duplicate checks pass, and the Supabase outbox is empty may the final mirror-detachment migration be applied.
- Before enabling D1 writes, verify the mirror outbox is still empty and the D1 sync worker has no error. Then set `d1_write_authority=1` on the production D1 control row. From that point, the sync worker acknowledges but does not apply old Supabase mutations for the D1-owned economy tables.
- Do not set the D1 authority flag before every updated client/Edge Function path is ready. Do not re-enable legacy Supabase economy triggers after D1 has accepted live writes; rollback must preserve a single writer.
- Supabase Auth remains the identity provider. Supabase also retains historical rows as rollback evidence; the live KC/XP/Store write authority moves to Cloudflare D1.
## Production cutover completed — 2026-11-28

- Production D1 database `kuro-app-data-mirror` is the live write authority for KC balances/ledger/rewards, XP levels/ledger/rewards and Store inventory/equipment/transactions.
- `__kuro_economy_mirror_control.d1_write_authority` is `1`; do not reset it to `0` as a casual rollback.
- Supabase migrations `cloudflare_economy_write_cutover` and `cloudflare_d1_economy_write_authority` have been applied. The old Supabase reward writers and the 13 economy-table mirror triggers have been removed. Supabase Auth remains active.
- Updated Edge Functions are active: `admin-console` v69, `kurogames-store` v17, `kuro-public-coin-balance` v2 and `kurogames-online` v136. Their existing JWT verification settings are preserved.
- The D1 schema is v5. The data-sync Worker continues mirroring non-economy data and the append-only `kuro_economy_pending_events` queue. Pending economy events use `INSERT OR IGNORE`; never convert them to `INSERT OR REPLACE` or delete-and-reinsert during retry.
- D1-authoritative economy tables are skipped by the mirror when the authority flag is `1`. Do not restore their old Supabase mirror triggers or write to their Supabase snapshots after cutover.
- Final pre-cutover table counts matched across Supabase and D1: KC balances 5, KC ledger 39, level users 7, XP ledger 246, reward claims 1, Store inventory 3, equipped items 2 and Store transactions 7. Other settings/reward tables also matched by row count.
- The one-time duplicate replay validation passed: XP award and level milestone were applied once; replaying the same event or a second event with the same submission ID did not add XP again; KC game reward was also applied once. Synthetic test rows were removed afterward.
- Post-cutover outbox entries for unrelated chat/notification tables remain eligible for normal mirroring. They are not evidence that D1-owned economy tables are being written back to Supabase.
- Rollback must preserve one writer. Do not re-enable legacy Supabase economy triggers or switch the D1 flag off after live D1 writes have occurred without a separately validated reverse migration.


## D1-authoritative chat replay protection — 2026-11-29

The nine direct/group chat tables are now listed in `D1_ALWAYS_AUTHORITATIVE_TABLES` in `kuro-data-sync.js`. Their live writes are handled through the authenticated `/api/kuro-d1/chat` Worker endpoint and `KURO_SNS_DB`; Supabase remains the identity provider, not the live chat-data writer.

When legacy Postgres outbox events arrive for these tables, the sync Worker validates the event operation and acknowledges the event IDs after processing the batch, but deliberately does not apply the INSERT/UPDATE/DELETE to any D1 database. This is important because the live D1 chat data can be newer than the retained Supabase rows. The direct/group chat rows are not to be re-synchronized from Postgres.

This protection is separate from the economy authority flag: chat-table exclusion is unconditional, while economy and Store table exclusion continues to depend on the verified `d1_write_authority=1` setting.


## Game activity presence authority — 2026-11-29

`game_activity_presence` is now in `D1_ALWAYS_AUTHORITATIVE_TABLES`. The KURO game launcher writes its heartbeat directly to `/api/kuro-d1/game-activity`, and the public play-status page reads the D1 aggregate from the same endpoint. Legacy Postgres outbox events for this table are acknowledged without being applied to D1.

The Worker checks the Supabase Auth token when a registered account is present, checks temporary account suspension from the ADMIN D1 mirror, and verifies that the game is published in GAME DATA D1 before accepting a heartbeat. Guest sessions remain browser-local UUIDs. The 75-second TTL is enforced by cleanup in GAME ONLINE D1.

Do not add this table back to ordinary mirror writes. The account-wide `user_last_activity` table remains a shared activity projection and is still updated through the authenticated `track-last-activity` Edge Function action until its other portal/usage-event sources are migrated.


## Admin and security D1 integration — 2026-11-29

- The production kuro-lab Worker now exposes authenticated /api/kuro-d1/admin-check, /api/kuro-d1/security-gate, and /api/kuro-d1/admin-activity routes backed by kuro-admin-data.
- The shared browser Security Gate and the KURO Admin / Admin Center role checks call the Cloudflare Worker directly. The Security Monitor reads its event list directly from D1; Turnstile human verification continues through the Worker Siteverify endpoint.
- The admin-console Edge Function now calls the Cloudflare Security Gate for its server-side check as well. It still performs the current Supabase admin_users check as a second, freshness-protecting check until admin-role provisioning and synchronization are formally cut over. Supabase Auth remains the identity provider.
- Admin user lists and individual user error logs read user_last_activity and usage_events from ADMIN D1 first. They retain a logged compatibility fallback to Supabase while the D1 mirror and remaining activity sources are being moved.
- The current usage_events and user_last_activity rows in ADMIN D1 are still synchronized projections, not yet the sole write authority. Portal/SNS usage-event ingestion and its last-activity trigger must be migrated together before removing the fallback or changing the write authority.
- The new D1 admin-activity API validates the caller's bearer token, checks admin_users in D1, limits activity lookups to 500 UUIDs, and exposes only the requested activity fields or an individual user's bounded error log. It does not expose emails, IP addresses, session IDs, or full event payloads.
- A focused Node test suite covers the D1 admin check, Security Gate, activity reads, invalid IDs, and non-admin denial. The production deploy workflow runs it before deploying kuro-lab.

### Remaining admin-backend cutover

The broader admin-console action set still contains account administration, Store/moderation/settings mutations and legacy Auth Admin API calls that are not all ported to Cloudflare. Do not disable the Supabase Edge Function or remove its service-role secret yet. Port those action families individually, verify their D1 write-authority and audit behavior, then retire the compatibility layer only after parity tests.


## Admin telemetry, audit and feature-flag D1 authority — 2026-11-29

- Browser telemetry now POSTs event batches directly to the authenticated-by-session Cloudflare Worker route `/api/kuro-d1/usage-events`; the Worker verifies any supplied Supabase Auth token before associating a user ID. Guest and anonymous events remain anonymous and client-supplied user IDs are ignored.
- The Worker writes `usage_events` and the shared account activity projection `user_last_activity` to ADMIN D1 in a single D1 batch. Game heartbeat activity also writes `user_last_activity` directly to ADMIN D1 after token verification and the existing temporary-suspension check.
- ADMIN D1 is now the live write authority for `usage_events`, `user_last_activity`, and `feature_flags`. Legacy PostgreSQL outbox rows for those tables are acknowledged without replaying them over D1. Supabase snapshots remain for compatibility/history but are no longer live write sources for these tables.
- Admin realtime monitoring, overview analytics, usage analytics, user activity, and individual error-log reads now query D1. The admin-console code contains no direct PostgREST reads/writes for `usage_events`, `user_last_activity`, or `feature_flags`.
- The admin-console Edge Function sends its 37 admin-audit insert sites to the authenticated D1 audit endpoint; `list_audit` reads D1. Existing database-side RPC audit writes that still originate in Postgres remain synchronized through the legacy outbox until those RPC writers are individually moved.
- Added D1 indexes for `usage_events(created_at DESC)`, `usage_events(user_id, created_at DESC)`, `user_last_activity(last_activity_at DESC)`, and `admin_audit_logs(created_at DESC)`.
- The `kuro-lab` Worker scheduled cleanup now retains `usage_events` for 90 days and `admin_audit_logs` for 365 days, matching the documented retention periods. The existing production Cron Trigger runs every 15 minutes; the separate `kuro-data-sync` mirror runs every minute.
- Automated tests cover the verified-user/guest telemetry distinction, event allowlist and batch limits, D1 activity upserts, D1 audit writes/reads, feature-flag validation, and protection against old outbox replay.
- Supabase Auth remains the identity provider. Operations that require Auth Admin (account deletion, email changes, password-reset delivery, and account-wide ban/session control) remain on the existing authenticated admin-console path for a later dedicated migration. Do not remove the Auth service or Edge Function secrets as part of this checkpoint.

### D1 telemetry retention and indexes

| Table | Retention | Supporting index |
|---|---:|---|
| `usage_events` | 90 days | `created_at DESC`, `user_id, created_at DESC` |
| `user_last_activity` | current row per account | `last_activity_at DESC` |
| `admin_audit_logs` | 365 days | `created_at DESC` |

This checkpoint moves activity collection and selected administrative data paths to D1; it does not claim that every admin mutation or Supabase Auth operation has been replaced.


## Additional KURO Admin D1 read paths — 2026-11-29

- The Admin console now reads user reports, admin broadcast messages/read counts, suspension appeals and their message histories, and the per-user temporary-suspension projection from ADMIN D1.
- The D1 read endpoints re-check the caller's Supabase Auth token and `admin_users` membership; user ID lists are limited to 500 UUIDs, report/message responses are bounded, and query values remain parameterized.
- The existing Supabase-backed report/appeal/message writers are deliberately retained while user-facing SNS, portal notification, and suspension-support screens still consume those tables directly. Their PostgreSQL outbox updates continue to synchronize into D1 once per minute. The D1 admin views therefore have the mirror's normal synchronization delay for those specific write paths.
- Read-only pre-cutover validation confirmed matching row counts between Supabase and ADMIN D1 for `sns_user_reports` (0), `account_suspensions` (11), `account_suspension_appeals` (2), `account_suspension_appeal_messages` (9), `admin_messages` (29), `admin_message_reads` (45), `kuro_ip_bans` (0), `kuro_ip_ban_logs` (0), `pro_applications` (0), `pro_invitations` (0), `pro_user_controls` (0), and `admin_users` (1).
- These are D1-first Admin reads, not a full writer cutover for those tables. Do not add them to the unconditional D1-authoritative replay exclusion until every portal/SNS/support writer and reader has been migrated or intentionally bridged.


## IP BAN Cloudflare D1 authority — 2026-11-29

- The Worker edge access check now reads the active IPv4/IPv6 CIDR rules from ADMIN D1 instead of calling the Supabase `kuro_ip_ban_check` RPC. Rules are cached briefly at the edge (3 seconds); the evaluation respects active start/expiry dates, ignores revoked rows, gives the `all` scope precedence, then selects the most-specific CIDR.
- KURO Admin reads IP BAN entries and logs through the authenticated `admin-console` Edge Function, which forwards to the Worker D1 admin API. Create/revoke operations are validated and written to `kuro_ip_bans`, `kuro_ip_ban_logs`, and `admin_audit_logs` in a single D1 batch. The actor ID is derived from the verified Supabase Auth identity and the D1 `admin_users` permission check; it is never accepted from the browser payload.
- The existing Security Gate and server-side admin authorization remain in front of these actions. For an IP with an active full-access restriction, only the dedicated IP BAN list/create/revoke actions are allowed through the management recovery path, so an authorized administrator can remove a mistaken restriction without opening general access.
- `kuro_ip_bans` and `kuro_ip_ban_logs` are now in `D1_ALWAYS_AUTHORITATIVE_TABLES`; legacy Postgres outbox entries are acknowledged rather than replayed over the D1 records. The pre-cutover count was 0 rows in both Supabase and D1, so there were no BAN rows to backfill. New entries are created directly in D1.
- Added the ADMIN D1 indexes `idx_kuro_ip_bans_active_period` and `idx_kuro_ip_ban_logs_created_at`. The Admin UI no longer calls the legacy Supabase IP BAN list/log/create/revoke RPCs.
- Supabase Auth remains the identity provider and admin-role mirror source. The legacy Supabase IP BAN RPCs are being retired separately after the Worker and Edge Function deployment is verified; do not use those RPCs as a write path.


### Game Studio role-check consolidation — 2026-11-29

- Game Studio publish and update flows now rely on the server-side Cloudflare D1 Security Gate for the admin permission decision. The redundant browser-side Postgres `admin_users` lookup was removed; publishing and updating still use the authenticated Supabase data client for game-row persistence.
- The D1 Security Gate checks the mirrored `admin_users` row and records its risk decision in `kuro_security_events`. The primary admin-role provisioning source remains the existing Supabase `admin_users` table because no in-app administrator provisioning/change workflow exists and other protected services still depend on the Postgres role source. Keep the synchronized D1 mirror and the independent admin-console role check until those dependencies are migrated together.


## Admin moderation and support D1 write authority — 2026-11-29

- Temporary account-suspension checks now read active rows from ADMIN D1. The Worker verifies the bearer token with Supabase Auth before taking the authenticated account ID, then enforces the D1 suspension result on protected PostgREST, Storage and Edge Function traffic. D1 lookup failures fail closed.
- KURO Admin creates and revokes temporary suspensions in D1 with a corresponding D1 audit entry and notification in the same batch. PostgreSQL receives a compatibility shadow row for the existing storage RLS policies and older services. PostgreSQL outbox events continue to update the other routed D1 projections, but the ADMIN D1 copy is protected from replay.
- The global suspension guard, Games hub check, and suspension-support page now use the authenticated D1 endpoint. Appeal creation, user replies, admin replies, appeal status changes and their histories are stored in ADMIN D1.
- SNS report submissions and report review updates now write directly to ADMIN D1. The Worker derives the reporter and reviewer identities from the verified token, checks that the reporter is not currently suspended, validates report categories and length, and prevents duplicate unresolved reports for the same reporter/target pair.
- Admin broadcast-message create/unpublish actions write to D1 with audit records. A compatibility projection is kept in PostgreSQL for existing notification readers during the remaining UI read-path transition.
- Admin-role assignments are listed and changed through D1. Only the D1 owner can grant or revoke the admin role; the owner role cannot be changed by this workflow. The Admin Console maintains the PostgreSQL role projection for older protected services while D1 remains the server-side authorization gate.
- kuro-data-sync now skips the ADMIN target for these D1-authoritative tables while continuing to refresh other configured D1 destinations from the PostgreSQL compatibility projection where those destinations still need it. This prevents a delayed outbox event from overwriting the authoritative moderation record.
- Added indexes for active suspension lookups, report status and duplicate checks, published notifications, appeal history, and admin roles. Automated tests cover authenticated report attribution, user-owned appeal creation, and owner-only role grants.
- Supabase Auth remains the login, password, session, email-change, password-reset and Auth-ban provider. These identity credentials and Auth Admin operations are not copied into D1. A separate identity-provider migration would be required to replace Supabase Auth safely; keep the Auth integration and service-role key until that project is explicitly implemented.

## Shop Studio and Admin Store metadata D1 authority — 2026-11-30

- Store D1 is now the write authority for Shop Studio item metadata, design drafts, and Studio membership. The Worker endpoint `/api/kuro-economy/store` performs the D1 reads/writes after Supabase Auth token verification, the D1 Security Gate, membership validation, and temporary-suspension checks.
- The D1 handler preserves the Studio rules: draft ownership is restricted to `created_by`, payload size is limited, product fields are validated, membership changes require an active owner, suspended users cannot be granted access, and the final active owner cannot be demoted or disabled.
- `kuro_store_items`, `kuro_store_design_drafts`, and `kuro_store_studio_members` are included in `D1_AUTHORITATIVE_TABLES`. The data-sync Worker acknowledges their old Postgres outbox events instead of replaying them over Store D1 when the Store `d1_write_authority` flag is enabled.
- The migration adds a unique `item_key` index and supporting draft/member indexes to Store D1. Before the cutover, the live Store D1 catalogue was checked for duplicate or blank item keys; none were found.
- Supabase Auth remains the identity provider. The legacy `kurogames-store` Edge Function forwards older Shop Studio and catalogue callers to D1. After a D1 membership update it mirrors the member row to Postgres only for the existing Supabase Storage RLS policy; the permission decision is made from Store D1.
- Shop Studio browser calls use the same-origin Worker directly for dashboard, drafts, and item actions. Image uploads and file bytes remain on Supabase Storage; no image binary is moved into D1.
- KURO Admin item list/save/deactivate actions use the D1 economy handler. Home banner list/save/delete uses `/api/kuro-d1/admin-content`, writes Backend D1, checks the D1 Security Gate and records an Admin D1 audit row.
- `kurogames_home_banners` uses a Backend-only authoritative sync target so older Postgres outbox events cannot overwrite D1 banner edits. The public homepage ticker already reads from Backend D1.
- Portal announcements remain on Supabase because existing notification surfaces still read them directly. Do not move only their writers until all readers and their compatibility projections are migrated together.


## Canonical account source (December 2026)

- Supabase Auth remains the only authentication authority. Workers verify bearer sessions with Supabase Auth and never accept a client-supplied user ID as the authenticated identity.
- `public.profiles` is the canonical store for account profile fields (`username`, `display_name`, `kuro_id`, `bio`, `avatar_url`, and `social_links`). Profile edits go directly to Supabase with the user's access token and RLS; D1 profile rows are asynchronous projections for application joins and ranking displays.
- `public.account_suspensions` is the canonical source for a user's own active suspension state. Worker-side gates query it using the user's access token and fail closed on Supabase errors. D1 suspension rows remain mirrored for migration compatibility and admin-only reporting views; they are not consulted by the migrated user access gates.
- Game activity, scores, save data, rooms, balances, social graph, posts, and other service-domain state remain in their respective Cloudflare D1 databases. Moving account authority does not move or rewrite those datasets.
