import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { usePdfPages } from "../hooks/usePdfPages";
import type { NoteContext } from "../lib/noteContext";
import { baseName } from "../lib/paths";
import {
  computePropertyEdit,
  defaultFontSizeFor,
  formatFontSizePt,
  MAX_PDF_FONT_SIZE,
  MIN_PDF_FONT_SIZE,
  paperLabel,
  PDF_MARGINS,
  PDF_PAPERS,
  PDF_SPACINGS,
  PDF_STYLES,
  readPdfSettings,
  styleLabel,
} from "../lib/pdfSettings";
import { isTauri, readPdfPage } from "../lib/platform";
import type { PdfPaper, PdfStyle } from "../types";
import { Icon } from "./Icon";
import { menuBelow } from "./Menu";

interface PdfPaneProps {
  active: boolean;
  content: string;
  title: string;
  pdfStyle: PdfStyle;
  pdfPaper: PdfPaper;
  context: NoteContext;
  onApplyChange: (change: { from: number; to: number; insert: string }) => void;
  onExportPdf: () => void;
  onInsertPageBreak: () => void;
  onCreateTemplate?: (onSelected: (templateValue: string) => void) => void;
  onChooseTemplate?: (onSelected: (templateValue: string) => void) => void;
  onEditTemplate?: (templateValue: string) => void;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One rendered Typst SVG page. Loads lazily when near the viewport and swaps
 * blob URLs only after `img.decode()` finishes so scrolling never jumps.
 */
const PdfPageCard = memo(function PdfPageCard({
  pageNumber,
  revision,
  paper,
  visible,
  registerElement,
}: {
  pageNumber: number;
  revision: number;
  paper: PdfPaper;
  visible: boolean;
  registerElement: (page: number, el: HTMLDivElement | null) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const currentUrlRef = useRef<string | null>(null);
  const loadedRevisionRef = useRef<number>(-1);

  useEffect(() => {
    if (!visible || revision === 0) return;
    if (loadedRevisionRef.current === revision && currentUrlRef.current) return;

    let cancelled = false;
    void readPdfPage(pageNumber)
      .then(async (buffer) => {
        if (cancelled) return;
        const blob = new Blob([buffer], { type: "image/svg+xml" });
        const nextUrl = URL.createObjectURL(blob);
        // Decode before swapping so a half-written or slow frame never flickers.
        const probe = new Image();
        probe.src = nextUrl;
        try {
          await probe.decode();
        } catch {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        if (cancelled) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        const previous = currentUrlRef.current;
        currentUrlRef.current = nextUrl;
        loadedRevisionRef.current = revision;
        setUrl(nextUrl);
        if (previous) URL.revokeObjectURL(previous);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [pageNumber, revision, visible]);

  // Release blob URLs for far-off pages to keep memory small on large documents.
  useEffect(() => {
    if (!visible && currentUrlRef.current) {
      URL.revokeObjectURL(currentUrlRef.current);
      currentUrlRef.current = null;
      loadedRevisionRef.current = -1;
      setUrl(null);
    }
  }, [visible]);

  useEffect(() => {
    return () => {
      if (currentUrlRef.current) {
        URL.revokeObjectURL(currentUrlRef.current);
        currentUrlRef.current = null;
      }
    };
  }, []);

  const refCallback = useCallback(
    (el: HTMLDivElement | null) => registerElement(pageNumber, el),
    [pageNumber, registerElement],
  );

  return (
    <div
      ref={refCallback}
      className={`pdf-page paper-${paper}`}
      data-page={pageNumber}
    >
      {url ? (
        <img
          src={url}
          alt={`Page ${pageNumber}`}
          draggable={false}
          className="pdf-page-image"
        />
      ) : (
        <span className="pdf-page-placeholder">{pageNumber}</span>
      )}
    </div>
  );
});

export const PdfPane = memo(function PdfPane({
  active,
  content,
  title,
  pdfStyle,
  pdfPaper,
  context,
  onApplyChange,
  onExportPdf,
  onInsertPageBreak,
  onCreateTemplate,
  onChooseTemplate,
  onEditTemplate,
}: PdfPaneProps) {
  const settings = useMemo(
    () => readPdfSettings(content, { pdfStyle, pdfPaper }),
    [content, pdfStyle, pdfPaper],
  );

  const {
    status,
    statusError,
    checking,
    installing,
    installProgress,
    installError,
    pageCount,
    revision,
    compiling,
    compileError,
    warning,
    install,
  } = usePdfPages({
    active,
    content,
    fallbackTitle: title,
    pdfStyle,
    pdfPaper,
    templateRef: settings.template,
    resolveImagePath: context.resolveImagePath,
  });

  const canvasRef = useRef<HTMLDivElement>(null);
  const pageNodesRef: MutableRefObject<Map<number, HTMLDivElement>> = useRef(
    new Map(),
  );
  const [visiblePages, setVisiblePages] = useState<ReadonlySet<number>>(
    () => new Set([1, 2, 3]),
  );
  const [currentPage, setCurrentPage] = useState(1);

  const registerElement = useCallback(
    (page: number, el: HTMLDivElement | null) => {
      if (el) pageNodesRef.current.set(page, el);
      else pageNodesRef.current.delete(page);
    },
    [],
  );

  // Track which pages are near the viewport for lazy SVG loading.
  // Keep already-visible pages intact when pageCount changes so nothing flashes.
  useEffect(() => {
    const root = canvasRef.current;
    if (!root || pageCount === 0) return;

    setVisiblePages((prev) => {
      const next = new Set<number>();
      for (const page of prev) {
        if (page <= pageCount) next.add(page);
      }
      if (next.size === 0) {
        for (let i = 1; i <= Math.min(pageCount, 3); i += 1) next.add(i);
      }
      return next;
    });

    if (typeof IntersectionObserver === "undefined") {
      const all = new Set<number>();
      for (let i = 1; i <= pageCount; i += 1) all.add(i);
      setVisiblePages(all);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const page = Number(
              (entry.target as HTMLElement).dataset.page ?? "0",
            );
            if (!page) continue;
            if (entry.isIntersecting) {
              if (!next.has(page)) {
                next.add(page);
                changed = true;
              }
            } else if (next.has(page)) {
              next.delete(page);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: "900px 0px" },
    );

    for (const el of pageNodesRef.current.values()) observer.observe(el);
    return () => observer.disconnect();
  }, [pageCount]);

  // Update the "current / total" indicator as the user scrolls.
  const onScroll = useCallback(() => {
    const root = canvasRef.current;
    if (!root || pageCount === 0) return;
    const mid = root.scrollTop + root.clientHeight * 0.35;
    let best = 1;
    for (let page = 1; page <= pageCount; page += 1) {
      const el = pageNodesRef.current.get(page);
      if (!el) continue;
      if (el.offsetTop <= mid) best = page;
      else break;
    }
    setCurrentPage(best);
  }, [pageCount]);

  useEffect(() => {
    if (currentPage > pageCount && pageCount > 0) setCurrentPage(pageCount);
  }, [currentPage, pageCount]);

  const setProperty = (key: string, value: string | null) => {
    const edit = computePropertyEdit(content, key, value);
    if (edit) onApplyChange(edit);
  };

  const stepFontSize = (delta: number) => {
    if (!settings.editable) return;
    const next =
      Math.round(
        Math.min(
          MAX_PDF_FONT_SIZE,
          Math.max(MIN_PDF_FONT_SIZE, settings.fontSize + delta),
        ) * 2,
      ) / 2;
    const styleDefault = defaultFontSizeFor(settings.style);
    setProperty(
      "pdf-font-size",
      Math.abs(next - styleDefault) < 0.01 ? null : formatFontSizePt(next),
    );
  };

  const openOptionsMenu = (button: HTMLElement) => {
    const disabled = !settings.editable;
    const templateName = settings.template ? baseName(settings.template) : null;
    context.openMenu(
      menuBelow(button, {
        label: "Page layout options",
        items: [
          ...PDF_STYLES.map(([value, label]) => ({
            label: `Style: ${label}`,
            checked: settings.style === value,
            disabled,
            onSelect: () => setProperty("pdf-style", value),
          })),
          "separator",
          ...PDF_PAPERS.map(([value, label]) => ({
            label: `Paper: ${label}`,
            checked: settings.paper === value,
            disabled,
            onSelect: () => setProperty("pdf-paper", value),
          })),
          "separator",
          ...PDF_MARGINS.map(([value, label]) => ({
            label: `Margins: ${label}`,
            checked: settings.margins === value,
            disabled,
            onSelect: () =>
              setProperty("pdf-margins", value === "normal" ? null : value),
          })),
          "separator",
          ...PDF_SPACINGS.map(([value, label]) => ({
            label: `Spacing: ${label}`,
            checked: settings.spacing === value,
            disabled,
            onSelect: () =>
              setProperty("pdf-spacing", value === "normal" ? null : value),
          })),
          "separator",
          {
            label: "Table of contents",
            checked: settings.toc,
            disabled,
            onSelect: () =>
              setProperty("pdf-toc", settings.toc ? null : "true"),
          },
          {
            label: "Number headings",
            checked: settings.numbering,
            disabled,
            onSelect: () =>
              setProperty("pdf-numbering", settings.numbering ? null : "true"),
          },
          {
            label: "Cover page",
            checked: settings.cover,
            disabled,
            onSelect: () =>
              setProperty("pdf-cover", settings.cover ? null : "true"),
          },
          ...(isTauri()
            ? [
                "separator" as const,
                ...(templateName && onEditTemplate
                  ? [
                      {
                        label: `Edit template (${templateName})`,
                        icon: "pencil" as const,
                        onSelect: () => onEditTemplate(settings.template!),
                      },
                      {
                        label: "Remove custom template",
                        disabled,
                        onSelect: () => setProperty("pdf-template", null),
                      },
                    ]
                  : []),
                ...(onCreateTemplate
                  ? [
                      {
                        label: "Create Typst template (.typ)…",
                        icon: "file-text" as const,
                        disabled,
                        onSelect: () =>
                          onCreateTemplate((value) =>
                            setProperty("pdf-template", value),
                          ),
                      },
                    ]
                  : []),
                ...(onChooseTemplate
                  ? [
                      {
                        label: "Use existing template (.typ)…",
                        icon: "folder-open" as const,
                        disabled,
                        onSelect: () =>
                          onChooseTemplate((value) =>
                            setProperty("pdf-template", value),
                          ),
                      },
                    ]
                  : []),
              ]
            : []),
          "separator",
          {
            label: "Insert page break",
            onSelect: onInsertPageBreak,
          },
        ],
      }),
    );
  };

  const tauri = isTauri();
  const statusNote = compileError ?? warning;

  return (
    <section className="pdf-pane" aria-label="PDF page preview">
      <div className="pdf-toolbar">
        <button
          className="pdf-options-button"
          aria-haspopup="menu"
          title={
            settings.editable
              ? "Document layout options (stored in note properties)"
              : "This note has complex YAML properties; edit pdf-* keys directly"
          }
          onClick={(event) => openOptionsMenu(event.currentTarget)}
        >
          <span>
            {styleLabel(settings.style)} · {paperLabel(settings.paper)}
            {settings.template ? " · Custom" : ""}
          </span>
          <Icon name="chevron-down" size={14} />
        </button>

        <div
          className="pdf-font-stepper"
          role="group"
          aria-label="PDF font size"
        >
          <button
            className="pdf-step-button"
            aria-label="Decrease PDF font size"
            title="Decrease PDF font size"
            disabled={
              !settings.editable || settings.fontSize <= MIN_PDF_FONT_SIZE
            }
            onClick={() => stepFontSize(-0.5)}
          >
            <Icon name="minus" size={12} />
          </button>
          <button
            className="pdf-font-value"
            title={
              settings.hasCustomFontSize
                ? "Click to reset font size to style default"
                : "PDF body font size"
            }
            disabled={!settings.editable || !settings.hasCustomFontSize}
            onClick={() => setProperty("pdf-font-size", null)}
          >
            {formatFontSizePt(settings.fontSize)}
          </button>
          <button
            className="pdf-step-button"
            aria-label="Increase PDF font size"
            title="Increase PDF font size"
            disabled={
              !settings.editable || settings.fontSize >= MAX_PDF_FONT_SIZE
            }
            onClick={() => stepFontSize(0.5)}
          >
            <Icon name="plus" size={12} />
          </button>
        </div>

        <div className="pdf-toolbar-status">
          {pageCount > 0 && (
            <span className="pdf-page-counter">
              {currentPage} / {pageCount}
            </span>
          )}
          {compiling && (
            <span
              className="pdf-compiling-dot"
              title="Updating pages…"
              aria-label="Updating pages"
            />
          )}
          {statusNote && (
            <span
              className={`pdf-status-note${compileError ? " is-error" : ""}`}
              title={statusNote}
            >
              {statusNote}
            </span>
          )}
        </div>

        <button
          className="button primary pdf-export-button"
          disabled={!tauri || !status?.available}
          onClick={onExportPdf}
        >
          <Icon name="file-down" size={14} />
          Export
        </button>
      </div>

      {!tauri ? (
        <div className="pdf-empty">
          <p>Live PDF pages and export are available in the desktop app.</p>
        </div>
      ) : statusError ? (
        <div className="pdf-empty">
          <div className="pdf-install-card">
            <h3>Could not check Typst</h3>
            <p className="pdf-install-error">{statusError}</p>
          </div>
        </div>
      ) : checking && !status ? (
        <div className="pdf-empty">
          <p>Checking for Typst…</p>
        </div>
      ) : status && !status.available ? (
        <div className="pdf-empty">
          <div className="pdf-install-card">
            <h3>Typeset PDF preview</h3>
            <p>
              Pero uses the official Typst engine to render crisp,
              print-accurate pages offline.
            </p>
            {installError && (
              <p className="pdf-install-error">{installError}</p>
            )}
            {installing ? (
              <div className="pdf-install-progress">
                <p>
                  {installProgress?.phase === "verifying"
                    ? "Verifying and unpacking Typst…"
                    : installProgress?.total
                      ? `Downloading Typst… ${formatMegabytes(installProgress.downloaded)} / ${formatMegabytes(installProgress.total)}`
                      : "Downloading Typst…"}
                </p>
                <div className="pdf-progress-track">
                  <div
                    className="pdf-progress-fill"
                    style={{
                      width:
                        installProgress?.phase === "verifying"
                          ? "100%"
                          : installProgress?.total
                            ? `${Math.min(100, Math.round((installProgress.downloaded / installProgress.total) * 100))}%`
                            : "25%",
                    }}
                  />
                </div>
              </div>
            ) : status.downloadSupported ? (
              <button className="button primary" onClick={install}>
                Install Typst (~{status.downloadSizeMb} MB)
              </button>
            ) : (
              <p className="pdf-install-hint">
                Install <code>typst</code> 0.15 or newer on your system PATH and
                reopen Pages view.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div ref={canvasRef} className="pdf-canvas" onScroll={onScroll}>
          {pageCount === 0 && compileError ? (
            <div className="pdf-empty">
              <div className="pdf-install-card">
                <h3>Could not render pages</h3>
                <p className="pdf-install-error">{compileError}</p>
              </div>
            </div>
          ) : pageCount === 0 ? (
            <div className="pdf-empty">
              <p>Rendering pages…</p>
            </div>
          ) : (
            Array.from({ length: pageCount }, (_, index) => {
              const pageNumber = index + 1;
              return (
                <PdfPageCard
                  key={pageNumber}
                  pageNumber={pageNumber}
                  revision={revision}
                  paper={settings.paper}
                  visible={visiblePages.has(pageNumber)}
                  registerElement={registerElement}
                />
              );
            })
          )}
        </div>
      )}
    </section>
  );
});
