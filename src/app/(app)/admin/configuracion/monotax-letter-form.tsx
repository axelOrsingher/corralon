"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { MONOTAX_INVOICE_LETTERS, type MonotaxInvoiceLetter } from "@/domain/types";
import { t } from "@/i18n/es";

import { saveMonotaxInvoiceLetter } from "./actions";

const OPTION_TEXT = {
  A: { label: "settings.monotaxLetter.optionA", hint: "settings.monotaxLetter.optionAHint" },
  B: { label: "settings.monotaxLetter.optionB", hint: "settings.monotaxLetter.optionBHint" },
} as const;

export function MonotaxLetterForm({ current }: { current: MonotaxInvoiceLetter }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState<MonotaxInvoiceLetter>(current);
  const [error, setError] = useState<string | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    startTransition(async () => {
      const result = await saveMonotaxInvoiceLetter(formData);
      if (result.ok) {
        setError(null);
        setSelected(result.letter);
        toast.success(t("settings.monotaxLetter.saved"));
        router.refresh();
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="pb-2 text-sm font-medium">{t("settings.monotaxLetter.legend")}</legend>
        {MONOTAX_INVOICE_LETTERS.map((letter) => (
          <label
            key={letter}
            className="flex cursor-pointer items-start gap-3 rounded-lg p-3 ring-1 ring-foreground/10 has-checked:bg-muted has-checked:ring-foreground/30"
          >
            <input
              type="radio"
              name="letter"
              value={letter}
              checked={selected === letter}
              onChange={() => setSelected(letter)}
              className="mt-0.5 size-4"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-sm font-medium">{t(OPTION_TEXT[letter].label)}</span>
              <span className="text-sm text-muted-foreground">{t(OPTION_TEXT[letter].hint)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div>
        <Button type="submit" size="lg" disabled={pending || selected === current}>
          {pending ? t("settings.monotaxLetter.saving") : t("settings.monotaxLetter.save")}
        </Button>
      </div>
    </form>
  );
}
