import { AreaHome } from "@/components/app-shell/area-home";
import { requireArea } from "@/server/auth/session";

export default async function AdminPage() {
  await requireArea("admin");
  return <AreaHome area="admin" />;
}
