# Pero

Pero is a lightweight companion to Obsidian: open, read, and edit any Markdown file without starting Obsidian. It also opens plain text and code, works with your existing vaults, and only ever touches ordinary local files. Obsidian does not have to be installed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshot-light.png" />
  <img alt="Pero showing a Markdown note in Live mode with the folder sidebar open" src="docs/screenshot-light.png" />
</picture>

## Highlights

- **Familiar Markdown editing** — Live, Source, Split, and Preview modes with `[[wikilinks]]`, `#tags`, properties, highlights, callouts, tasks, math, local images, and in-place table editing.
- **Works with Obsidian vaults and plain folders** — browse folders in the sidebar, jump between notes with the quick switcher (`⌘O`), search text and `#tags` (`⇧⌘F`), or hand the current note back to Obsidian.
- **Tabs, outline, and command palette** — open multiple files side by side and pick up where you left off.
- **Plain text and code** — syntax highlighting and line numbers for `.txt`, `.rs`, `.py`, `.json`, `.css`, and over a hundred other file types.
- **Safe by design** — Pero only writes the file you save, never overwrites outside changes, and keeps crash-recovery drafts for unsaved text.

## Install

Download the latest package for macOS, Windows, or Linux from [GitHub Releases](https://github.com/Chimpunk0/Pero/releases).

| Platform | Package                          |
| :------- | :------------------------------- |
| macOS    | `.dmg` (Apple Silicon and Intel) |
| Windows  | `-setup.exe` or `.msi`           |
| Linux    | `.deb`, `.rpm`, or `.AppImage`   |

**First launch on macOS:** The `.dmg` is not notarized, so macOS will block the first open. Drag Pero into Applications, try opening it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**.

**Open `.md` files with Pero by default (macOS):** Select any `.md` file in Finder, choose **File → Get Info**, pick Pero under _Open with_, and click **Change All…**.

## Everyday shortcuts

| Action                       | Mac            |
| :--------------------------- | :------------- |
| Quick switcher               | `⌘O`           |
| Command palette              | `⌘P`           |
| Search in all notes          | `⇧⌘F`          |
| New note / save              | `⌘N` / `⌘S`    |
| Open file / open folder      | `⇧⌘O` / `⌥⇧⌘O` |
| Source, Live, Split, Preview | `⌘1` … `⌘4`    |
| Sidebar / outline            | `⌥⌘S` / `⌥⌘O`  |

On Windows and Linux, use `Ctrl` instead of `⌘`. Almost every shortcut can be customized in **Settings → Hotkeys**.

## Documentation

- **[User Guide](docs/guide.md)** — full feature details, all shortcuts, folders and tabs, working with Obsidian, tables, saving and crash recovery, and frosted glass.
- **[Development](docs/development.md)** — running locally, verifying changes, building bundles, releasing, updating the icon, and the project map.
