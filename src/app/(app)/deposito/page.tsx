import { AreaHome } from "@/components/app-shell/area-home";
import { requireArea } from "@/server/auth/session";

export default async function WarehousePage() {
  await requireArea("warehouse");
  return <AreaHome area="warehouse" />;
}
