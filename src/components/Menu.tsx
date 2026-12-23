import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { IconName } from "../lib/icons";
import { Icon } from "./Icon";

export interface MenuItem {
  label: string;
  icon?: IconName;
  shortcut?: string;
  /** Set for choices, such as the view mode. */
  checked?: boolean;
  disabled?: boolean;
  /** Nested items shown beside this entry, such as Open Recent. */
  items?: (MenuItem | "separator")[];
  onSelect?: () => void;
}

export interface OpenMenu {
  label: string;
  x: number;
  y: number;
  /** Which corner of the menu sits at x. */
  align?: "left" | "right";
  /** Which menu bar button opened this menu, when opened from the title bar. */
  source?: string;
  /** Moves to the previous or next menu bar entry with Left/Right arrows. */
  onMove?: (step: 1 | -1) => void;
  items: (MenuItem | "separator")[];
}

function moveFocus(container: HTMLElement | null, step: 1 | -1) {
  if (!container) return;
  const buttons = Array.from(
    container.querySelectorAll<HTMLElement>(":scope > button:not(:disabled)"),
  );
  if (buttons.length === 0) return;
  const current = buttons.indexOf(document.activeElement as HTMLElement);
  buttons[(current + step + buttons.length) % buttons.length]?.focus();
}

