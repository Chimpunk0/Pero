import { useEffect, useRef } from "react";
import type { TrashQuestion } from "../hooks/useDocuments";

/** Confirms moving a single file to the system Trash. Escape always cancels. */
export function TrashDialog({
  question,
  onAnswer,
}: {
  question: TrashQuestion;
  onAnswer: (confirm: boolean) => void;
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
        answerRef.current(false);
        return;
      }
      if (event.key !== "Tab") return;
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
        aria-labelledby="trash-title"
        aria-describedby="trash-description"
      >
        <h2 id="trash-title">Move to Trash?</h2>
        <p id="trash-description">
          Move <strong>{question.name}</strong> to the Trash?
          {question.hasUnsaved && " Unsaved changes in this tab will be lost."}
          {question.isMarkdown &&
            " Links pointing to this note will not be updated."}
        </p>
        <div className="dialog-actions">
          <span className="spacer" />
          <button
            className="button"
            data-default
            onClick={() => onAnswer(false)}
          >
            Cancel
          </button>
          <button className="button danger" onClick={() => onAnswer(true)}>
            Move to Trash
          </button>
        </div>
      </section>
    </div>
  );
}
