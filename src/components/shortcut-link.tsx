"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { Kbd } from "@/components/documents/kbd";
import { buttonVariants } from "@/components/ui/button";

/**
 * A primary link with an Alt+letter shortcut shown on it ("Registrar cobro Alt+R", T21). The
 * shortcut works anywhere on the page except while a dialog is open. Avoid the Alt letters the
 * browsers keep (D/E/F in Chrome, B/H/S/T/V in Firefox).
 */
export function ShortcutLink({
  href,
  altKey,
  children,
}: {
  href: string;
  /** The letter of Alt+letter, lowercase. */
  altKey: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== altKey) return;
      if (document.querySelector("[role=dialog]") !== null) return;
      event.preventDefault();
      router.push(href);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [altKey, href, router]);
  const label = `Alt+${altKey.toUpperCase()}`;
  return (
    <Link href={href} className={buttonVariants({ size: "lg" })} aria-keyshortcuts={label}>
      {children}
      <Kbd>{label}</Kbd>
    </Link>
  );
}
