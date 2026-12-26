# Pero

Pero is a lightweight companion to Obsidian: open, read and edit any Markdown file without starting Obsidian. It also opens plain text and code, like any simple text editor. It looks and feels familiar, works with your existing vaults, and only ever touches ordinary local files. Obsidian does not have to be installed.

It is built with Tauri, Rust, React, and CodeMirror.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
  <img alt="Pero showing a Markdown note in Live mode with the folder sidebar open" src="docs/screenshot-light.png" />
</picture>

## What works

**Opening files**

- Open notes, text, and code from Finder, by dropping them on the window, with Open File, or from the recent notes.
- Open any folder, or pick one of your Obsidian vaults from the list. A note that lives in a vault shows its vault automatically.
- Browse folders in the sidebar, jump to a note with the quick switcher, and search the text and `#tags` of all files in it.
- Tabs, back and forward, an outline, and a command palette. The notes from last time come back at the next start.

**Reading and writing**

- Live, Source, Split, and Preview modes. Live hides Markdown until the cursor reaches it.
- A new note starts with its name. Type it, press Enter, and write. Saving suggests that name.
- Tables are edited in place, like a small spreadsheet.
- `[[Wikilinks]]`, aliases, and links to headings and blocks. Type `[[` for suggestions. Links to missing notes are dimmed and start a new, unsaved note.
- Tags, properties, highlights, callouts, tasks, tables, math, and local pictures including `![[photo.png|300]]`.
- System, light, and dark themes, plus text size and writing width.
- Sidebars of frosted glass, made by the system itself (see [Frosted glass](#frosted-glass)).

**Text and code**

- `.txt`, `.rs`, `.py`, `.json`, `.css`, and well over a hundred other kinds of files, with syntax highlighting that follows the file's ending. Files with an unknown ending open as plain text.
- These files are shown exactly as they are: no Live or Preview mode and no hidden characters. Code has line numbers, keeps long lines on one line, and is not spellchecked.
- `⌘/` turns lines into a comment, and Tab uses the indentation the file already has.
- To start one, save a new note with an ending, such as `todo.txt` or `script.py`.
- Pictures, PDFs, and other files that are not UTF-8 text are refused and left alone, as is anything over 16 MB.

**Keeping text safe**

- Unsaved text is never replaced. Another note opens in its own tab, and closing asks first.
- Saving never overwrites a version changed by another app.
- Recovery drafts bring back unsaved text after a crash.

Pero only reads your folders. The single thing it writes is the file you save. Renaming, moving, and deleting notes are left to Obsidian and Finder, because Obsidian also updates the links that point to them.

## Shortcuts

| Action                        | Mac                 |
| :---------------------------- | :------------------ |
| Quick switcher                | `⌘O`                |
| Command palette               | `⌘P`                |
| Search in all notes           | `⇧⌘F`               |
| New note / new tab            | `⌘N` / `⌘T`         |
| Name a new note               | `F2`                |
| Open file / open folder       | `⇧⌘O` / `⌥⇧⌘O`      |
| Save / save as                | `⌘S` / `⇧⌘S`        |
| Close tab / reopen closed tab | `⌘W` / `⇧⌘T`        |
| Close window                  | `⇧⌘W`               |
| Next / previous tab           | `⌃Tab` / `⌃⇧Tab`    |
| Back / forward                | `⌥⌘←` / `⌥⌘→`       |
| Toggle reading view           | `⌘E`                |
| Source, Live, Split, Preview  | `⌘1` … `⌘4`         |
| Sidebar / outline             | `⌥⌘S` / `⌥⌘O`       |
| Bold, italic, link, checkbox  | `⌘B` `⌘I` `⌘K` `⌘L` |

The full list is in Settings → Hotkeys, where almost all of them can be changed: press a hotkey, then the new keys. On Windows and Linux, use Ctrl instead of ⌘. The menu bar contains the most common commands too. On Linux, Pero has no menu bar: every command is in the command palette (Ctrl+P), and the most common ones are in the menu with the three dots.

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

## Run it locally

Requirements: Node.js 20+, Rust stable, and the [Tauri 2 platform prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm ci
npm run tauri dev
```

The plain browser preview is available with `npm run dev`, but native Open and Save dialogs only work inside Tauri.

## Verify it

```bash
npm run check
cd src-tauri
cargo fmt --check
cargo clippy --all-targets --all-features -- -D warnings
cargo test --locked
```

To measure how fast the editor reacts in long notes, run `npm run dev` and open <http://localhost:1420/scripts/live-speed.html> in Safari.

## Build a desktop bundle

```bash
npm run tauri build
```

On a Mac this makes two things in `src-tauri/target/release/bundle/`:

- `dmg/Pero_<version>_aarch64.dmg` — the installer. Open it and drag Pero into Applications.
- `macos/Pero.app` — the app itself.

The app gets a simple local signature (`"signingIdentity": "-"` in `tauri.conf.json`). That is fine on the Mac that built it. On another Mac, macOS will warn that it does not know the developer.

On Linux it makes a `.deb`, an `.rpm`, and an `.AppImage`. To build only one of them, add for example `-- --bundles rpm`. The icon only shows up once the package is installed, because GNOME looks for it in the `.desktop` file.

On Windows it makes a `.msi` and a `-setup.exe` installer (NSIS).

### Make a release

GitHub builds the packages for Linux, Windows, and macOS (see `.github/workflows/release.yml`):

1. Set the new version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `package.json`, and `package-lock.json`, and commit it.
2. Tag that commit and push the tag:

   ```bash
   git tag v0.1.1
   git push origin v0.1.1
   ```

3. After some minutes, a draft with the packages is on the Releases page. Check it and press _Publish release_.

| Package      | For                                            |
| :----------- | :--------------------------------------------- |
| `.dmg`       | macOS, for both Apple chips and Intel          |
| `-setup.exe` | Windows (NSIS installer)                       |
| `.msi`       | Windows (MSI installer)                        |
| `.rpm`       | Fedora and openSUSE                            |
| `.deb`       | Ubuntu 22.04 or newer, Debian 12 or newer      |
| `.AppImage`  | Other Linux systems. Runs without installation |

### Change the icon

Edit the feather in `src-tauri/icons/Pero.icon/Assets/feather.svg`, then run `./scripts/make-icons.sh` to make all the other icon files from it. The script needs a Mac with Xcode 26 or newer; a normal build does not.

### Share the app with other people

The `.dmg` is not notarized, because that needs a paid Apple Developer account. So macOS refuses to open Pero after the download. To allow it once:

1. Open the `.dmg`, drag Pero into Applications, and try to open it.
2. Go to System Settings → Privacy & Security, scroll down, and press _Open Anyway_.

For public distribution, verify the bundle identifier (`com.simonpollak.pero` in `tauri.conf.json` — changing it changes preference storage and signing identity) and configure Developer ID signing, hardened runtime, and Apple notarization using environment variables or CI secrets.

The app itself does not require an Obsidian installation and never changes a vault's folder structure.

## Project map

Rust (`src-tauri/src/`) does everything that touches the disk:

- `document.rs` — validated reads, conflict detection, atomic writes.
- `vault.rs`, `search.rs` — lists a folder, finds Obsidian vaults, and searches notes and `#tags`. Read-only.
- `opened.rs` — files and tabs handed to a window from Finder, drops, CLI, or another window.
- `preferences.rs` and `recovery.rs` — settings, the last session, and per-window recovery drafts.
- `glass.rs` — asks the system for the frosted glass behind the sidebar.
- `menu.rs` — the native menu bar of macOS.
- `windows.rs` and `lib.rs` — window creation, multi-window routing, and Tauri command wiring.

TypeScript (`src/`) draws the window:

- `App.tsx` — connects the parts below and defines the commands.
- `hooks/useDocuments.ts` — every open note: opening, saving, closing, reopening, and outside changes. Read this first to see how text is kept safe.
- `hooks/usePreferences.ts`, `hooks/useVault.ts`, `hooks/useRecovery.ts` — settings and theme sync, the open folder, and recovery drafts.
- `components/AppSidebar.tsx`, `components/ViewHeader.tsx`, `components/AppBanners.tsx`, `components/StatusBar.tsx` — the chrome around the note.
- `components/WindowBar.tsx`, `components/WindowButtons.tsx` — the combined menu and title bar on Windows, and minimize, maximize, and close on Linux and Windows.
- `components/MarkdownEditor.tsx` — the editor, made with CodeMirror.
- `components/livePreview.ts` — Live mode. It has two parts: `liveBlocks.ts` draws tables, pictures, and other blocks in the whole note, and `liveInline.ts` formats the text on the screen. `liveWidgets.ts` contains what they draw.
- `lib/languages.ts` — picks the syntax highlighting for a file. Each language is loaded only when it is needed.
- `components/MarkdownPreview.tsx`, `lib/markdown.ts` — safe rendered Markdown.
- `components/tableState.ts`, `components/tableEditor.ts`, `components/tableCommands.ts`, `lib/table.ts` — editing tables in place, and the plain functions behind it.
- `lib/shortcuts.ts`, `lib/appMenus.ts` — the standard hotkeys and menu builders.
- `lib/platform.ts` — the narrow bridge between TypeScript and Rust.
- `lib/` — small functions without any interface, each easy to read and test alone.
- `styles/theme.css` — all colors. The other style files only use them by name.

The code intentionally stays small and direct so it can double as a Rust/Tauri learning project.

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
