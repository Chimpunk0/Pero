import { baseName } from "../lib/paths";
import type { KnownVault } from "../types";
import { Icon } from "./Icon";

/** Shows which folders Pero treats as Obsidian vaults. */
export function VaultSettings({
  found,
  added,
  onAdd,
  onChange,
}: {
  found: KnownVault[];
  added: string[];
  onAdd: () => void;
  onChange: (added: string[]) => void;
}) {
  const isKnown = (path: string) => found.some((vault) => vault.path === path);
  return (
    <>
      <div className="setting">
        <div>
          <h3>Your vaults</h3>
          <p>
            Pero knows the vaults in Obsidian’s own list, and any folder that
            contains a hidden “.obsidian” folder. Add a vault here if it is
            missing. Pero never changes Obsidian’s settings.
          </p>
        </div>
        <button className="button" onClick={onAdd}>
          Add vault…
        </button>
      </div>
      <ul className="vault-list" aria-label="Vaults">
        {found.map(({ path, name }) => (
          <li key={path}>
            <Icon name="vault" size={16} />
            <span>
              {name}
              <small title={path}>{path}</small>
            </span>
            <small>Found automatically</small>
          </li>
        ))}
        {added
          .filter((path) => !isKnown(path))
          .map((path) => (
            <li key={path}>
              <Icon name="vault" size={16} />
              <span>
                {baseName(path)}
                <small title={path}>{path}</small>
                <small>
                  Not in Obsidian’s list. To open its notes there, choose “Open
                  folder as vault” in Obsidian once.
                </small>
              </span>
              <button
                className="icon-button"
                aria-label={`Remove ${baseName(path)} from this list`}
                title="Remove from this list. The folder itself stays."
                onClick={() =>
                  onChange(added.filter((other) => other !== path))
                }
              >
                <Icon name="x" size={16} />
              </button>
            </li>
          ))}
      </ul>
      {found.length + added.length === 0 && (
        <p className="pane-empty">No vaults yet.</p>
      )}
    </>
  );
}
