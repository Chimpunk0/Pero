import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getErrorMessage } from "../lib/errors";
import { collectLocalImageTargets } from "../lib/pdfSettings";
import {
  installTypst,
  isTauri,
  pdfExtractImages,
  pdfStop,
  pdfUpdate,
  typstStatus,
} from "../lib/platform";
import type {
  PdfPagesEvent,
  PdfPaper,
  PdfStyle,
  TypstInstallProgress,
  TypstStatus,
} from "../types";

export interface UsePdfPagesResult {
  status: TypstStatus | null;
  statusError: string | null;
  checking: boolean;
  installing: boolean;
  installProgress: TypstInstallProgress | null;
  installError: string | null;
  pageCount: number;
  revision: number;
  compiling: boolean;
  compileError: string | null;
  warning: string | null;
  install: () => void;
}

let nextSessionCounter = 0;

function makeSessionId(): string {
  nextSessionCounter += 1;
  return `pdf-${Date.now()}-${nextSessionCounter}`;
}

export function usePdfPages({
  active,
  content,
  fallbackTitle,
  pdfStyle,
  pdfPaper,
  templateRef,
  resolveImagePath,
}: {
  active: boolean;
  content: string;
  fallbackTitle: string;
  pdfStyle: PdfStyle;
  pdfPaper: PdfPaper;
  templateRef: string | null;
  resolveImagePath?: (source: string) => string | null;
}): UsePdfPagesResult {
  const [status, setStatus] = useState<TypstStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installProgress, setInstallProgress] =
    useState<TypstInstallProgress | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [revision, setRevision] = useState(0);
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);

  const sessionIdRef = useRef<string>(makeSessionId());
  const updateSeqRef = useRef(0);

  // Check whether Typst is available when entering Pages mode.
  useEffect(() => {
    if (!active || !isTauri()) return;
    let alive = true;
    setChecking(true);
    setStatusError(null);
    void typstStatus()
      .then((next) => {
        if (alive) setStatus(next);
      })
      .catch((cause) => {
        if (alive) setStatusError(getErrorMessage(cause));
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [active]);

  // Own one session ID per active Pages view, listen strictly to this window's
  // events, and stop that exact session on exit/unmount.
  useEffect(() => {
    if (!active || !isTauri()) return;
    const sessionId = makeSessionId();
    sessionIdRef.current = sessionId;
    const currentWindow = getCurrentWindow();
    const myLabel = currentWindow.label;

    const stopPages = currentWindow.listen<PdfPagesEvent>(
      "pdf-pages",
      ({ payload }) => {
        if (payload.windowLabel !== myLabel || payload.sessionId !== sessionId)
          return;
        setCompiling(false);
        setPageCount(payload.pageCount);
        setRevision(payload.revision);
        setCompileError(payload.error);
        setWarning(payload.warning);
      },
    );
    const stopProgress = currentWindow.listen<TypstInstallProgress>(
      "typst-install-progress",
      ({ payload }) => {
        if (payload.windowLabel && payload.windowLabel !== myLabel) return;
        setInstallProgress(payload);
      },
    );
    return () => {
      updateSeqRef.current += 1;
      void stopPages.then((unlisten) => unlisten());
      void stopProgress.then((unlisten) => unlisten());
      void pdfStop(sessionId).catch(() => undefined);
    };
  }, [active]);

  // Send debounced, sequence-numbered document updates to the Typst watcher.
  useEffect(() => {
    if (!active || !isTauri() || !status?.available) return;
    const sessionId = sessionIdRef.current;
    const seq = ++updateSeqRef.current;

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const targets = await pdfExtractImages(content).catch(() =>
            collectLocalImageTargets(content),
          );
          if (seq !== updateSeqRef.current) return;
          const resolvedImages: Record<string, string | null> = {};
          for (const target of targets) {
            resolvedImages[target] = resolveImagePath
              ? resolveImagePath(target)
              : null;
          }
          const templatePath = templateRef
            ? (resolveImagePath?.(templateRef) ?? templateRef)
            : null;

          setCompiling(true);
          const response = await pdfUpdate({
            sessionId,
            seq,
            markdown: content,
            fallbackTitle,
            defaults: { style: pdfStyle, paper: pdfPaper },
            resolvedImages,
            templatePath,
          });
          if (seq !== updateSeqRef.current || !response) return;

          if (response.missingTargets.length > 0 && resolveImagePath) {
            let added = false;
            for (const target of response.missingTargets) {
              if (!(target in resolvedImages)) {
                resolvedImages[target] = resolveImagePath(target);
                added = true;
              }
            }
            if (added) {
              const retrySeq = ++updateSeqRef.current;
              await pdfUpdate({
                sessionId,
                seq: retrySeq,
                markdown: content,
                fallbackTitle,
                defaults: { style: pdfStyle, paper: pdfPaper },
                resolvedImages,
                templatePath,
              });
            }
          }
        } catch (cause) {
          if (seq !== updateSeqRef.current) return;
          setCompiling(false);
          setCompileError(getErrorMessage(cause));
        }
      })();
    }, 200);

    return () => {
      window.clearTimeout(timer);
      updateSeqRef.current += 1;
    };
  }, [
    active,
    status?.available,
    content,
    fallbackTitle,
    pdfStyle,
    pdfPaper,
    templateRef,
    resolveImagePath,
  ]);

  const install = useCallback(() => {
    if (installing || !isTauri()) return;
    setInstalling(true);
    setInstallError(null);
    setStatusError(null);
    setInstallProgress({ phase: "downloading", downloaded: 0, total: null });
    void installTypst()
      .then((next) => {
        setStatus(next);
      })
      .catch((cause) => {
        setInstallError(getErrorMessage(cause));
      })
      .finally(() => {
        setInstalling(false);
      });
  }, [installing]);

  return {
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
  };
}
