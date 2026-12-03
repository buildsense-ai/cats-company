DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM user_referral_codes) THEN
        RAISE EXCEPTION 'user referral history must be retained';
    END IF;
END $$;
DROP TABLE IF EXISTS user_referral_codes;
