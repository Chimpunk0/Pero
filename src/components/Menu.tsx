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
  onSelect: () => void;
}

export interface OpenMenu {
  label: string;
  x: number;
  y: number;
  /** Which corner of the menu sits at x. */
  align?: "left" | "right";
  items: (MenuItem | "separator")[];
}

/** One pop-up menu, used for right-clicks and for the menu buttons. */
export function Menu({
  menu,
  onClose,
}: {
  menu: OpenMenu;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: menu.x, top: menu.y });
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const { width, height } = ref.current!.getBoundingClientRect();
    const left = menu.align === "right" ? menu.x - width : menu.x;
    setPosition({
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8)),
    });
  }, [menu]);

  useEffect(() => {
    const before = document.activeElement;
    const first =
      ref.current?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      ref.current?.querySelector<HTMLElement>("button:not(:disabled)");
    first?.focus();
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) closeRef.current();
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

  function move(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const buttons = Array.from(
      ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled)"),
    );
    const current = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[(current + step + buttons.length) % buttons.length]?.focus();
  }

  return (
    <div
      ref={ref}
      className="menu"
      role="menu"
      aria-label={menu.label}
      style={position}
      onKeyDown={move}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menu.items.map((item, index) =>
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
              item.onSelect();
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
  );
}

/** Opens a menu directly below the button that was pressed. */
export function menuBelow(
  button: HTMLElement,
  menu: Pick<OpenMenu, "label" | "items" | "align">,
): OpenMenu {
  const box = button.getBoundingClientRect();
  return {
    ...menu,
    x: menu.align === "right" ? box.right : box.left,
    y: box.bottom + 4,
  };
}
