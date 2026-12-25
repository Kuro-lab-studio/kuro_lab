# Supabase SECURITY DEFINER and Auth security audit

Audit target: shared Supabase project `kuro-tokyo` (`cprvpphlfpmiegjiutjn`).
Audit date: 2026-12-25.

This project is shared by KURO services. The entries below are intentional application contracts, not KUROSNS-only objects.

## Function access review

| Function | Runtime caller | Decision |
|---|---|---|
| `kuro_cloudflare_sync_pull(text, integer)` | Cloudflare data-sync Worker using the Supabase publishable key and `KURO_SYNC_SECRET` | Keep `anon EXECUTE`. The function validates the supplied secret (minimum 40 characters) against a SHA-256 hash held in the private sync configuration before reading the outbox. |
| `kuro_cloudflare_sync_ack(text, text[])` | Same Cloudflare Worker | Keep `anon EXECUTE`. The same private-secret check runs before acknowledging event IDs. |
| `kuro_get_public_profile_game_stats(uuid)` | Public profile pages | Keep `anon` and `authenticated EXECUTE`. It returns published-game aggregate stats for the requested profile and excludes internal ranking rows. |
| `kuro_get_public_profile_game_stats_precise(uuid)` | Public profile pages that display precise best times | Keep `anon` and `authenticated EXECUTE`. The output is limited to the same public aggregate data, with precise time metadata. |
| `kuro_get_public_store_cosmetics(uuid)` | Public profile pages | Keep `anon` and `authenticated EXECUTE`. It projects only equipped public cosmetic metadata for an existing profile. |

The two sync functions are called with the public/publishable key because that key is not a privileged database credential. The Cloudflare Worker separately supplies `KURO_SYNC_SECRET`; the database stores only its SHA-256 digest. Do not remove the `anon` grant from those two RPCs without first migrating the Worker to an alternate authenticated call path.

The public profile RPCs are deliberately public-facing. Their SQL restricts results to an existing profile and published game rows. The precise stats function had one additional implicit `PUBLIC EXECUTE` ACL entry. Migration `20261225102602` removes that broad entry and re-grants only the explicit intended roles: `anon`, `authenticated`, and `service_role`.

All five functions were checked for `SECURITY DEFINER` and `search_path`. The sync functions use an empty search path and schema-qualified references. The public stats and cosmetics functions use a fixed search path and schema-qualified references.

## Auth password protection

As of this audit, Supabase Auth's leaked-password protection is disabled. The connected Supabase management tools do not expose an Auth password-security settings update operation, so this setting was **not** changed from this session. It must be enabled in the Supabase Dashboard under **Authentication → Settings → Password Security → Leaked Password Protection**, then verified there. Existing users should not be forced to reset passwords as part of this setting-only change; test new and changed passwords after enablement.

## Verification

- The migration history contains `20261225102602_revoke_public_execute_precise_profile_stats_rpc`.
- Post-migration ACL for `kuro_get_public_profile_game_stats_precise(uuid)` is `postgres`, `anon`, `authenticated`, and `service_role`; `PUBLIC` is no longer present.
- Existing intended anonymous RPC grants remain on the other public-facing functions and the two secret-checked sync RPCs.
- The Supabase Advisor warning count for SECURITY DEFINER functions can still include the intentional public RPCs. Such warnings must be assessed against their runtime contracts, not blindly removed.
