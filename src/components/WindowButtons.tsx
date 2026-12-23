import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import type { IconName } from "../lib/icons";
import { Icon } from "./Icon";

/** Minimize, maximize, and close, for a window without a system title bar. */
export function WindowButtons({
  onError,
  iconSize = 16,
}: {
  onError: (message: string) => void;
  iconSize?: number;
}) {
  const [maximized, setMaximized] = useState(false);

  // The desktop can maximize the window too, for example with a hotkey.
  useEffect(() => {
    const appWindow = getCurrentWindow();
    const update = () =>
      void appWindow
        .isMaximized()
        .then(setMaximized)
        .catch(() => undefined);
    update();
    const stop = appWindow.onResized(update);
    stop.catch(() => undefined);
    return () => void stop.then((unlisten) => unlisten());
  }, []);

  const button = (
    label: string,
    icon: IconName,
    action: () => Promise<void>,
    extraClass?: string,
  ) => (
    <button
      type="button"
      className={extraClass ? `icon-button ${extraClass}` : "icon-button"}
      aria-label={label}
      title={label}
      onClick={() =>
        void action().catch((cause) => onError(getErrorMessage(cause)))
      }
    >
      <Icon name={icon} size={iconSize} />
    </button>
  );

  return (
    <div className="window-buttons" role="group" aria-label="Window">
      {button("Minimize", "minus", () => getCurrentWindow().minimize())}
      {button(
        maximized ? "Restore" : "Maximize",
        maximized ? "copy" : "square",
        () => getCurrentWindow().toggleMaximize(),
      )}
      {button("Close", "x", () => getCurrentWindow().close(), "window-close")}
    </div>
  );
}
