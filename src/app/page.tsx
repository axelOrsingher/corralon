import { redirect } from "next/navigation";
import { Suspense } from "react";

import { homePathForRole } from "@/domain/access";
import { requireUser } from "@/server/auth/session";

/** `/` has no screen of its own: it sends the user to their area, or to the login. */
export default function HomePage() {
  return (
    <Suspense fallback={null}>
      <HomeRedirect />
    </Suspense>
  );
}

async function HomeRedirect(): Promise<never> {
  const user = await requireUser();
  redirect(homePathForRole(user.role));
}
