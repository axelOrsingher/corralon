"use client";

import { MessageCircle } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { t } from "@/i18n/es";

export interface WhatsAppButtonProps {
  /** `documentWhatsAppLink(...)`'s `url`, or null when there is no usable link. */
  href: string | null;
  /** Why it is disabled (the `text` of a failed `documentWhatsAppLink`), shown as a tooltip. */
  disabledReason?: string;
  size?: "default" | "sm" | "lg";
  className?: string;
}

/**
 * "Enviar por WhatsApp": opens the wa.me link in a new tab. Disabled, with the reason as a
 * tooltip, when the customer has no usable phone or the document cannot be sent yet.
 */
export function WhatsAppButton({ href, disabledReason, size = "lg", className }: WhatsAppButtonProps) {
  const content = (
    <>
      <MessageCircle aria-hidden="true" />
      {t("whatsapp.button")}
    </>
  );
  if (href === null) {
    // A disabled button gets no pointer events: the tooltip lives on a wrapper.
    return (
      <span title={disabledReason} className="inline-flex cursor-not-allowed">
        <Button variant="outline" size={size} disabled className={className}>
          {content}
        </Button>
      </span>
    );
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ variant: "outline", size, className })}
    >
      {content}
    </a>
  );
}
