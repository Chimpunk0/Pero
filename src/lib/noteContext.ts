import { Facet } from "@codemirror/state";
import type { OpenMenu } from "../components/Menu";

export interface LinkSuggestion {
  /** The text that goes between the double brackets. */
  link: string;
  folder: string;
}

/**
 * What a rendered note needs to know about the world around it. App.tsx
 * provides it, so the editor and preview never touch files or tabs directly.
 */
export interface NoteContext {
  suggestions: LinkSuggestion[];
  linkExists(link: string): boolean;
  openLink(link: string, newTab: boolean): void;
  openTag(tag: string): void;
  /** Opens a website or email address outside Pero. */
  openExternal(address: string): void;
  /** Shows a pop-up menu, for example with the actions for a table. */
  openMenu(menu: OpenMenu): void;
  /** Returns an address for an `<img>`, or null when there is no such file. */
  loadImage(source: string): Promise<string | null>;
  /** The same address when it is already loaded, to avoid flickering. */
  cachedImage(source: string): string | undefined;
  /** Returns the local filesystem path for an image reference, or null. */
  resolveImagePath?(source: string): string | null;
}

export const DISCONNECTED: NoteContext = {
  suggestions: [],
  linkExists: () => true,
  openLink: () => undefined,
  openTag: () => undefined,
  openExternal: () => undefined,
  openMenu: () => undefined,
  loadImage: () => Promise.resolve(null),
  cachedImage: () => undefined,
  resolveImagePath: () => null,
};

/** Makes the context available to CodeMirror extensions. */
export const noteContext = Facet.define<NoteContext, NoteContext>({
  combine: (values) => values[0] ?? DISCONNECTED,
});
