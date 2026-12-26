import { memo } from "react";
import { shortFolder, withoutExtension } from "../lib/paths";
import type { KnownVault, RecentFile } from "../types";
import { Icon } from "./Icon";

/** The sidebar while no folder is open. */
export const StartPane = memo(function StartPane({
  vaults,
  recentFiles,
  loading,
  onChooseFolder,
  onOpenVault,
  onOpenFile,
}: {
  vaults: KnownVault[];
  recentFiles: RecentFile[];
  loading: boolean;
  onChooseFolder: () => void;
  onOpenVault: (path: string) => void;
  onOpenFile: (path: string, newTab: boolean) => void;
}) {
  return (
    <div className="start-pane">
      <button className="button wide" onClick={onChooseFolder}>
        {loading ? "Opening…" : "Open folder"}
      </button>
      {vaults.length > 0 && (
        <section>
          <h3>Your Obsidian vaults</h3>
          {vaults.map((vault) => (
            <button
              key={vault.path}
              className="start-row"
              title={vault.path}
              onClick={() => onOpenVault(vault.path)}
            >
              <Icon name="vault" size={16} />
              <span>{vault.name}</span>
            </button>
          ))}
        </section>
      )}
      {recentFiles.length > 0 && (
        <section>
          <h3>Recent notes</h3>
          {recentFiles.map((file) => (
            <button
              key={file.path}
              className="start-row"
              title={file.path}
              onClick={(event) =>
                onOpenFile(file.path, !(event.metaKey || event.ctrlKey))
              }
            >
              <Icon name="file-text" size={16} />
              <span>
                {withoutExtension(file.name)}
                <small>{shortFolder(file.path)}</small>
              </span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
});
