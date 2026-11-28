import { AreaHome } from "@/components/app-shell/area-home";
import { requireArea } from "@/server/auth/session";

export default async function CounterPage() {
  await requireArea("counter");
  return <AreaHome area="counter" />;
}
