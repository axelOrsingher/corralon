"use client";

import Form from "next/form";
import { useRouter } from "next/navigation";

import { DateHint } from "@/components/form/field";
import { Input } from "@/components/ui/input";

/**
 * The day of the "Remitos del día" list: picking a date loads that day right away (`?fecha=`);
 * without JavaScript it is a GET form with a submit button.
 */
export function WarehouseDayPicker({
  action,
  value,
  params,
  label,
  max,
}: {
  action: string;
  value: string;
  params: Record<string, string>;
  label: string;
  max: string;
}) {
  const router = useRouter();
  return (
    <Form action={action} replace className="min-w-0 flex-1">
      {Object.entries(params).map(([key, paramValue]) => (
        <input key={key} type="hidden" name={key} value={paramValue} />
      ))}
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-muted-foreground">
          {label}
          <DateHint />
        </span>
        <Input
          type="date"
          name="fecha"
          defaultValue={value}
          max={max}
          onChange={(event) => {
            const day = event.target.value;
            if (day === "") return;
            const search = new URLSearchParams({ ...params, fecha: day });
            router.replace(`${action}?${search.toString()}`, { scroll: false });
          }}
          className="h-12 text-base md:text-base"
        />
      </label>
    </Form>
  );
}
