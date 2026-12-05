import { AreaLoading } from "@/components/app-shell/area-layout";

/**
 * Suspense boundary of the warehouse area: a client navigation between its pages shows this while
 * the page reads the session and the database (DECISIONES 37).
 */
export default function WarehouseLoading() {
  return <AreaLoading />;
}