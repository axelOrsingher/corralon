CREATE TYPE "public"."customer_doc_type" AS ENUM('cuit', 'dni');--> statement-breakpoint
CREATE TYPE "public"."document_letter" AS ENUM('A', 'B', 'X');--> statement-breakpoint
CREATE TYPE "public"."document_status" AS ENUM('draft', 'issued', 'pending_cae', 'authorized', 'voided');--> statement-breakpoint
CREATE TYPE "public"."document_type" AS ENUM('quote', 'order', 'delivery_note', 'invoice', 'credit_note', 'debit_note', 'receipt');--> statement-breakpoint
CREATE TYPE "public"."monotax_invoice_letter" AS ENUM('A', 'B');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('cash', 'transfer', 'check', 'card');--> statement-breakpoint
CREATE TYPE "public"."price_change_source" AS ENUM('manual', 'import', 'bulk');--> statement-breakpoint
CREATE TYPE "public"."price_list_type" AS ENUM('margin', 'fixed');--> statement-breakpoint
CREATE TYPE "public"."stock_movement_reason" AS ENUM('delivery_note', 'purchase', 'adjustment', 'return', 'opening');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'counter', 'warehouse');--> statement-breakpoint
CREATE TYPE "public"."vat_condition" AS ENUM('vat_registered', 'monotax', 'final_consumer', 'vat_exempt');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer,
	"entity" text NOT NULL,
	"entity_id" integer NOT NULL,
	"action" text NOT NULL,
	"data" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "articles" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "articles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"description" text NOT NULL,
	"category_id" integer,
	"unit_id" integer NOT NULL,
	"supplier_id" integer,
	"supplier_code" text,
	"vat_rate" numeric(6, 2) DEFAULT '21.00' NOT NULL,
	"cost" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "categories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"parent_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "categories_parent_not_self" CHECK ("categories"."parent_id" <> "categories"."id")
);
--> statement-breakpoint
CREATE TABLE "price_history" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "price_history_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"article_id" integer NOT NULL,
	"price_list_id" integer,
	"old_price" numeric(14, 2),
	"new_price" numeric(14, 2) NOT NULL,
	"user_id" integer NOT NULL,
	"source" "price_change_source" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_list_imports" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "price_list_imports_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"supplier_id" integer NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_lists" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "price_lists_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"type" "price_list_type" NOT NULL,
	"default_margin" numeric(6, 2),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prices" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "prices_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"article_id" integer NOT NULL,
	"price_list_id" integer NOT NULL,
	"price" numeric(14, 2) NOT NULL,
	"valid_from" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "suppliers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"legal_name" text NOT NULL,
	"tax_id" text,
	"phone" text,
	"email" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "units" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "units_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"code" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "company" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "company_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"legal_name" text NOT NULL,
	"tax_id" text NOT NULL,
	"vat_condition" "vat_condition" NOT NULL,
	"arca_point_of_sale" integer NOT NULL,
	"cert_ref" text,
	"monotax_invoice_letter" "monotax_invoice_letter" DEFAULT 'A' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"role" "user_role" NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "customers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"legal_name" text NOT NULL,
	"doc_type" "customer_doc_type",
	"doc_number" text,
	"vat_condition" "vat_condition" NOT NULL,
	"address" text,
	"phone" text,
	"email" text,
	"price_list_id" integer,
	"credit_limit" numeric(14, 2),
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_items" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"document_id" integer NOT NULL,
	"article_id" integer NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"unit_id" integer NOT NULL,
	"unit_price" numeric(14, 2) NOT NULL,
	"discount_pct" numeric(6, 2) DEFAULT '0.00' NOT NULL,
	"vat_rate" numeric(6, 2) NOT NULL,
	"subtotal" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_items_quantity_positive" CHECK ("document_items"."quantity" > 0),
	CONSTRAINT "document_items_unit_price_not_negative" CHECK ("document_items"."unit_price" >= 0),
	CONSTRAINT "document_items_discount_pct_range" CHECK ("document_items"."discount_pct" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"type" "document_type" NOT NULL,
	"letter" "document_letter" NOT NULL,
	"point_of_sale" integer NOT NULL,
	"last_number" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_sequences_type_letter_point_of_sale_pk" PRIMARY KEY("type","letter","point_of_sale"),
	CONSTRAINT "document_sequences_last_number_not_negative" CHECK ("document_sequences"."last_number" >= 0)
);
--> statement-breakpoint
CREATE TABLE "documents" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "documents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"type" "document_type" NOT NULL,
	"letter" "document_letter" NOT NULL,
	"point_of_sale" integer NOT NULL,
	"number" integer,
	"date" date NOT NULL,
	"customer_id" integer NOT NULL,
	"user_id" integer NOT NULL,
	"status" "document_status" DEFAULT 'draft' NOT NULL,
	"cae" text,
	"cae_due_date" date,
	"net_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"vat_amount" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"total" numeric(14, 2) DEFAULT '0.00' NOT NULL,
	"origin_id" integer,
	"is_stockpile" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "documents_authorized_has_cae" CHECK ("documents"."status" <> 'authorized' or ("documents"."cae" is not null and "documents"."number" is not null)),
	CONSTRAINT "documents_letter_matches_type" CHECK (("documents"."type" in ('invoice', 'credit_note', 'debit_note') and "documents"."letter" in ('A', 'B')) or ("documents"."type" not in ('invoice', 'credit_note', 'debit_note') and "documents"."letter" = 'X'))
);
--> statement-breakpoint
CREATE TABLE "payment_applications" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payment_applications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"receipt_id" integer NOT NULL,
	"document_id" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_applications_amount_positive" CHECK ("payment_applications"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "payments_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"receipt_id" integer NOT NULL,
	"method" "payment_method" NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "account_movements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "account_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"customer_id" integer NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"document_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_movements_amount_not_zero" CHECK ("account_movements"."amount" <> 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"article_id" integer NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"document_id" integer,
	"reason" "stock_movement_reason" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_quantity_not_zero" CHECK ("stock_movements"."quantity" <> 0)
);
--> statement-breakpoint
CREATE TABLE "stockpile_movements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stockpile_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"customer_id" integer NOT NULL,
	"article_id" integer NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"document_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stockpile_movements_quantity_not_zero" CHECK ("stockpile_movements"."quantity" <> 0)
);
--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_history" ADD CONSTRAINT "price_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_imports" ADD CONSTRAINT "price_list_imports_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "price_list_imports" ADD CONSTRAINT "price_list_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prices" ADD CONSTRAINT "prices_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_price_list_id_price_lists_id_fk" FOREIGN KEY ("price_list_id") REFERENCES "public"."price_lists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_items" ADD CONSTRAINT "document_items_unit_id_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documents" ADD CONSTRAINT "documents_origin_id_documents_id_fk" FOREIGN KEY ("origin_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_applications" ADD CONSTRAINT "payment_applications_receipt_id_documents_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_applications" ADD CONSTRAINT "payment_applications_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_receipt_id_documents_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_movements" ADD CONSTRAINT "account_movements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_movements" ADD CONSTRAINT "account_movements_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stockpile_movements" ADD CONSTRAINT "stockpile_movements_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stockpile_movements" ADD CONSTRAINT "stockpile_movements_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stockpile_movements" ADD CONSTRAINT "stockpile_movements_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("entity","entity_id");--> statement-breakpoint
CREATE INDEX "audit_log_user_id_idx" ON "audit_log" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "articles_code_unique" ON "articles" USING btree ("code");--> statement-breakpoint
CREATE INDEX "articles_category_id_idx" ON "articles" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "articles_unit_id_idx" ON "articles" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "articles_supplier_idx" ON "articles" USING btree ("supplier_id","supplier_code");--> statement-breakpoint
CREATE INDEX "categories_parent_id_idx" ON "categories" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "price_history_article_idx" ON "price_history" USING btree ("article_id","created_at");--> statement-breakpoint
CREATE INDEX "price_history_price_list_id_idx" ON "price_history" USING btree ("price_list_id");--> statement-breakpoint
CREATE INDEX "price_history_user_id_idx" ON "price_history" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "price_list_imports_supplier_id_idx" ON "price_list_imports" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "price_list_imports_user_id_idx" ON "price_list_imports" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "price_lists_name_unique" ON "price_lists" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "prices_article_list_valid_from_unique" ON "prices" USING btree ("article_id","price_list_id","valid_from");--> statement-breakpoint
CREATE INDEX "prices_price_list_id_idx" ON "prices" USING btree ("price_list_id");--> statement-breakpoint
CREATE INDEX "suppliers_tax_id_idx" ON "suppliers" USING btree ("tax_id");--> statement-breakpoint
CREATE UNIQUE INDEX "units_code_unique" ON "units" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX "customers_doc_number_idx" ON "customers" USING btree ("doc_number");--> statement-breakpoint
CREATE INDEX "customers_legal_name_idx" ON "customers" USING btree ("legal_name");--> statement-breakpoint
CREATE INDEX "customers_price_list_id_idx" ON "customers" USING btree ("price_list_id");--> statement-breakpoint
CREATE INDEX "document_items_document_id_idx" ON "document_items" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "document_items_article_id_idx" ON "document_items" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "document_items_unit_id_idx" ON "document_items" USING btree ("unit_id");--> statement-breakpoint
CREATE UNIQUE INDEX "documents_number_unique" ON "documents" USING btree ("type","letter","point_of_sale","number") WHERE "documents"."number" is not null;--> statement-breakpoint
CREATE INDEX "documents_customer_date_idx" ON "documents" USING btree ("customer_id","date");--> statement-breakpoint
CREATE INDEX "documents_type_date_idx" ON "documents" USING btree ("type","date");--> statement-breakpoint
CREATE INDEX "documents_date_idx" ON "documents" USING btree ("date");--> statement-breakpoint
CREATE INDEX "documents_status_idx" ON "documents" USING btree ("status");--> statement-breakpoint
CREATE INDEX "documents_origin_id_idx" ON "documents" USING btree ("origin_id");--> statement-breakpoint
CREATE INDEX "documents_user_id_idx" ON "documents" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "payment_applications_receipt_id_idx" ON "payment_applications" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "payment_applications_document_id_idx" ON "payment_applications" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "payments_receipt_id_idx" ON "payments" USING btree ("receipt_id");--> statement-breakpoint
CREATE INDEX "account_movements_customer_idx" ON "account_movements" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "account_movements_document_id_idx" ON "account_movements" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "stock_movements_article_idx" ON "stock_movements" USING btree ("article_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_document_id_idx" ON "stock_movements" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "stockpile_movements_customer_article_idx" ON "stockpile_movements" USING btree ("customer_id","article_id");--> statement-breakpoint
CREATE INDEX "stockpile_movements_article_id_idx" ON "stockpile_movements" USING btree ("article_id");--> statement-breakpoint
CREATE INDEX "stockpile_movements_document_id_idx" ON "stockpile_movements" USING btree ("document_id");--> statement-breakpoint
CREATE VIEW "public"."account_balances" AS (select "customers"."id" as "customer_id", coalesce(sum("account_movements"."amount"), 0)::numeric(18, 2) as "balance" from "customers" left join "account_movements" on "account_movements"."customer_id" = "customers"."id" group by "customers"."id");--> statement-breakpoint
CREATE VIEW "public"."current_stock" AS (select "articles"."id" as "article_id", coalesce(sum("stock_movements"."quantity"), 0)::numeric(18, 3) as "quantity" from "articles" left join "stock_movements" on "stock_movements"."article_id" = "articles"."id" group by "articles"."id");--> statement-breakpoint
CREATE VIEW "public"."pending_stockpile" AS (select "customer_id", "article_id", sum("quantity")::numeric(18, 3) as "quantity" from "stockpile_movements" group by "stockpile_movements"."customer_id", "stockpile_movements"."article_id");--> statement-breakpoint
-- Custom SQL (not generated by drizzle-kit, which does not model triggers): movement tables
-- are append-only. Keep this block if 0000_init is ever regenerated; schema.test.ts fails
-- without it. See docs/DECISIONES.md, decision 27.
CREATE FUNCTION "public"."reject_movement_change"() RETURNS trigger AS $$
BEGIN
	RAISE EXCEPTION '% is append-only: % is not allowed, insert a compensating movement instead', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER "stock_movements_append_only" BEFORE UPDATE OR DELETE ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION "public"."reject_movement_change"();--> statement-breakpoint
CREATE TRIGGER "account_movements_append_only" BEFORE UPDATE OR DELETE ON "account_movements" FOR EACH ROW EXECUTE FUNCTION "public"."reject_movement_change"();--> statement-breakpoint
CREATE TRIGGER "stockpile_movements_append_only" BEFORE UPDATE OR DELETE ON "stockpile_movements" FOR EACH ROW EXECUTE FUNCTION "public"."reject_movement_change"();
