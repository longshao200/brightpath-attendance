-- Apply this migration explicitly after checking staging migration state. Do not replay the historical chain.
ALTER TABLE "brightpath"."teachers" ADD COLUMN "last_login_at" timestamptz;
ALTER TABLE "brightpath"."teacher_calendar_connections" ADD COLUMN "calendar_sync_default_enabled" integer DEFAULT 1 NOT NULL;
ALTER TABLE "brightpath"."classes" ADD COLUMN "calendar_sync_enabled" integer DEFAULT 1 NOT NULL;
ALTER TABLE "brightpath"."classes" ADD COLUMN "platform_type" text;
ALTER TABLE "brightpath"."classes" ADD COLUMN "platform_other_name" text;
ALTER TABLE "brightpath"."lesson_instances" ADD COLUMN "calendar_sync_enabled" integer DEFAULT 1 NOT NULL;

-- Preserve established connected-Teacher behaviour: existing connections/classes/lessons stay opted in.
-- Normalize obvious legacy labels; retain every unknown legacy value verbatim as OTHER.
UPDATE "brightpath"."classes" SET
  "platform_type" = CASE
    WHEN lower(trim(COALESCE("location", ''))) = 'zoom' THEN 'ZOOM'
    WHEN lower(trim(COALESCE("location", ''))) IN ('google meet', 'meet') THEN 'GOOGLE_MEET'
    WHEN lower(trim(COALESCE("location", ''))) IN ('microsoft teams', 'teams', 'ms teams') THEN 'MICROSOFT_TEAMS'
    ELSE 'OTHER' END,
  "platform_other_name" = CASE
    WHEN lower(trim(COALESCE("location", ''))) IN ('zoom', 'google meet', 'meet', 'microsoft teams', 'teams', 'ms teams') THEN NULL
    ELSE NULLIF(trim("location"), '') END;
ALTER TABLE "brightpath"."classes" ALTER COLUMN "platform_type" SET DEFAULT 'OTHER';
ALTER TABLE "brightpath"."classes" ALTER COLUMN "platform_type" SET NOT NULL;
ALTER TABLE "brightpath"."classes" ADD CONSTRAINT "classes_platform_type_check"
  CHECK ("platform_type" IN ('ZOOM', 'GOOGLE_MEET', 'MICROSOFT_TEAMS', 'OTHER'));
