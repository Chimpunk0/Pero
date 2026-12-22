import { useEffect, useRef } from "react";
import type { UnsavedDecision, UnsavedQuestion } from "../hooks/useDocuments";

/** Asks what should happen to unsaved text. Escape always keeps it. */
export function UnsavedDialog({
  question,
  onAnswer,
}: {
  question: UnsavedQuestion;
  onAnswer: (decision: UnsavedDecision) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const answerRef = useRef(onAnswer);
  answerRef.current = onAnswer;

  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>("[data-default]")?.focus();
    function press(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        answerRef.current("cancel");
        return;
      }
      if (event.key !== "Tab") return;
      // Keep the focus inside until there is an answer.
      const buttons = ref.current!.querySelectorAll("button");
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", press);
    return () => {
      window.removeEventListener("keydown", press);
      // The workspace behind is reachable again only after this render.
      window.requestAnimationFrame(() => {
        if (before instanceof HTMLElement) before.focus();
      });
    };
  }, []);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={ref}
        className="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        aria-describedby="unsaved-description"
      >
        <h2 id="unsaved-title">
          {question.canSave ? "Save your changes?" : "Discard your changes?"}
        </h2>
        <p id="unsaved-description">
          <strong>{question.name}</strong> has changes that have not been saved.
          {question.canSave
            ? ` Save them before ${question.reason}?`
            : ` They will be lost by ${question.reason}.`}
        </p>
        <div className="dialog-actions">
          <button className="button" onClick={() => onAnswer("discard")}>
            Discard
          </button>
          <span className="spacer" />
          <button
            className="button"
            data-default
            onClick={() => onAnswer("cancel")}
          >
            Cancel
          </button>
          {question.canSave && (
            <button className="button primary" onClick={() => onAnswer("save")}>
              Save
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
