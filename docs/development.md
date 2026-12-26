# Development

Pero is built with Tauri, Rust, React, and CodeMirror. The code intentionally stays small and direct so it can double as a Rust/Tauri learning project.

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

## Make a release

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

## Change the icon

Edit the feather in `src-tauri/icons/Pero.icon/Assets/feather.svg`, then run `./scripts/make-icons.sh` to make all the other icon files from it. The script needs a Mac with Xcode 26 or newer; a normal build does not.

## Share the app with other people

The `.dmg` is not notarized, because that needs a paid Apple Developer account. So macOS refuses to open Pero after the download. To allow it once:

1. Open the `.dmg`, drag Pero into Applications, and try to open it.
2. Go to System Settings → Privacy & Security, scroll down, and press _Open Anyway_.

For public distribution, verify the bundle identifier (`com.simonpollak.pero` in `tauri.conf.json` — changing it changes preference storage and signing identity) and configure Developer ID signing, hardened runtime, and Apple notarization using environment variables or CI secrets.

The app itself does not require an Obsidian installation and never changes a vault's folder structure.

## Project map

Rust (`src-tauri/src/`) does everything that touches the disk:

- `document.rs` — validated reads, conflict detection, atomic writes, and single-file Move to Trash.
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
- `components/WindowButtons.tsx` — minimize, maximize, and close on Linux and Windows.
- `components/TabSwitcher.tsx`, `hooks/useTabSwitcher.ts` — `Ctrl+Tab` recent-tab popup switcher.
- `components/MarkdownEditor.tsx` — the editor, made with CodeMirror.
- `components/livePreview.ts` — Live mode. It has two parts: `liveBlocks.ts` draws tables, pictures, and other blocks in the whole note, and `liveInline.ts` formats the text on the screen. `liveWidgets.ts` contains what they draw.
- `lib/languages.ts` — picks the syntax highlighting for a file. Each language is loaded only when it is needed.
- `components/MarkdownPreview.tsx`, `lib/markdown.ts` — safe rendered Markdown.
- `components/tableState.ts`, `components/tableEditor.ts`, `components/tableCommands.ts`, `lib/table.ts` — editing tables in place, and the plain functions behind it.
- `lib/shortcuts.ts`, `lib/appMenus.ts` — the standard hotkeys and menu builders.
- `lib/platform.ts` — the narrow bridge between TypeScript and Rust.
- `lib/` — small functions without any interface, each easy to read and test alone.
- `styles/theme.css` — all colors. The other style files only use them by name.
