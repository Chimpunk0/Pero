import { useCallback, useEffect, useRef, useState } from "react";
import { commandFor, isMac, type Hotkeys } from "../lib/shortcuts";
import type { NoteTab } from "../lib/tabs";

export type HoldModifier = "Control" | "Meta" | "Alt";

export interface TabSwitcherSession {
  /** Open tabs in popup order: most recently used other tab first, current last. */
  items: NoteTab[];
  selected: number;
  modifier: HoldModifier;
}

/** Which modifier key stays held while cycling with `hotkey`, or null if none. */
export function holdModifierFor(
  hotkey: string | undefined,
): HoldModifier | null {
  if (!hotkey) return null;
  const parts = hotkey.split("+");
  if (isMac) {
    if (parts.includes("Ctrl")) return "Control";
    if (parts.includes("Mod")) return "Meta";
    if (parts.includes("Alt")) return "Alt";
    return null;
  }
  if (parts.includes("Ctrl") || parts.includes("Mod")) return "Control";
  if (parts.includes("Alt")) return "Alt";
  return null;
}

/**
 * Manages the Ctrl+Tab recent-tab popup switcher: open on the first press with
 * the most recently used tab selected, step on further presses (including key
 * repeats), commit on modifier release or Enter/click, and cancel on Esc/blur.
 */
export function useTabSwitcher({
  tabs,
  hotkeys,
  onCommit,
  onCancel,
}: {
  /** Open tabs in recency order, with the active tab at index 0. */
  tabs: NoteTab[];
  hotkeys: Hotkeys;
  onCommit: (id: number) => void;
  onCancel?: () => void;
}) {
  const [session, setSession] = useState<TabSwitcherSession | null>(null);
  const sessionRef = useRef<TabSwitcherSession | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const hotkeysRef = useRef(hotkeys);
  hotkeysRef.current = hotkeys;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  const update = useCallback((next: TabSwitcherSession | null) => {
    sessionRef.current = next;
    setSession(next);
  }, []);

  const cancel = useCallback(
    (restoreFocus = false) => {
      if (!sessionRef.current) return;
      update(null);
      if (restoreFocus) onCancelRef.current?.();
    },
    [update],
  );

  const choose = useCallback(
    (id: number) => {
      update(null);
      onCommitRef.current(id);
    },
    [update],
  );

  const commit = useCallback(() => {
    const current = sessionRef.current;
    if (!current) return;
    const target = current.items[current.selected];
    update(null);
    if (target) onCommitRef.current(target.id);
  }, [update]);

  const select = useCallback(
    (index: number) => {
      const current = sessionRef.current;
      if (!current || index < 0 || index >= current.items.length) return;
      update({ ...current, selected: index });
    },
    [update],
  );

  const start = useCallback(
    (step: 1 | -1, hotkey: string | undefined): boolean => {
      const currentTabs = tabsRef.current;
      if (currentTabs.length <= 1) return false;
      const modifier = holdModifierFor(hotkey);
      if (!modifier) return false;
      // Most recently visited other tab first; current tab last so Tab cycles back to it.
      const items = [...currentTabs.slice(1), currentTabs[0]];
      const selected = step === 1 ? 0 : Math.max(0, items.length - 2);
      update({ items, selected, modifier });
      return true;
    },
    [update],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent): boolean => {
      const current = sessionRef.current;
      if (!current) return false;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel(true);
        return true;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        commit();
        return true;
      }
      const command = commandFor(event, hotkeysRef.current);
      const count = current.items.length;
      event.preventDefault();
      event.stopPropagation();
      if (
        command === "previous-tab" ||
        (event.key === "Tab" && event.shiftKey) ||
        event.key === "ArrowUp"
      ) {
        update({
          ...current,
          selected: (current.selected - 1 + count) % count,
        });
      } else if (
        command === "next-tab" ||
        event.key === "Tab" ||
        event.key === "ArrowDown"
      ) {
        update({
          ...current,
          selected: (current.selected + 1) % count,
        });
      }
      // Consume every key while the popup is open so held modifiers (like Ctrl+K
      // on macOS or Ctrl+W on Windows/Linux) cannot act on the note behind it.
      return true;
    },
    [cancel, commit, update],
  );

  const isOpen = session !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onKeyUp = (event: KeyboardEvent) => {
      const current = sessionRef.current;
      if (!current) return;
      if (event.key === current.modifier) commit();
    };
    const onBlur = () => cancel();
    window.addEventListener("keyup", onKeyUp, { capture: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keyup", onKeyUp, { capture: true });
      window.removeEventListener("blur", onBlur);
    };
  }, [isOpen, commit, cancel]);

  return { session, start, onKeyDown, select, choose, cancel };
}
