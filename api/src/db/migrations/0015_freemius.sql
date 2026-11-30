ALTER TYPE "billing_provider" ADD VALUE IF NOT EXISTS 'freemius';
--> statement-breakpoint
ALTER TABLE "billing_subscriptions" ADD COLUMN "license_id" text;
--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "license_id" text;
--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "license_deleted" integer DEFAULT 0 NOT NULL;
