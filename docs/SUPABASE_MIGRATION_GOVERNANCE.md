# Shared Supabase migration governance

Audit date: 2026-12-25.
Canonical database: shared project `kuro-tokyo` (`cprvpphlfpmiegjiutjn`).

## Ownership

The canonical migration source is:

`Kuro-lab-studio/kuro_lab/supabase/migrations/`

The database is shared across KURO SNS, KURO Games, KURO Store/Market, account and admin services. Migrations therefore belong in the common KURO LAB repository, not in the KUROSNS repository. The single migration file under `Kuro-lab-studio/kurosns/supabase/migrations/` is not a complete migration history and must not be treated as the source of truth.

## Reconciliation snapshot

The production migration ledger and common repository were compared by the leading numeric version in each SQL filename.

| Measure | Count |
|---|---:|
| Production migration ledger rows | 251 |
| SQL migration files in the canonical repository | 155 |
| Exact version overlap | 86 |
| Production versions without a matching repository file | 165 |
| Repository files without a matching production version | 69 |

These counts are a reconciliation snapshot, not proof that every unmatched entry is missing work. The history includes changes that may have been retired, consolidated, or retained as production ledger records, while some repository files may be proposed or unapplied. Each unmatched version must be classified against SQL content and deployed schema before it is replayed, removed, or baselined.

The recent migration `20261225080351_consolidate_rls_policies_and_duplicate_index.sql` is present in the canonical repository and recorded in production. The follow-up `20261225102602_revoke_public_execute_precise_profile_stats_rpc.sql` is also recorded after application.

## Safe reproducibility plan

1. Keep the common repository as the only source for new shared Postgres migrations.
2. Preserve the current production database and data. Do not try to recreate it by applying unmatched historical files to production.
3. Export a schema-only snapshot from the current production schema, excluding Auth-managed and platform-managed schemas and excluding customer data and secrets.
4. Classify all 165 production-only versions and 69 repository-only files as: represented by another migration, retired historical record, unapplied proposal, or unresolved.
5. Create a reviewed baseline for a fresh validation project from the schema snapshot, then apply only forward migrations after the baseline.
6. Recreate the baseline in an empty disposable project and compare the resulting public/private application schemas, indexes, constraints, functions, triggers, grants and RLS policies with the production schema.
7. Add CI that rejects duplicate or malformed versions and verifies the repository migration set is ordered and parseable. Keep production ledger reconciliation as a separately reviewed check.

## Current completion status

- Canonical repository identified.
- Production history and repository filenames compared.
- Schema baseline and empty-project replay are **not yet complete**. This requires a schema-only production export and a disposable validation project. No production rows were deleted or reset during this audit.
