ALTER TABLE "billing_orders" ADD COLUMN "dispute_payment_id" text;--> statement-breakpoint
ALTER TABLE "billing_webhook_inbox" ADD COLUMN "dispute_payment_id" text;