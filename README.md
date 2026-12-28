# Sorcerer

Sorcerer is a local desktop workbench for running AI coding CLIs in isolated Git worktrees. It manages multiple sessions, terminals, and notes in one window without replacing your editor. Visit [sorcerer.sh](https://sorcerer.sh) for an overview.

![Sorcerer desktop interface showing three concurrent AI coding-agent sessions (Claude Code, Antigravity CLI, and Codex CLI) with Spotlight mode and the Markdown Notepad](Sorcerer_Screenshot.png)

## Install

Download the latest release for Windows, macOS, or Linux:

**[GitHub Releases (latest)](https://github.com/joe-scalise/sorcerer/releases/latest)**

- **Windows:** The installer is not code-signed. If SmartScreen appears, click **More info**, then click **Run anyway**.
- **macOS:** Builds are not signed or notarized. Right-click the app and select **Open** on first launch. Updates use manual DMG downloads.
- **Linux:** Download the x86-64 `.AppImage` file. Run these commands in its folder:

```bash
chmod +x ./Sorcerer-<version>-linux-x86_64.AppImage
./Sorcerer-<version>-linux-x86_64.AppImage
```

The AppImage includes its FUSE runtime. You do not need to install `fuse2`. Windows and Linux AppImage support managed updates.

### Scoop (Windows)

Install or update Sorcerer with Scoop:

```powershell
scoop bucket add sorcerer https://github.com/joe-scalise/sorcerer
scoop install sorcerer/sorcerer
```

### Verify downloads

Compare your download against the published checksums in [`SHA256SUMS.txt`](https://github.com/joe-scalise/sorcerer/releases/latest/download/SHA256SUMS.txt):

```powershell
# Windows (PowerShell)
Get-FileHash .\Sorcerer-<version>-win-x64.exe -Algorithm SHA256
```

```bash
# macOS
shasum -a 256 ./Sorcerer-<version>-mac-<arch>.dmg

# Linux
sha256sum ./Sorcerer-<version>-linux-x86_64.AppImage
```

**Android:** Sideloadable APKs use separate `android-v*` releases. See the [Android setup guide](docs/android.md).

## Supported providers

Install and authenticate at least one supported CLI before you start a session:

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
- Antigravity CLI (`agy`)
- Codex CLI
- OpenCode
- GitHub Copilot CLI

Sign in with each provider's own authentication method. Sorcerer does not copy credentials or require a separate API key.

Gemini CLI is deprecated and cannot launch new sessions. Legacy Gemini CLI sessions stay visible for inspection, archival, or removal.

See the [provider setup guide](docs/providers.md) for setup details and update-check toggles.

## Features

- **Isolated Git worktrees:** Each session runs in its own branch and worktree. You can also run a session directly in the main repository.
- **Land and archive flows:** Land finished branch work on the main branch. Archive idle sessions with their Quick Notes, or remove entries without deleting project files, branches, or worktrees.
- **Split panels:** Drag a panel titlebar to swap or dock panels without restarting terminals. Press `Ctrl+\` to split right or `Ctrl+Shift+\` to split down.
- **Spotlight mode:** Dim inactive panels while you work. Spotlight is on by default. Adjust blur or include sidebars in **Settings → Appearance → Spotlight**.
- **Popout windows:** Move sessions into separate windows with split panel support.
- **Notepad and Inbox:** Open the right panel for standalone Markdown notes (`Ctrl+Shift+O`) or quick to-do items (`Ctrl+Shift+I`). Both save locally in SQLite.
- **Quick Notes:** Keep a persistent scratchpad attached to each session (`Ctrl+Shift+N`).
- **Workspace and history:** Filter sessions by group, project, or status. History stores up to 120 local session switches on this device, with no terminal output, prompts, or notes.
- **Quick switch:** Press `Ctrl+K` to search groups, projects, sessions, branches, providers, or models. Press `Ctrl+Alt+Up/Down` to move between sessions.
- **Remote access:** Connect from a browser or the Android companion app over a trusted LAN or VPN. Do not expose the remote port to the public internet.
- **Safe links and multiline input:** Use `Ctrl+Click` (`Cmd+Click` on macOS) to open HTTP or HTTPS links after confirmation. Press `Shift+Enter` for multiline input in all supported AI CLIs.
- **Startup update checks:** Sorcerer skips provider startup update checks by default. Change this per provider in **Settings → Providers**.
- **Standalone Agents (experimental):** Agents are off by default. Turn them on in **Settings → General → Experimental features**, then restart Sorcerer.

## Unattended mode

Each session has an unattended mode toggle. Review each provider's documentation before you turn it on.

| Provider | Flag |
| --- | --- |
| Claude Code | `--dangerously-skip-permissions` |
| Antigravity CLI | `--dangerously-skip-permissions` |
| Codex CLI | `--dangerously-bypass-approvals-and-sandbox` |
| GitHub Copilot CLI | `--allow-all` |

OpenCode has no unattended CLI flag. It manages tool permissions in its own config.

## Development

Requires Node.js and npm. Install dependencies and start the app:

```bash
npm install
npm run dev
```

To run a dev build alongside an installed copy, use an isolated data directory:

```bash
npm run dev:isolated
```

`dev:isolated` sets `SORCERER_DATA_DIR` to `~/.sorcerer-dev` by default. It keeps your Git config, SSH keys, and CLI logins intact. It does not modify `~/.claude/settings.json`.

Run checks and tests:

```bash
npm run verify
npm test
```

## How it works

Sorcerer runs AI CLIs in native pseudo-terminals with `node-pty` and `xterm.js`. It manages Git worktrees with `simple-git` and stores session data locally in SQLite (`sql.js`).

Built with Electron, React 19, TypeScript, electron-vite, Zustand, and chokidar.

Sorcerer is an independent tool. It is not affiliated with Anthropic, Google, OpenAI, GitHub, or any other provider. You must follow each provider's terms of service.

## Documentation

- [Sorcerer website](https://sorcerer.sh)
- [Provider setup guide](docs/providers.md)
- [Android setup guide](docs/android.md)
- [Contributing guidelines](CONTRIBUTING.md)

## License

[Apache-2.0](LICENSE). Created by [Joe Scalise](https://scalise.us). Built and released with [AetherCI](https://aetherci.com).
