DO $$
BEGIN
    IF to_regclass('artifact_annotation_access') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM artifact_annotation_access) THEN
            RAISE EXCEPTION 'artifact_annotation_access contains application review permissions';
        END IF;
        DROP TABLE artifact_annotation_access;
    END IF;
END $$;
