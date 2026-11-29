DROP INDEX "articles_code_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "articles_code_lower_unique" ON "articles" USING btree (lower("code"));