import type { NoteContext } from "./noteContext";

const LINKS = "[data-live-href], [data-link], [data-tag], a[href]";

/** The link around the clicked element, if there is one. */
export function linkAt(event: Event): HTMLElement | null {
  return event.target instanceof Element
    ? event.target.closest<HTMLElement>(LINKS)
    : null;
}

/** Opens whatever a rendered link points to: a note, a tag, or a website. */
export function followLink(event: Event, context: NoteContext): boolean {
  const link = linkAt(event);
  if (!link) return false;
  event.preventDefault();
  event.stopPropagation();
  const { link: note, tag, liveHref } = link.dataset;
  const address = liveHref ?? link.getAttribute("href") ?? "";
  if (tag) context.openTag(tag);
  else if (note || address.startsWith("#")) {
    const mouse = event as MouseEvent;
    context.openLink(note ?? address, mouse.metaKey || mouse.ctrlKey);
  } else context.openExternal(address);
  return true;
}
