"use client";

import Form from "next/form";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { Input } from "@/components/ui/input";

/** Search requests start this long after the last keystroke. */
export const SEARCH_DEBOUNCE_MS = 300;

/**
 * A server-side search box for a phone: typing updates `?q=` after a short pause (the page
 * re-renders on the server with the new results), Enter searches right away, and it works
 * without JavaScript as a plain GET form. `params` are the other search params to keep (the
 * page number is always dropped).
 */
export function WarehouseSearchBox({
  action,
  defaultValue,
  params,
  label,
  placeholder,
}: {
  action: string;
  defaultValue: string;
  params: Record<string, string>;
  label: string;
  placeholder: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(defaultValue);
  const last = useRef(defaultValue);

  useEffect(() => {
    if (value.trim() === last.current.trim()) return;
    const timer = setTimeout(() => {
      last.current = value;
      const search = new URLSearchParams(params);
      if (value.trim() !== "") search.set("q", value.trim());
      const text = search.toString();
      router.replace(text ? `${action}?${text}` : action, { scroll: false });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value, action, params, router]);

  return (
    <Form action={action} role="search" replace>
      {Object.entries(params).map(([key, paramValue]) => (
        <input key={key} type="hidden" name={key} value={paramValue} />
      ))}
      <Input
        name="q"
        type="search"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        enterKeyHint="search"
        className="h-12 text-base md:text-base"
      />
    </Form>
  );
}
