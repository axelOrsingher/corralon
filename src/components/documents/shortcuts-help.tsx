"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n/es";

import { Kbd } from "./kbd";

const SHORTCUTS: { keys: string; text: Parameters<typeof t>[0] }[] = [
  { keys: "Alt+C", text: "counter.help.keys.customer" },
  { keys: "Alt+A", text: "counter.help.keys.article" },
  { keys: "↑ ↓ Enter", text: "counter.help.keys.pick" },
  { keys: "5*CEM001", text: "counter.help.keys.quick" },
  { keys: "↑", text: "counter.help.keys.intoLines" },
  { keys: "Enter / 0-9", text: "counter.help.keys.editLine" },
  { keys: "Supr", text: "counter.help.keys.removeLine" },
  { keys: "Alt+O", text: "counter.help.keys.notes" },
  { keys: "F2", text: "counter.help.keys.saveDraft" },
  { keys: "F9", text: "counter.help.keys.issueQuote" },
  { keys: "F4", text: "counter.help.keys.invoice" },
  { keys: "F8", text: "counter.help.keys.deliveryNote" },
  { keys: "Alt+Supr", text: "counter.help.keys.discard" },
  { keys: "F1 / ?", text: "counter.help.keys.help" },
];

/** The editor's shortcuts ("?" / F1). */
export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg">{t("counter.help.title")}</DialogTitle>
          <DialogDescription>{t("counter.help.description")}</DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-sm">
          {SHORTCUTS.map((shortcut) => (
            <div key={shortcut.keys} className="contents">
              <dt>
                <Kbd className="h-6 px-1.5 text-xs">{shortcut.keys}</Kbd>
              </dt>
              <dd>{t(shortcut.text)}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog>
  );
}
