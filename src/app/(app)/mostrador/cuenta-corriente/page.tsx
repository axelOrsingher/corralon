import { SectionPlaceholder } from "@/components/section-placeholder";
import { t } from "@/i18n/es";
import { requireArea } from "@/server/auth/session";

export default async function CounterCurrentAccountPage() {
  await requireArea("counter");
  return <SectionPlaceholder title={t("nav.items.currentAccount")} />;
}
