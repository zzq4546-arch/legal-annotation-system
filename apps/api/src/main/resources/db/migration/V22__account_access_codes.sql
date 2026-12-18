-- 每个账号至多一个有效码。运行账号不能读取摘要，也不能直接修改 users。
CREATE TABLE account_codes (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    digest bytea UNIQUE NOT NULL CHECK (octet_length(digest)=32),
    expires_at timestamptz NOT NULL
);
CREATE TABLE account_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    operator_name text NOT NULL,
    action text NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

-- 与发码、停用保持相同锁顺序。并发兑换时后一个事务拿到锁后必须重新检查摘要。
CREATE FUNCTION redeem_account_code(target text, token_hash bytea, new_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE uid uuid;
BEGIN
    SELECT id INTO uid FROM public.users WHERE login=target AND enabled FOR UPDATE;
    IF uid IS NULL OR new_hash NOT LIKE '$argon2id$%' THEN RETURN false; END IF;
    DELETE FROM public.account_codes WHERE user_id=uid AND digest=token_hash AND expires_at>clock_timestamp();
    IF NOT FOUND THEN RETURN false; END IF;
    UPDATE public.users SET password_hash=new_hash WHERE id=uid;
    INSERT INTO public.account_events(user_id,operator_name,action) VALUES(uid,'self','password_set');
    RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION redeem_account_code(text,bytea,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION redeem_account_code(text,bytea,text) TO "${appRole}";
