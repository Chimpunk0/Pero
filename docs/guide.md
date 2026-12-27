# Pero User Guide

## What works

### Opening files

- Open notes, text, and code from Finder, by dropping them on the window, with Open File, or from the recent notes.
- Open any folder, or pick one of your Obsidian vaults from the list. A note that lives in a vault shows its vault automatically.
- Browse folders in the sidebar, jump to a note with the quick switcher, and search the text and `#tags` of all files in it.
- Tabs, back and forward, an outline, and a command palette. The notes from last time come back at the next start.

### Reading and writing

- Live, Source, Split, Preview, and Pages modes. Live hides Markdown until the cursor reaches it; Pages shows live typeset PDF pages beside the editor.
- A new note starts with its name. Type it, press Enter, and write. Saving suggests that name.
- Tables are edited in place, like a small spreadsheet.
- `[[Wikilinks]]`, aliases, and links to headings and blocks. Type `[[` for suggestions. Links to missing notes are dimmed and start a new, unsaved note.
- Tags, properties, highlights, callouts, tasks, tables, math, and local pictures including `![[photo.png|300]]`.
- System, light, and dark themes, plus text size and writing width.
- Sidebars of frosted glass, made by the system itself (see [Frosted glass](#frosted-glass)).

### Text and code

- `.txt`, `.rs`, `.py`, `.json`, `.css`, and well over a hundred other kinds of files, with syntax highlighting that follows the file's ending. Files with an unknown ending open as plain text.
- These files are shown exactly as they are: no Live or Preview mode and no hidden characters. Code has line numbers, keeps long lines on one line, and is not spellchecked.
- `⌘/` turns lines into a comment, and Tab uses the indentation the file already has.
- To start one, save a new note with an ending, such as `todo.txt` or `script.py`.
- Pictures, PDFs, and other files that are not UTF-8 text are refused and left alone, as is anything over 16 MB.

### Keeping text safe

- Unsaved text is never replaced. Another note opens in its own tab, and closing asks first.
- Saving never overwrites a version changed by another app.
- Recovery drafts bring back unsaved text after a crash.
- Individual files can be moved to the system Trash after confirmation, with a revision check when the file is open in a tab so changes made elsewhere are not discarded unseen.

Pero never permanently deletes files or removes folders. Renaming and moving notes are still left to Obsidian and Finder, because Obsidian updates the links that point to them.

## Shortcuts

| Action                              | Mac                 |
| :---------------------------------- | :------------------ |
| Quick switcher                      | `⌘O`                |
| Command palette                     | `⌘P`                |
| Search in all notes                 | `⇧⌘F`               |
| New note / new tab                  | `⌘N` / `⌘T`         |
| Name a new note                     | `F2`                |
| Open file / open folder             | `⇧⌘O` / `⌥⇧⌘O`      |
| Save / save as                      | `⌘S` / `⇧⌘S`        |
| Export as PDF                       | `⇧⌘E`               |
| Close tab / reopen closed tab       | `⌘W` / `⇧⌘T`        |
| Close window                        | `⇧⌘W`               |
| Next / previous tab                 | `⌃Tab` / `⌃⇧Tab`    |
| Back / forward                      | `⌥⌘←` / `⌥⌘→`       |
| Toggle reading view                 | `⌘E`                |
| Source, Live, Split, Preview, Pages | `⌘1` … `⌘5`         |
| Sidebar / outline                   | `⌥⌘S` / `⌥⌘O`       |
| Bold, italic, link, checkbox        | `⌘B` `⌘I` `⌘K` `⌘L` |

The full list is in Settings → Hotkeys, where almost all of them can be changed: press a hotkey, then the new keys. On Windows and Linux, use Ctrl instead of ⌘. On macOS, the menu bar contains the most common commands too. On Windows and Linux, Pero has no menu bar: every command is in the command palette (Ctrl+P), and the most common ones are in the menu with the three dots.

`Ctrl+Tab` opens a quick popup ordered by your most recently used tabs; release `Ctrl` to switch, or switch to left-to-right cycling under Settings → Editor → _Tab cycling_.

A click on a link opens the note, and `⌘`-click opens it in a new tab. While a link shows its Markdown, a plain click only moves the cursor. Tags in Live always need `⌘`-click.

## The folder and the tabs

The folder in the sidebar and the open tabs are independent of each other. The folder is a list to pick from; any file from anywhere else can be open next to it. Changing or closing the folder leaves the tabs open.

A new note exists only in its tab until it is saved. The Save window then starts in the open folder, but any other place can be chosen. To start a note in a certain subfolder, right-click that folder and choose _New note here_.

The sidebar lists notes, text, and code. It leaves out pictures, hidden files, empty folders, and folders full of generated files such as `node_modules`.

## Working with Obsidian

_Open in Obsidian_ shows the current note in Obsidian. It is in the menu with the three dots, in the command palette, and in the File menu. Unsaved text is saved first, because Obsidian reads the file.

Pero recognizes a vault in two ways:

1. Every vault contains a hidden folder named `.obsidian`. Pero starts at the note and looks through the folders above it until it finds one.
2. Obsidian keeps a list of its vaults, which Pero reads but never changes. Vaults can also be added by hand in Settings → Obsidian, for example when a vault stores its settings under another name.

Obsidian only opens notes from vaults in its own list. For a new vault, choose _Open folder as vault_ in Obsidian once.

## Open every `.md` file in Pero

After installing Pero, select any `.md` file in Finder and choose File → Get Info. Under _Open with_, pick Pero and press _Change All…_.

Pero also appears under _Open With_ for text and code files, but it never makes itself the standard app for them.

## Tables

Live and Preview render Markdown pipe tables, including aligned columns and inline formatting:

```markdown
| Item        | Value |
| :---------- | ----: |
| **Example** |    42 |
```

In Live, add a table with _Insert table_ from the command palette, the three dots, or the Format menu. Or type the first two lines above; Enter turns them into a table.

- Click a cell to edit it. Tab, Enter, and the arrow keys move between cells, and Tab in the last cell adds a row. `⇧Enter` starts a new line inside a cell.
- Enter in an empty last row, or Escape, leaves the table.
- The `+` buttons add a row or a column. A right-click offers alignment, deleting, and _Edit as Markdown_.
- Typing `|` moves to the next cell. For a real `|`, type `\|`.

The file always contains an ordinary Markdown table. Wide tables scroll horizontally.

## Pages view and PDF export

Switch to **Pages** (`⌘5`) to edit your note on the left while watching print-accurate pages update live on the right. Press **Export** or `⇧⌘E` (_Export as PDF…_) from any mode to save a typeset PDF.

- **Typst engine:** Pero uses the official `typst` binary (0.15 or newer) if already installed, or downloads and SHA-256-verifies it on demand with one click in Pages view. Compilation runs completely offline inside a temporary sandbox.
- **Document layout:** Click the style button in Pages view (e.g. `Academic · A4`) to pick a preset (_Academic_, _Report_, _Clean_), paper size (_A4_, _US Letter_), _Margins_ (_Narrow_, _Normal_, _Wide_), _Spacing_ (_Compact_, _Normal_, _Relaxed_), _Table of contents_, _Number headings_, or _Cover page_. Use the `− / +` font-size stepper right beside it to resize body text (`8pt`–`16pt`). Choices are stored as `pdf-*` properties in the note's frontmatter (alongside optional `title`, `subtitle`, `author`, `date`, and `lang`). Default style and paper live in Settings → Editor.
- **Custom Typst template (`.typ`):** For LaTeX-preamble-level control over fonts, heading scale, spacing, headers, or colors, choose _Create Typst template (.typ)…_ or _Use existing template (.typ)…_ from the Pages menu (stored as `pdf-template:` in frontmatter). Pero opens the `.typ` file right in a tab so you can tweak `#let setup(body) = { ... body }` and see your pages update.
- **Page breaks:** Use _Insert page break_ (from the command palette, Format menu, or Pages bar) to insert `<!-- pagebreak -->`, which Live mode draws as a thin labelled line. Legacy `\pagebreak` and `<div class="page-break"></div>` markers work too.

## Saving, recovery and external changes

Notes are saved with `⌘S`. Settings → Editor → _Save automatically_ also saves notes that already have a file 1.5 seconds after the last edit, like Obsidian. It is off by default.

Unsaved text is copied to `recovery.json` in Tauri's application configuration directory after 350 ms without edits, and when the window loses focus. This is a local, unencrypted recovery copy, separate from your Markdown files. At the next launch, Restore opens every draft in its own tab; Discard deletes only the recovery copy. Drafts are cleared after saving or explicitly discarding changes. A crash can still lose edits made since the last completed snapshot. If the file is damaged, it is kept for manual recovery and new recovery writes are disabled for that session.

Pero checks the visible note on window focus and every five seconds. A note without unsaved edits simply follows the file, so Obsidian and Pero can show the same note side by side. With unsaved edits, Pero asks: Reload asks once more before discarding them, and Keep My Changes retains your text and directs Save to Save As. Rust compares the file with the version you opened before every save and refuses to overwrite anything newer.

## Frosted glass

The sidebar and the outline show a blurred picture of what is behind the window. Pero does not calculate this blur. It asks the system for it, and only leaves them see-through:

| System                                        | What makes the glass                   |
| :-------------------------------------------- | :------------------------------------- |
| macOS                                         | The sidebar material, like in Finder   |
| Windows 11 22H2 or newer                      | Acrylic                                |
| KDE Plasma 6.7 and GNOME 51 or newer, Wayland | The `ext-background-effect-v1` request |
| Older KDE Plasma, Wayland                     | KDE's own `org_kde_kwin_blur` request  |
| Everything else                               | No glass: plain gray sidebars          |

To turn it off, use _Transparent sidebars_ under Settings → Appearance. The switch is only there when the system has glass. On a Mac, _Reduce transparency_ in the accessibility settings of macOS turns it off too.

On a Mac, a see-through window needs a function that Apple has not made public (`macOSPrivateApi` in `tauri.conf.json`). That is fine for an app you share yourself, but the Mac App Store does not accept it.
