import { memo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { PDF_PAPERS, PDF_STYLES } from "../lib/pdfSettings";
import type {
  KnownVault,
  Preferences,
  TabCycling,
  ThemePreference,
} from "../types";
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
  | "tabCycling"
  | "pdfStyle"
  | "pdfPaper"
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

const TAB_CYCLINGS: [TabCycling, string][] = [
  ["recent", "Recent"],
  ["order", "Tab order"],
];

function SwitchSetting({
  id,
  label,
  description,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="setting">
      <div>
        <label htmlFor={id}>{label}</label>
        <p>{description}</p>
      </div>
      <input
        id={id}
        className="switch"
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
    </div>
  );
}

function RangeSetting({
  id,
  label,
  description,
  min,
  max,
  step,
  value,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="setting">
      <div>
        <label htmlFor={id}>{label}</label>
        <p>{description}</p>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <output>{value} px</output>
    </div>
  );
}

export const SettingsDialog = memo(function SettingsDialog({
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
  const navRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<SettingsSection>(initialSection);

  useEffect(() => {
    if (open) {
      setSection(initialSection);
      ref.current?.showModal();
    }
    // Closing also returns the focus to where it was before.
    else if (ref.current?.open) ref.current.close();
  }, [open, initialSection]);

  function moveSection(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next =
      event.key === "ArrowDown"
        ? (index + 1) % SECTIONS.length
        : event.key === "ArrowUp"
          ? (index - 1 + SECTIONS.length) % SECTIONS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? SECTIONS.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    setSection(SECTIONS[next]);
    navRef.current
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [next]?.focus();
  }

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
      {open && (
        <>
          <div className="settings-layout">
            <div
              ref={navRef}
              className="settings-nav"
              role="tablist"
              aria-label="Settings"
              aria-orientation="vertical"
            >
              <h2>Settings</h2>
              {SECTIONS.map((name, index) => (
                <button
                  key={name}
                  role="tab"
                  aria-selected={section === name}
                  tabIndex={section === name ? 0 : -1}
                  onKeyDown={(event) => moveSection(event, index)}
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
                    <SwitchSetting
                      id="transparency"
                      label="Transparent sidebars"
                      description="Lets the blurred background shine through."
                      checked={settings.transparency}
                      onChange={(transparency) => onChange({ transparency })}
                    />
                  )}
                  <RangeSetting
                    id="font-size"
                    label="Text size"
                    description="Used while writing and reading."
                    min={12}
                    max={24}
                    value={settings.fontSize}
                    onChange={(fontSize) => onChange({ fontSize })}
                  />
                  <RangeSetting
                    id="writing-width"
                    label="Writing width"
                    description="Shorter lines are easier to read."
                    min={600}
                    max={1100}
                    step={20}
                    value={settings.writingWidth}
                    onChange={(writingWidth) => onChange({ writingWidth })}
                  />
                  <SwitchSetting
                    id="ribbon"
                    label="Show ribbon"
                    description="A narrow bar at the left edge with buttons for common commands. They are also in the command palette."
                    checked={settings.ribbonOpen}
                    onChange={(ribbonOpen) => onChange({ ribbonOpen })}
                  />
                </>
              )}
              {section === "Editor" && (
                <>
                  <SwitchSetting
                    id="auto-save"
                    label="Save automatically"
                    description="Saves notes that already have a file shortly after you stop typing, like Obsidian. A file changed by another app is never overwritten."
                    checked={settings.autoSave}
                    onChange={(autoSave) => onChange({ autoSave })}
                  />
                  <SwitchSetting
                    id="open-in-new-tab"
                    label="Open external files in a new tab"
                    description="Opens files from your file manager in the current window. Turn off to open them in a new window instead."
                    checked={settings.openInNewTab}
                    onChange={(openInNewTab) => onChange({ openInNewTab })}
                  />
                  <div className="setting">
                    <div>
                      <h3>Tab cycling</h3>
                      <p>
                        Recent shows a popup ordered by your most recently used
                        tabs. Tab order steps through tabs left to right.
                      </p>
                    </div>
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Tab cycling"
                    >
                      {TAB_CYCLINGS.map(([value, name]) => (
                        <button
                          key={value}
                          aria-pressed={settings.tabCycling === value}
                          onClick={() => onChange({ tabCycling: value })}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="setting">
                    <div>
                      <h3>Default PDF style</h3>
                      <p>
                        Used in Pages view and PDF export unless overridden in a
                        note’s properties.
                      </p>
                    </div>
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Default PDF style"
                    >
                      {PDF_STYLES.map(([value, name]) => (
                        <button
                          key={value}
                          aria-pressed={settings.pdfStyle === value}
                          onClick={() => onChange({ pdfStyle: value })}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="setting">
                    <div>
                      <h3>Default PDF paper</h3>
                      <p>Page size used when previewing or exporting PDFs.</p>
                    </div>
                    <div
                      className="segmented"
                      role="group"
                      aria-label="Default PDF paper"
                    >
                      {PDF_PAPERS.map(([value, name]) => (
                        <button
                          key={value}
                          aria-pressed={settings.pdfPaper === value}
                          onClick={() => onChange({ pdfPaper: value })}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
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
              {section === "Hotkeys" && (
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
        </>
      )}
    </dialog>
  );
});
