ALTER TYPE "billing_provider" ADD VALUE IF NOT EXISTS 'freemius';
--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD COLUMN "license_id" text;
--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "license_id" text;
--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "license_deleted" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "billing_orders" ADD COLUMN "dispute_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "occurred_at" timestamp with time zone;
--> statement-breakpoint
CREATE INDEX "billing_subscriptions_license_idx" ON "billing_subscriptions" ("provider", "license_id");
