ALTER TABLE "packages" ADD COLUMN IF NOT EXISTS "is_permanent" integer DEFAULT 0 NOT NULL;
