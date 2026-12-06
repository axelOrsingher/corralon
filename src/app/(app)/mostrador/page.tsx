import { AreaHome } from "@/components/app-shell/area-home";
import { TodaySection } from "@/components/today-inbox/today-section";
import { requireArea } from "@/server/auth/session";

export default async function CounterPage() {
  await requireArea("counter");
  return <AreaHome area="counter" lead={<TodaySection />} />;
}
