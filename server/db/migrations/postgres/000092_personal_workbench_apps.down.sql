DO $$
BEGIN
    IF to_regclass('personal_workbench_apps') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM personal_workbench_apps) THEN
            RAISE EXCEPTION 'personal_workbench_apps contains user applications; retain the table when rolling back';
        END IF;
        DROP TABLE personal_workbench_apps;
    END IF;
END $$;
