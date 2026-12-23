import { useRef } from "react";
import icon from "../../src-tauri/icons/32x32.png";
import { menuBelow, type MenuItem, type OpenMenu } from "./Menu";
import { WindowButtons } from "./WindowButtons";

export interface TopMenu {
  id: string;
  label: string;
  items: (MenuItem | "separator")[];
}

/**
 * Combined title bar, menu bar, and window controls for Windows.
 * Putting the menu bar inside Pero avoids Win32 re-attaching a native menu
 * bar whenever recent files or command states change.
 */
export function WindowBar({
  menus,
  activeMenu,
  disabled,
  onOpenMenu,
  onError,
}: {
  menus: TopMenu[];
  activeMenu: string | null;
  disabled?: boolean;
  onOpenMenu: (menu: OpenMenu | null) => void;
  onError: (message: string) => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);

  function openAt(index: number, button: HTMLElement) {
    const entry = menus[index];
    onOpenMenu(
      menuBelow(button, {
        label: entry.label,
        source: entry.id,
        items: entry.items,
        onMove: (step) => {
          const next = (index + step + menus.length) % menus.length;
          const nextButton = barRef.current?.querySelector<HTMLElement>(
            `[data-menu-id="${menus[next].id}"]`,
          );
          if (nextButton) openAt(next, nextButton);
        },
      }),
    );
  }

  return (
    <header className="window-bar" data-tauri-drag-region>
      <img
        className="window-icon"
        src={icon}
        alt=""
        width={16}
        height={16}
        data-tauri-drag-region
      />
      <div
        className="window-menubar"
        role="menubar"
        aria-label="Menu bar"
        ref={barRef}
      >
        {menus.map((entry, index) => (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            data-menu-id={entry.id}
            className="window-menu-button"
            aria-haspopup="menu"
            aria-expanded={activeMenu === entry.id}
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={(event) => {
              if (event.button !== 0 || disabled) return;
              event.preventDefault();
              if (activeMenu === entry.id) onOpenMenu(null);
              else openAt(index, event.currentTarget);
            }}
            onPointerEnter={(event) => {
              if (activeMenu && activeMenu !== entry.id && !disabled)
                openAt(index, event.currentTarget);
            }}
            onClick={(event) => {
              // Keyboard activation and synthetic clicks do not fire pointerdown.
              if (event.detail !== 0 || disabled) return;
              if (activeMenu === entry.id) onOpenMenu(null);
              else openAt(index, event.currentTarget);
            }}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <span className="spacer" data-tauri-drag-region />
      <WindowButtons onError={onError} iconSize={13} />
    </header>
  );
}
