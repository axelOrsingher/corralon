import { AreaHome } from "@/components/app-shell/area-home";
import { TodaySection } from "@/components/today-inbox/today-section";
import { requireArea } from "@/server/auth/session";

export default async function AdminPage() {
  await requireArea("admin");
  return <AreaHome area="admin" lead={<TodaySection />} />;
}
