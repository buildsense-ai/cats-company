DO $$
BEGIN
    IF to_regclass('compute_transfer_hourly') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM compute_transfer_hourly) THEN
            RAISE EXCEPTION 'refusing to discard compute transfer history';
        END IF;
        DROP TABLE compute_transfer_hourly;
    END IF;
END $$;
