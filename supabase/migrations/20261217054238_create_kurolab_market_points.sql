CREATE TABLE IF NOT EXISTS public.kurolab_point_balances (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.kurolab_point_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  exchange_id uuid NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount bigint NOT NULL CHECK (amount <> 0),
  balance_after bigint NOT NULL CHECK (balance_after >= 0),
  transaction_type text NOT NULL CHECK (transaction_type = 'market_exchange'),
  description text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS kurolab_point_ledger_user_created_idx
  ON public.kurolab_point_ledger (user_id, created_at DESC);

ALTER TABLE public.kurolab_point_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kurolab_point_ledger ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kurolab_point_balances FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.kurolab_point_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.kurolab_point_balances TO authenticated;
GRANT SELECT ON TABLE public.kurolab_point_ledger TO authenticated;
GRANT ALL ON TABLE public.kurolab_point_balances TO service_role;
GRANT ALL ON TABLE public.kurolab_point_ledger TO service_role;

DROP POLICY IF EXISTS kurolab_points_read_own_balance ON public.kurolab_point_balances;
CREATE POLICY kurolab_points_read_own_balance
  ON public.kurolab_point_balances
  FOR SELECT TO authenticated
  USING ((select auth.uid()) IS NOT NULL AND (select auth.uid()) = user_id);

DROP POLICY IF EXISTS kurolab_points_read_own_ledger ON public.kurolab_point_ledger;
CREATE POLICY kurolab_points_read_own_ledger
  ON public.kurolab_point_ledger
  FOR SELECT TO authenticated
  USING ((select auth.uid()) IS NOT NULL AND (select auth.uid()) = user_id);

CREATE OR REPLACE FUNCTION public.kuro_market_apply_point_exchange(
  p_user_id uuid,
  p_exchange_id uuid,
  p_delta bigint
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
  IF p_user_id IS NULL OR p_exchange_id IS NULL
     OR p_delta = 0 OR p_delta < -100000 OR p_delta > 100000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid_exchange';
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
   WHERE l.exchange_id = p_exchange_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id <> p_user_id OR v_existing.amount <> p_delta THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'exchange_conflict';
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
    p_exchange_id,
    p_user_id,
    p_delta,
    v_new_balance,
    'market_exchange',
    CASE WHEN p_delta < 0
      THEN 'KUROLABポイントからKURO MARKETコインへ交換'
      ELSE 'KURO MARKETコインからKUROLABポイントへ交換'
    END,
    pg_catalog.jsonb_build_object(
      'source', 'kuro_market',
      'exchangeId', p_exchange_id,
      'direction', CASE WHEN p_delta < 0 THEN 'points_to_kco' ELSE 'kco_to_points' END
    )
  );

  RETURN QUERY SELECT v_new_balance, true;
END;
$function$;

REVOKE ALL ON FUNCTION public.kuro_market_apply_point_exchange(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.kuro_market_apply_point_exchange(uuid, uuid, bigint)
  TO service_role;
