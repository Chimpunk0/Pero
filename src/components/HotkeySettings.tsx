import { useEffect, useRef, useState } from "react";
import { fuzzyMatch } from "../lib/fuzzy";
import {
  commandUsing,
  DEFAULT_HOTKEYS,
  describeHotkey,
  hotkeyFrom,
  hotkeysWith,
  problemWith,
  type CommandId,
  type Hotkeys,
} from "../lib/shortcuts";
import { Icon } from "./Icon";

export interface NamedCommand {
  id: CommandId;
  name: string;
}

/** Lists every command. Pressing a hotkey's button records a new one. */
export function HotkeySettings({
  commands,
  changes,
  onChange,
  onRecording,
}: {
  commands: NamedCommand[];
  /** Only the hotkeys that differ from the standard ones. */
  changes: Hotkeys;
  onChange: (changes: Hotkeys) => void;
  onRecording: (recording: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<CommandId | null>(null);
  // A pressed hotkey that could not be used right away.
  const [refused, setRefused] = useState<{
    id: CommandId;
    hotkey: string;
    message: string;
    usedBy?: CommandId;
  } | null>(null);
  const hotkeys = hotkeysWith(changes);
  const nameOf = (id: CommandId) =>
    commands.find((command) => command.id === id)?.name ?? id;

  function assign(id: CommandId, hotkey: string, insteadOf?: CommandId) {
    const next = { ...changes, [id]: hotkey };
    if (insteadOf) next[insteadOf] = "";
    // Store differences only, so better defaults can still arrive later.
    for (const key of Object.keys(next) as CommandId[])
      if (next[key] === (DEFAULT_HOTKEYS[key] ?? "")) delete next[key];
    onChange(next);
    setRefused(null);
  }

  /** Uses the hotkey, or explains why that is not possible. */
  function propose(id: CommandId, hotkey: string) {
    if (!hotkey) return assign(id, "");
    const usedBy = commandUsing(hotkey, hotkeys) ?? undefined;
    const problem = problemWith(hotkey);
    if (problem) setRefused({ id, hotkey, message: problem });
    else if (usedBy && usedBy !== id)
      setRefused({
        id,
        hotkey,
        usedBy,
        message: `${describeHotkey(hotkey)} is used by “${nameOf(usedBy)}”.`,
      });
    else assign(id, hotkey);
  }
  const proposeRef = useRef(propose);
  proposeRef.current = propose;

  useEffect(() => {
    if (!recording) return;
    onRecording(true);
    const press = (event: KeyboardEvent) => {
      // Nothing else may react, not even Escape closing the settings.
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }
      const hotkey = hotkeyFrom(event);
      if (!hotkey) return;
      setRecording(null);
      proposeRef.current(recording, hotkey);
    };
    const stop = () => setRecording(null);
    window.addEventListener("keydown", press, { capture: true });
    window.addEventListener("pointerdown", stop, { capture: true });
    window.addEventListener("blur", stop);
    return () => {
      onRecording(false);
      window.removeEventListener("keydown", press, { capture: true });
      window.removeEventListener("pointerdown", stop, { capture: true });
      window.removeEventListener("blur", stop);
    };
  }, [recording, onRecording]);

  const shown = commands.filter(
    ({ id, name }) =>
      fuzzyMatch(query, name) ||
      (hotkeys[id] && describeHotkey(hotkeys[id]) === query.toUpperCase()),
  );

  return (
    <>
      <input
        type="search"
        aria-label="Filter hotkeys"
        placeholder="Filter…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <ul className="hotkeys">
        {shown.map(({ id, name }) => {
          const hotkey = hotkeys[id];
          const label = hotkey ? describeHotkey(hotkey) : "None";
          return (
            <li key={id}>
              <span>{name}</span>
              {id in changes && (
                <button
                  className="icon-button"
                  aria-label={`Restore the standard hotkey for ${name}`}
                  title="Restore the standard hotkey"
                  onClick={() => propose(id, DEFAULT_HOTKEYS[id] ?? "")}
                >
                  <Icon name="rotate-ccw" size={14} />
                </button>
              )}
              {hotkey && (
                <button
                  className="icon-button"
                  aria-label={`Remove the hotkey for ${name}`}
                  title="Remove the hotkey"
                  onClick={() => assign(id, "")}
                >
                  <Icon name="x" size={14} />
                </button>
              )}
              <button
                className="hotkey"
                aria-label={`Change the hotkey for ${name}, now ${label}`}
                title="Press to change"
                aria-pressed={recording === id}
                onClick={() => {
                  setRefused(null);
                  setRecording(id);
                }}
              >
                {recording === id ? "Press keys…" : label}
              </button>
              {refused?.id === id && (
                <p role="alert">
                  {refused.message}
                  {refused.usedBy && (
                    <button
                      className="button"
                      onClick={() => assign(id, refused.hotkey, refused.usedBy)}
                    >
                      Use it here instead
                    </button>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {shown.length === 0 && <p className="pane-empty">Nothing found.</p>}
      {Object.keys(changes).length > 0 && (
        <button className="button" onClick={() => onChange({})}>
          Restore all standard hotkeys
        </button>
      )}
    </>
  );
}
