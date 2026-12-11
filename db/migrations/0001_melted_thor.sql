CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"routing_log_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"target_agent_id" uuid NOT NULL,
	"attempt_number" integer DEFAULT 1 NOT NULL,
	"target_url" text NOT NULL,
	"signature_header" text NOT NULL,
	"http_status" integer,
	"success" boolean DEFAULT false NOT NULL,
	"error_message" text,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"payload_json" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_routing_log_id_routing_logs_id_fk" FOREIGN KEY ("routing_log_id") REFERENCES "public"."routing_logs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_target_agent_id_agents_id_fk" FOREIGN KEY ("target_agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_webhook_deliveries_post" ON "webhook_deliveries" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_webhook_deliveries_routing_log" ON "webhook_deliveries" USING btree ("routing_log_id","attempt_number");