import { cn } from "@/lib/utils";

/** A keyboard shortcut hint ("F4", "Alt+C") shown on buttons and in the help. */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded border border-current/25 bg-current/5 px-1 font-mono text-[0.7rem] font-medium leading-none opacity-80",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
