-- Remove the implicit PUBLIC execute grant while preserving the
-- explicit roles used by public profile pages and trusted services.
BEGIN;

REVOKE ALL ON FUNCTION public.kuro_get_public_profile_game_stats_precise(uuid) FROM PUBLIC;

GRANT EXECUTE
  ON FUNCTION public.kuro_get_public_profile_game_stats_precise(uuid)
  TO anon, authenticated, service_role;

COMMIT;
