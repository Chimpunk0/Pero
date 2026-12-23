import { EditorView } from "@codemirror/view";
import { noteContext } from "../lib/noteContext";
import { followLink, linkAt } from "../lib/noteLinks";
import { liveBlocks } from "./liveBlocks";
import { liveInline } from "./liveInline";
import { tableEditing } from "./tableCommands";

// Live mode shows formatted text and keeps the Markdown out of sight. It only
// changes the view: the document, clipboard, and saved file always contain
// the original Markdown. The work is split in two:
//
// - liveBlocks.ts draws whole blocks, such as tables, in the entire note.
// - liveInline.ts formats the text inside of lines, but only on the screen.

// A click on formatted link text follows it, as in Obsidian. While the link's
// Markdown is visible, a click only moves the cursor unless ⌘/Ctrl is held.
function followsLink(event: MouseEvent): boolean {
  const link = event.button === 0 ? linkAt(event) : null;
  return (
    link !== null &&
    (event.metaKey || event.ctrlKey || link.hasAttribute("data-rendered"))
  );
}

const linkClicks = EditorView.domEventHandlers({
  // Keep the cursor where it is, otherwise the link turns back into text
  // between pressing and releasing the button.
  mousedown: (event) => followsLink(event),
  click: (event, view) =>
    followsLink(event) && followLink(event, view.state.facet(noteContext)),
});

export const livePreviewExtension = [
  tableEditing,
  linkClicks,
  liveBlocks,
  liveInline,
  EditorView.editorAttributes.of({ class: "cm-live-preview" }),
];
