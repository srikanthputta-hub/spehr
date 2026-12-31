import { useEffect, useRef } from "react";
import { ModalDialog } from "@/components/common/ModalDialog";
import { pressKey, type KeyState, type ShortcutAction } from "@/components/chart/logic/shortcuts";
import { CHART_TABS } from "@/components/chart/tabs";

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** Listens for the chart's shortcuts, except while typing or while a dialog or menu is open. */
export function useChartShortcuts(onAction: (a: NonNullable<ShortcutAction>) => void) {
  const handler = useRef(onAction);
  handler.current = onAction;
  useEffect(() => {
    let state: KeyState = { goAt: null };
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.key === "Shift" ||
        typing(e.target) ||
        document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return;
      const next = pressKey(state, e.key, Date.now());
      state = next.state;
      if (!next.action) return;
      e.preventDefault();
      handler.current(next.action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

const Key = ({ children }: { children: string }) => (
  <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[12px]">
    {children}
  </kbd>
);

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <ModalDialog title="Keyboard shortcuts" size="sm" onClose={onClose}>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-[13px]">
        {CHART_TABS.map((t) => (
          <div key={t.key} className="contents">
            <dt>
              <Key>g</Key> then <Key>{t.shortcut}</Key>
            </dt>
            <dd>{t.label}</dd>
          </div>
        ))}
        <dt>
          <Key>?</Key>
        </dt>
        <dd>This list</dd>
      </dl>
    </ModalDialog>
  );
}