/** One pop-up menu, used for right-clicks, menu buttons, and the menu bar. */
export function Menu({
  menu,
  onClose,
}: {
  menu: OpenMenu;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const beforeRef = useRef<Element | null>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const [sub, setSub] = useState<{
    index: number;
    anchor: DOMRect;
    focusFirst: boolean;
  } | null>(null);
  const [subPosition, setSubPosition] = useState({ left: 0, top: 0 });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    setSub(null);
    const { width, height } = ref.current!.getBoundingClientRect();
    const left = menu.align === "right" ? menu.x - width : menu.x;
    setPosition({
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)),
    });
  }, [menu]);

  useLayoutEffect(() => {
    if (!sub || !subRef.current) return;
    const { width, height } = subRef.current.getBoundingClientRect();
    const right = sub.anchor.right - 2;
    const left =
      right + width <= window.innerWidth - 8
        ? right
        : Math.max(8, sub.anchor.left - width + 2);
    setSubPosition({
      left,
      top: Math.max(
        8,
        Math.min(sub.anchor.top - 6, window.innerHeight - height - 8),
      ),
    });
    if (sub.focusFirst) {
      subRef.current
        .querySelector<HTMLElement>(":scope > button:not(:disabled)")
        ?.focus();
    }
  }, [sub]);

  useEffect(() => {
    const before = document.activeElement;
    beforeRef.current = before;
    const first =
      ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      ref.current?.querySelector<HTMLElement>(":scope > button:not(:disabled)");
    first?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (ref.current?.contains(target) || subRef.current?.contains(target))
        return;
      // The menu bar toggles and switches its own menus on pointerdown.
      if (
        menu.source &&
        target instanceof Element &&
        target.closest(".window-menubar")
      )
        return;
      closeRef.current();
    };
    const close = () => closeRef.current();
    window.addEventListener("pointerdown", outside, { capture: true });
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", outside, { capture: true });
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      // Give the focus back, unless the chosen action already moved it.
      if (
        before instanceof HTMLElement &&
        (document.activeElement === document.body ||
          document.activeElement === null)
      )
        before.focus();
    };
  }, [menu]);

  function openSubmenu(
    index: number,
    button: HTMLButtonElement,
    focusFirst: boolean,
  ) {
    triggerRef.current = button;
    setSub({ index, anchor: button.getBoundingClientRect(), focusFirst });
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key] as 1 | -1 | undefined;
    if (step) {
      event.preventDefault();
      moveFocus(ref.current, step);
      return;
    }
    if (event.key === "ArrowRight") {
      const active = document.activeElement as HTMLButtonElement | null;
      const index = Number(active?.dataset.menuIndex);
      const item = Number.isInteger(index) ? menu.items[index] : undefined;
      if (active && item && item !== "separator" && item.items) {
        event.preventDefault();
        openSubmenu(index, active, true);
      } else if (menu.onMove) {
        event.preventDefault();
        menu.onMove(1);
      }
      return;
    }
    if (event.key === "ArrowLeft" && menu.onMove) {
      event.preventDefault();
      menu.onMove(-1);
    }
  }

  function onSubmenuKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      setSub(null);
      triggerRef.current?.focus();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key] as 1 | -1 | undefined;
    if (step) {
      event.preventDefault();
      event.stopPropagation();
      moveFocus(subRef.current, step);
    }
  }

  const activeSub = sub !== null ? menu.items[sub.index] : undefined;
  const subItems =
    activeSub && activeSub !== "separator" ? activeSub.items : undefined;

  return (
    <>
      <div
        ref={ref}
        className="menu"
        role="menu"
        aria-label={menu.label}
        style={position}
        onKeyDown={onMenuKeyDown}
        onContextMenu={(event) => event.preventDefault()}
      >
        {menu.items.map((item, index) =>
          item === "separator" ? (
            <div key={index} className="menu-separator" role="separator" />
          ) : item.items ? (
            <button
              key={index}
              data-menu-index={index}
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={sub?.index === index}
              disabled={item.disabled}
              onPointerEnter={(event) => {
                event.currentTarget.focus();
                openSubmenu(index, event.currentTarget, false);
              }}
              onClick={(event) => openSubmenu(index, event.currentTarget, true)}
            >
              <span className="menu-icon">
                {item.icon && <Icon name={item.icon} size={16} />}
              </span>
              <span className="menu-label">{item.label}</span>
              <Icon name="chevron-right" size={14} />
            </button>
          ) : (
            <button
              key={index}
              data-menu-index={index}
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              disabled={item.disabled}
              onPointerEnter={(event) => {
                event.currentTarget.focus();
                if (sub !== null) setSub(null);
              }}
              onClick={() => {
                if (beforeRef.current instanceof HTMLElement)
                  beforeRef.current.focus();
                onClose();
                item.onSelect?.();
              }}
            >
              <span className="menu-icon">
                {item.icon && <Icon name={item.icon} size={16} />}
              </span>
              <span className="menu-label">{item.label}</span>
              {item.checked && <Icon name="check" size={16} />}
              {item.shortcut && <kbd>{item.shortcut}</kbd>}
            </button>
          ),
        )}
      </div>

      {subItems && activeSub && activeSub !== "separator" && (
        <div
          ref={subRef}
          className="menu menu-sub"
          role="menu"
          aria-label={activeSub.label}
          style={subPosition}
          onKeyDown={onSubmenuKeyDown}
          onContextMenu={(event) => event.preventDefault()}
        >
          {subItems.map((item, index) =>
            item === "separator" ? (
              <div key={index} className="menu-separator" role="separator" />
            ) : (
              <button
                key={index}
                role={item.checked === undefined ? "menuitem" : "menuitemradio"}
                aria-checked={item.checked}
                disabled={item.disabled}
                onPointerEnter={(event) => event.currentTarget.focus()}
                onClick={() => {
                  onClose();
                  item.onSelect?.();
                }}
              >
                <span className="menu-icon">
                  {item.icon && <Icon name={item.icon} size={16} />}
                </span>
                <span className="menu-label">{item.label}</span>
                {item.checked && <Icon name="check" size={16} />}
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}

/** Opens a menu directly below the button that was pressed. */
export function menuBelow(
  button: HTMLElement,
  menu: Pick<OpenMenu, "label" | "items" | "align" | "source" | "onMove">,
): OpenMenu {
  const box = button.getBoundingClientRect();
  return {
    ...menu,
    x: menu.align === "right" ? box.right : box.left,
    y: box.bottom + 4,
  };
}
