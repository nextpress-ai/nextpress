ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "slug" varchar;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "source" varchar DEFAULT 'builtin';
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "marketplace_slug" varchar;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "repo_url" text;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "commit_sha" varchar;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "content_hash" varchar;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "manifest" jsonb DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "scan_report" jsonb DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "security_score" integer DEFAULT 1;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "runtime_tier" varchar DEFAULT 'wasm';
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "granted_capabilities" jsonb DEFAULT '{}'::jsonb;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "install_path" text;
--> statement-breakpoint
ALTER TABLE "plugins" ADD COLUMN IF NOT EXISTS "last_error" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plugins_slug_unique" ON "plugins" USING btree ("slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "site_plugins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"site_id" uuid NOT NULL,
	"plugin_id" uuid NOT NULL,
	"status" varchar DEFAULT 'inactive' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"activated_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "site_plugins_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "site_plugins_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "site_plugins_site_plugin_unique" ON "site_plugins" USING btree ("site_id","plugin_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "plugin_storage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plugin_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"key" varchar(128) NOT NULL,
	"value" jsonb NOT NULL,
	"byte_size" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_storage_plugin_id_plugins_id_fk" FOREIGN KEY ("plugin_id") REFERENCES "public"."plugins"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "plugin_storage_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "plugin_storage_plugin_site_key_unique" ON "plugin_storage" USING btree ("plugin_id","site_id","key");
