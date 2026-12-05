import { AreaLoading } from "@/components/app-shell/area-layout";

/**
 * Suspense boundary of the admin area: a client navigation between its pages shows this while
 * the page reads the session and the database (DECISIONES 37).
 */
export default function AdminLoading() {
  return <AreaLoading />;
}