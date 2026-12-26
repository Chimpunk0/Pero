import { useEffect, useRef, useState } from "react";
import { getErrorMessage } from "../lib/errors";
import { baseName, folderOf, withoutExtension } from "../lib/paths";
import { searchVault } from "../lib/platform";
import type { SearchHit, Vault } from "../types";

const SEARCH_DELAY = 200;

function Highlighted({ text, query }: { text: string; query: string }) {
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return text;
  // Splitting with a group keeps the matches at every second position.
  return text
    .split(new RegExp(`(${escaped})`, "giu"))
    .map((part, index) =>
      index % 2 === 1 ? <mark key={index}>{part}</mark> : part,
    );
}

export function SearchPane({
  vault,
  query,
  onQueryChange,
  focusRequest,
  onOpen,
}: {
  vault: Vault;
  query: string;
  onQueryChange: (query: string) => void;
  /** Changes whenever the search field should receive the focus. */
  focusRequest: number;
  onOpen: (path: string, line: number, match: string, newTab: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest]);

  useEffect(() => {
    if (!query.trim()) {
      setHits([]);
      setSearched("");
      setError(null);
      return;
    }
    // A slow answer to an older question must not replace a newer one.
    let current = true;
    const timer = window.setTimeout(() => {
      searchVault(vault.root, query)
        .then((found) => {
          if (!current) return;
          setHits(found);
          setSearched(query);
          setError(null);
        })
        .catch((cause) => {
          if (current) setError(getErrorMessage(cause));
        });
    }, SEARCH_DELAY);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, vault]);

  const count = hits.reduce((sum, hit) => sum + hit.matches.length, 0);

  return (
    <>
      <div className="search-field">
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="Search…"
          aria-label="Search in all notes"
          spellCheck={false}
          onChange={(event) => onQueryChange(event.target.value)}
        />
      </div>
      <div className="search-results">
        {error && <p className="pane-empty">{error}</p>}
        {!error && searched && (
          <p className="search-count" role="status">
            {count === 0
              ? "No matches found."
              : `${count} ${count === 1 ? "result" : "results"} in ${hits.length} ${hits.length === 1 ? "note" : "notes"}`}
          </p>
        )}
        {hits.map((hit) => (
          <section key={hit.path} className="search-hit">
            <h3 title={hit.relative}>
              {withoutExtension(baseName(hit.relative))}
              <small>{folderOf(hit.relative)}</small>
            </h3>
            {hit.matches.map((match) => (
              <button
                key={match.line}
                onClick={(event) =>
                  onOpen(
                    hit.path,
                    match.line,
                    searched.trim(),
                    !(event.metaKey || event.ctrlKey),
                  )
                }
              >
                <Highlighted text={match.text} query={searched} />
              </button>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
