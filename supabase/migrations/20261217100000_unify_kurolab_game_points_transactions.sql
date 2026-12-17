-- Unify KURO GAMES KC and KURO MARKET points on the Supabase ledger.
-- The one-time balance import is recorded separately in kurolab_point_ledger
-- with transaction_type='legacy_migration' and deterministic transaction IDs.

ALTER TABLE public.kurolab_point_ledger
  DROP CONSTRAINT IF EXISTS kurolab_point_ledger_transaction_type_check;

ALTER TABLE public.kurolab_point_ledger
  ADD CONSTRAINT kurolab_point_ledger_transaction_type_check
  CHECK (transaction_type IN (
    'market_exchange',
    'legacy_migration',
    'game_reward',
    'level_reward',
    'game_spend',
    'store_purchase',
    'admin_adjustment',
    'game_reward_reversal'
  ));

CREATE OR REPLACE FUNCTION public.kuro_apply_point_transaction(
  p_user_id uuid,
  p_transaction_id uuid,
  p_delta bigint,
  p_transaction_type text,
  p_description text,
  p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS TABLE(balance bigint, applied boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_balance bigint;
  v_new_balance bigint;
  v_existing public.kurolab_point_ledger%rowtype;
BEGIN
  IF p_user_id IS NULL
     OR p_transaction_id IS NULL
     OR p_delta IS NULL
     OR p_delta = 0
     OR p_delta < -1000000
     OR p_delta > 1000000
     OR p_transaction_type NOT IN (
       'legacy_migration','game_reward','level_reward','game_spend',
       'store_purchase','admin_adjustment','game_reward_reversal'
     )
     OR p_description IS NULL
     OR length(p_description) < 1
     OR length(p_description) > 240
     OR p_metadata IS NULL
     OR pg_catalog.jsonb_typeof(p_metadata) <> 'object'
  THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_point_transaction';
  END IF;

  INSERT INTO public.kurolab_point_balances(user_id, balance)
  VALUES (p_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT b.balance
    INTO v_balance
    FROM public.kurolab_point_balances AS b
   WHERE b.user_id = p_user_id
   FOR UPDATE;

  SELECT l.*
    INTO v_existing
    FROM public.kurolab_point_ledger AS l
   WHERE l.exchange_id = p_transaction_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id <> p_user_id
       OR v_existing.amount <> p_delta
       OR v_existing.transaction_type <> p_transaction_type
    THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'point_transaction_conflict';
    END IF;
    RETURN QUERY SELECT v_existing.balance_after, false;
    RETURN;
  END IF;

  v_new_balance := v_balance + p_delta;
  IF v_new_balance < 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'insufficient_points';
  END IF;

  UPDATE public.kurolab_point_balances AS b
     SET balance = v_new_balance,
         updated_at = pg_catalog.now()
   WHERE b.user_id = p_user_id;

  INSERT INTO public.kurolab_point_ledger (
    exchange_id, user_id, amount, balance_after, transaction_type,
    description, metadata
  ) VALUES (
    p_transaction_id,
    p_user_id,
    p_delta,
    v_new_balance,
    p_transaction_type,
    p_description,
    p_metadata
  );

  RETURN QUERY SELECT v_new_balance, true;
END;
$function$;

REVOKE ALL ON FUNCTION public.kuro_apply_point_transaction(uuid, uuid, bigint, text, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kuro_apply_point_transaction(uuid, uuid, bigint, text, text, jsonb)
  TO service_role;
