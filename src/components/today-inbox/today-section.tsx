import { connection } from "next/server";
import { Suspense } from "react";

import { getDb } from "@/server/db/client";
import { getCompanySettings } from "@/server/services/company";
import { getTodayInbox } from "@/server/services/today";

import { toInboxItemView } from "./inbox-items";
import { TodayInbox } from "./today-inbox";

const LONG_DATE = new Intl.DateTimeFormat("es-AR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

/** "Sábado 5 de diciembre" from a business date (`YYYY-MM-DD`). */
function longDate(today: string): string {
  const text = LONG_DATE.format(new Date(`${today}T12:00:00Z`));
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The "Hoy" inbox of the counter and admin home pages (DECISIONES 94). In its own `<Suspense>`:
 * the area's links show at once while the rules read the database.
 */
export function TodaySection() {
  return (
    <Suspense fallback={<TodaySkeleton />}>
      <TodayData />
    </Suspense>
  );
}

async function TodayData() {
  await connection();
  const db = getDb();
  const [inbox, company] = await Promise.all([getTodayInbox(db), getCompanySettings(db)]);
  const items = inbox.candidates.map((candidate) => toInboxItemView(candidate, company.legalName));
  return (
    <TodayInbox today={inbox.today} dateLabel={longDate(inbox.today)} items={items} truncated={inbox.truncated} />
  );
}

function TodaySkeleton() {
  return (
    <section className="flex flex-col gap-4" aria-busy="true">
      <div className="h-4 w-40 animate-pulse rounded bg-muted" />
      <div className="h-8 w-24 animate-pulse rounded-lg bg-muted" />
      {[0, 1, 2].map((index) => (
        <div key={index} className="h-28 w-full animate-pulse rounded-xl bg-muted/70" />
      ))}
    </section>
  );
}
