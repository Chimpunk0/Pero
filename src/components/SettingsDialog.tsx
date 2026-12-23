import { useEffect, useRef, useState } from "react";
import type { KnownVault, Preferences, ThemePreference } from "../types";
import { About } from "./About";
import { HotkeySettings, type NamedCommand } from "./HotkeySettings";
import { Icon } from "./Icon";
import { VaultSettings } from "./VaultSettings";

type Settings = Pick<
  Preferences,
  | "theme"
  | "transparency"
  | "fontSize"
  | "writingWidth"
  | "autoSave"
  | "openInNewTab"
  | "ribbonOpen"
  | "hotkeys"
  | "addedVaults"
>;

const SECTIONS = [
  "Appearance",
  "Editor",
  "Obsidian",
  "Hotkeys",
  "About",
] as const;
export type SettingsSection = (typeof SECTIONS)[number];

const THEMES: [ThemePreference, "sun" | "moon" | "monitor", string][] = [
  ["light", "sun", "Light"],
  ["dark", "moon", "Dark"],
  ["system", "monitor", "System"],
];

export function SettingsDialog({
  open,
  initialSection = "Appearance",
  settings,
  hasGlass,
  commands,
  foundVaults,
  onChange,
  onAddVault,
  onRecording,
  onClose,
}: {
  open: boolean;
  initialSection?: SettingsSection;
  settings: Settings;
  /** Whether this system can show frosted glass at all. */
  hasGlass: boolean;
  commands: NamedCommand[];
  /** The vaults from Obsidian's own list. */
  foundVaults: KnownVault[];
  onChange: (change: Partial<Settings>) => void;
  onAddVault: () => void;
  /** Tells whether the next key press will become a hotkey. */
  onRecording: (recording: boolean) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<SettingsSection>(initialSection);

  useEffect(() => {
    if (open) {
      setSection(initialSection);
      ref.current?.showModal();
    }
    // Closing also returns the focus to where it was before.
    else if (ref.current?.open) ref.current.close();
  }, [open, initialSection]);

  return (
    <dialog
      ref={ref}
      className="settings-dialog"
      aria-label="Settings"
      onCancel={onClose}
      onPointerDown={(event) => {
        // The dialog's own box is filled by its content, so a press directly
        // on the dialog can only come from the dimmed area around it.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-layout">
        <div className="settings-nav" role="tablist" aria-label="Settings">
          <h2>Settings</h2>
          {SECTIONS.map((name) => (
            <button
              key={name}
              role="tab"
              aria-selected={section === name}
              onClick={() => setSection(name)}
            >
              {name}
            </button>
          ))}
        </div>
        <section
          className="settings-panel"
          role="tabpanel"
          aria-label={section}
        >
          {section === "Appearance" && (
            <>
              <div className="setting">
                <div>
                  <h3>Theme</h3>
                  <p>System follows the appearance of your device.</p>
                </div>
                <div className="segmented" role="group" aria-label="Theme">
                  {THEMES.map(([value, icon, name]) => (
                    <button
                      key={value}
                      aria-pressed={settings.theme === value}
                      aria-label={`${name} theme`}
                      onClick={() => onChange({ theme: value })}
                    >
                      <Icon name={icon} size={15} />
                      {name}
                    </button>
                  ))}
                </div>
              </div>
              {hasGlass && (
                <div className="setting">
                  <div>
                    <label htmlFor="transparency">Transparent sidebars</label>
                    <p>Lets the blurred background shine through.</p>
                  </div>
                  <input
                    id="transparency"
                    className="switch"
                    type="checkbox"
                    role="switch"
                    checked={settings.transparency}
                    onChange={(event) =>
                      onChange({ transparency: event.target.checked })
                    }
                  />
                </div>
              )}
              <div className="setting">
                <div>
                  <label htmlFor="font-size">Text size</label>
                  <p>Used while writing and reading.</p>
                </div>
                <input
                  id="font-size"
                  type="range"
                  min="12"
                  max="24"
                  value={settings.fontSize}
                  onChange={(event) =>
                    onChange({ fontSize: Number(event.target.value) })
                  }
                />
                <output>{settings.fontSize} px</output>
              </div>
              <div className="setting">
                <div>
                  <label htmlFor="writing-width">Writing width</label>
                  <p>Shorter lines are easier to read.</p>
                </div>
                <input
                  id="writing-width"
                  type="range"
                  min="600"
                  max="1100"
                  step="20"
                  value={settings.writingWidth}
                  onChange={(event) =>
                    onChange({ writingWidth: Number(event.target.value) })
                  }
                />
                <output>{settings.writingWidth} px</output>
              </div>
              <div className="setting">
                <div>
                  <label htmlFor="ribbon">Show ribbon</label>
                  <p>
                    A narrow bar at the left edge with buttons for common
                    commands. They are also in the command palette.
                  </p>
                </div>
                <input
                  id="ribbon"
                  className="switch"
                  type="checkbox"
                  role="switch"
                  checked={settings.ribbonOpen}
                  onChange={(event) =>
                    onChange({ ribbonOpen: event.target.checked })
                  }
                />
              </div>
            </>
          )}
          {section === "Editor" && (
            <>
              <div className="setting">
                <div>
                  <label htmlFor="auto-save">Save automatically</label>
                  <p>
                    Saves notes that already have a file shortly after you stop
                    typing, like Obsidian. A file changed by another app is
                    never overwritten.
                  </p>
                </div>
                <input
                  id="auto-save"
                  className="switch"
                  type="checkbox"
                  role="switch"
                  checked={settings.autoSave}
                  onChange={(event) =>
                    onChange({ autoSave: event.target.checked })
                  }
                />
              </div>
              <div className="setting">
                <div>
                  <label htmlFor="open-in-new-tab">
                    Open files in a new tab
                  </label>
                  <p>
                    Opens files from your file manager in the current window.
                    Turn off to open them in a new window instead.
                  </p>
                </div>
                <input
                  id="open-in-new-tab"
                  className="switch"
                  type="checkbox"
                  role="switch"
                  checked={settings.openInNewTab}
                  onChange={(event) =>
                    onChange({ openInNewTab: event.target.checked })
                  }
                />
              </div>
            </>
          )}
          {section === "Obsidian" && (
            <VaultSettings
              found={foundVaults}
              added={settings.addedVaults}
              onAdd={onAddVault}
              onChange={(addedVaults) => onChange({ addedVaults })}
            />
          )}
          {/* Leaving this section also ends the recording of a hotkey. */}
          {open && section === "Hotkeys" && (
            <HotkeySettings
              commands={commands}
              changes={settings.hotkeys}
              onChange={(hotkeys) => onChange({ hotkeys })}
              onRecording={onRecording}
            />
          )}
          {section === "About" && <About />}
        </section>
      </div>
      <button
        className="icon-button settings-close"
        aria-label="Close settings"
        onClick={onClose}
      >
        <Icon name="x" />
      </button>
    </dialog>
  );
}
