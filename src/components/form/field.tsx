import type * as React from "react";

import { Label } from "@/components/ui/label";
import { t } from "@/i18n/es";
import { cn } from "@/lib/utils";

/** Label + control + optional hint, stacked. The control is passed as children. */
export function FormField({
  htmlFor,
  label,
  hint,
  className,
  children,
}: {
  htmlFor: string;
  label: string;
  hint?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/**
 * Native `<select>` styled like `Input`. Used in forms instead of the popup select: it posts
 * its value with the form and can be driven with the keyboard alone (type-ahead, arrows).
 */
export function NativeSelect({ className, ...props }: React.ComponentProps<"select">) {
  return (
    <select
      className={cn(
        "h-9 w-full min-w-0 rounded-lg border border-input bg-transparent px-2 text-base outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm",
        className,
      )}
      {...props}
    />
  );
}

/**
 * " (dd/mm/aaaa)" after the label of a native date input: the browser draws the input in ITS
 * language and format (mm/dd/yyyy on an English Chrome), so the expected format is said (T21).
 */
export function DateHint() {
  return <span className="text-xs font-normal text-muted-foreground"> ({t("common.dateHint")})</span>;
}
