import { memo } from "react";
import { hotkeyLabel, VIEW_MODES } from "../lib/appMenus";
import { withoutExtension } from "../lib/paths";
import type { CommandId, Hotkeys } from "../lib/shortcuts";
import type { ViewMode } from "../types";
import { Icon } from "./Icon";

export const ViewHeader = memo(function ViewHeader({
  name,
  path,
  breadcrumb,
  isNote,
  mode,
  canBack,
  canForward,
  hotkeys,
  covered,
  onRun,
  onShowModeMenu,
  onShowNoteMenu,
}: {
  name: string;
  path: string | null;
  breadcrumb: string;
  isNote: boolean;
  mode: ViewMode;
  canBack: boolean;
  canForward: boolean;
  hotkeys: Hotkeys;
  covered: true | undefined;
  onRun: (id: CommandId) => void;
  onShowModeMenu: (button: HTMLElement) => void;
  onShowNoteMenu: (button: HTMLElement) => void;
}) {
  const [, modeIcon, modeName] = VIEW_MODES.find(([value]) => value === mode)!;
  const titleFor = (label: string, id: CommandId) =>
    [label, hotkeyLabel(hotkeys, id)].filter(Boolean).join("  ");

  return (
    <header className="view-header" inert={covered}>
      <button
        className="icon-button"
        aria-label="Back"
        title={titleFor("Back", "back")}
        disabled={!canBack}
        onClick={() => onRun("back")}
      >
        <Icon name="arrow-left" />
      </button>
      <button
        className="icon-button"
        aria-label="Forward"
        title={titleFor("Forward", "forward")}
        disabled={!canForward}
        onClick={() => onRun("forward")}
      >
        <Icon name="arrow-right" />
      </button>
      <div className="view-title" title={path ?? "Not saved yet"}>
        {breadcrumb && (
          <span className="view-folder">{breadcrumb} /&nbsp;</span>
        )}
        <span>{withoutExtension(name)}</span>
      </div>
      {isNote && (
        <button
          className="icon-button"
          aria-label={`View mode: ${modeName}`}
          title={`View mode: ${modeName}`}
          aria-haspopup="menu"
          onClick={(event) => onShowModeMenu(event.currentTarget)}
        >
          <Icon name={modeIcon} />
        </button>
      )}
      <button
        className="icon-button"
        aria-label="More actions"
        title="More actions"
        aria-haspopup="menu"
        onClick={(event) => onShowNoteMenu(event.currentTarget)}
      >
        <Icon name="ellipsis-vertical" />
      </button>
    </header>
  );
});
