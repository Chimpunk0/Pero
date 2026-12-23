import type { RecoveryDraft } from "../types";
import { Icon } from "./Icon";

export function AppBanners({
  ready,
  busy,
  covered,
  offered,
  diskChanged,
  keptOver,
  error,
  onRestoreDrafts,
  onDiscardDrafts,
  onReload,
  onKeepMine,
  onSaveAs,
  onDismissError,
}: {
  ready: boolean;
  busy: boolean;
  covered: true | undefined;
  offered: RecoveryDraft[];
  diskChanged: boolean;
  keptOver: boolean;
  error: string | null;
  onRestoreDrafts: () => void;
  onDiscardDrafts: () => void;
  onReload: () => void;
  onKeepMine: () => void;
  onSaveAs: () => void;
  onDismissError: () => void;
}) {
  return (
    <>
      {offered.length > 0 && (
        <div className="banner" role="region" aria-label="Recover unsaved note">
          <span>
            Recover unsaved changes to{" "}
            <strong>{offered.map((draft) => draft.name).join(", ")}</strong>?
          </span>
          <button className="button primary" onClick={onRestoreDrafts}>
            Restore draft
          </button>
          <button className="button" onClick={onDiscardDrafts}>
            Discard draft
          </button>
        </div>
      )}
      {ready && diskChanged && (
        <div
          className="banner"
          role="region"
          aria-label="File changed on disk"
          inert={covered}
        >
          <span>
            This file changed or became unavailable on disk. Your text is safe.
          </span>
          <button className="button" disabled={busy} onClick={onReload}>
            Reload from disk
          </button>
          <button
            className="button primary"
            disabled={busy}
            onClick={onKeepMine}
          >
            Keep my changes
          </button>
        </div>
      )}
      {keptOver && (
        <div className="banner" role="status" inert={covered}>
          <span>
            Your changes are kept. Save to a different file to preserve both
            versions.
          </span>
          <button className="button primary" disabled={busy} onClick={onSaveAs}>
            Save my version as…
          </button>
        </div>
      )}
      {error && (
        <div className="banner error" role="alert" inert={covered}>
          <span>{error}</span>
          <button
            className="icon-button"
            aria-label="Dismiss error"
            onClick={onDismissError}
          >
            <Icon name="x" />
          </button>
        </div>
      )}
    </>
  );
}
