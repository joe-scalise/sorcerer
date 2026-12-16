# Sorcerer

The desktop workbench for AI command-line coding tools. Not an IDE — a `mission control` for working with multiple coding agents.

![Sorcerer desktop interface showing four concurrent AI coding-agent sessions](Sorcerer_Screenshot.png)


## Download

Grab the latest release for your platform:

**[Download for Windows, macOS, and Linux](https://github.com/joe-scalise/sorcerer/releases/latest)**

**Linux (including Arch and Omarchy):** Download the x86-64 `.AppImage`, keep it
in a folder such as `~/Applications`, and enable **Allow executing file as program**
in your file manager's properties before opening it. To launch from a terminal
in that folder, replace the example filename below with the exact one you
downloaded. This picks the right version even if you keep older builds.

```bash
app="./Sorcerer-1.13.3-linux-x86_64.AppImage"
chmod +x "$app"
"$app"
```

Starting with v1.11.1, the AppImage includes its FUSE runtime; installing `fuse2`
separately is no longer required. The AppImage runs directly and does not
automatically add an application-launcher entry.

**Android companion:** Sideloadable Sorcerer Remote APKs use independent
`android-v*` releases. See the [Android setup guide](docs/android.md).

Requires a supported AI CLI tool installed, such as [Claude Code](https://docs.anthropic.com/en/docs/claude-code), Antigravity CLI, Codex CLI, OpenCode, or GitHub Copilot CLI. See the [provider setup guide](docs/providers.md).

> **Authentication:** Sign in using your CLI provider's documented method and account plan. Copilot CLI uses its own GitHub authentication; Sorcerer does not require a separate API key or copy credentials.

> **Windows note:** The installer is not yet code-signed. SmartScreen may show "Windows protected your PC" — click **More info** → **Run anyway** to proceed. macOS users may need to right-click → Open on first launch.

## Features

- **Workspace** — Open Workspace from the title bar to filter sessions by group, project or status. **Review** highlights idle sessions with nonzero exits or known resume warnings. With no split open, choose **Pair sessions**, pick the left and right sessions, then open the split. Neither session is restarted.
- **Project groups** — Type a group name in **Ctrl+K** or choose **Open in Workspace** from the group menu. The sessions you visited most recently appear first. **New session** uses the group's only project or asks you to choose one from the group. To shade the headings, enable **Settings → Appearance → Sidebar → Group shadows**.
- **Returning to a group** — **Focus** takes you to a running CLI. **Resume available** means Sorcerer found the saved conversation in its folder and verified the recorded branch, if any. **New session only** means the provider requires a fresh conversation. Inspect warnings before continuing. **Check again** refreshes the group after a checkout changes. Selecting an idle row opens its details without starting a CLI.
- **Workspace → History** — Follow the lines between sessions, see how long you were away and select a visit to open the session in its current state. Filtering preserves gaps between visits. History starts with new switches in the main window and keeps up to 120 local session IDs and timestamps on this device. It stores no terminal output, prompts or notes. Pause recording or clear visits from History. Archived sessions stay hidden until restored.
- **Session cleanup** — In Workspace, open **…** on an idle session to **Archive** it with its Quick Notes. Restore it from **Archived** without starting the CLI. In the sidebar or Workspace, **Remove from Sorcerer** permanently removes only the Sorcerer entry and its Quick Notes. Exit the CLI and close attached terminals first. Your CLI history, project files, worktrees and branches stay intact. Sorcerer does not commit, push or reclaim worktree disk space during removal.
- **Empty window** — Close Workspace with **×** and reopen it from the title bar. Choose **ASCII lightning**, **Particles** or **Off** in **Settings → Appearance → Empty window**.
- **Quick switch** — Press Ctrl+K and type a group, project, session, branch, provider or model. Combine terms to narrow the list. Use the arrow keys and Enter to open a result. Escape clears the query, then closes search.
- **Multi-session management** — Run multiple AI agent sessions side-by-side with persistent terminals
- **Project & worktree isolation** — Automatically create git worktrees so each session works in its own branch
- **Split view** — Adding or closing panels shares space evenly within each row or column. Drag a divider to keep a custom split. Double-click it to equalize its neighbors, or choose **Balance Layout** from a panel menu to reset all sizes while keeping the arrangement. With a divider focused, use the arrow keys to resize or Enter to equalize. **Expand horizontally** and **Expand vertically** extend a panel across a neighboring split where the layout allows.
- **Team awareness** — Monitor provider-specific integrations such as Claude Code teams and tasks
- **Projects** — Use the folder button beside **Projects** (`Ctrl+P`) to add an existing folder. The **+** on a project starts a session there. The compose button beside **Quick switch** (`Ctrl+N`) uses the current project. Use the double chevrons to collapse or expand all projects. Drag the sidebar edge or focus it and use the arrow keys. Double-click or press Enter to reset the width.
- **Active since** — See when the oldest running project session or terminal started. Hover over the time for the running count and full start date.
- **Session recovery** — Resume previous sessions, detect orphaned worktrees, recover from crashes
- **Quick Notes** — Per-session scratchpad that persists across restarts
- **Personal Inbox** — Capture ideas and to-dos in a collapsible right dock, with optional projects, pins, manual done/archive actions, and CSV export of the current view. Press `Ctrl+Shift+I` to capture; inbox items stay independent of sessions.
- **Remote access** — Connect from a browser using the built-in HTTP and WebSocket server. Enter project paths on the host computer and change desktop preferences on that computer.
- **Android companion** — Pair a sideloaded, device-scoped remote-control app over a trusted LAN or VPN
- **Cross-platform** — Windows, macOS, and Linux

Standalone **Agents** are an optional experimental feature, disabled by default. To use them, turn on **Settings → General → Experimental features → Enable standalone Agents**, then quit and reopen Sorcerer. Existing Agent definitions, notes, history, and schedules are preserved while disabled; enabling the feature resumes configured startup and scheduled runs. Coding-agent sessions and teams within Projects remain available.

## Permissions

Sorcerer exposes an unattended mode toggle. When enabled, it maps to the selected provider: Claude Code uses `--dangerously-skip-permissions`, Antigravity CLI uses `--dangerously-skip-permissions`, Codex CLI uses `--dangerously-bypass-approvals-and-sandbox`, and Copilot CLI uses `--allow-all`. This can be toggled per session and per agent. Review each provider's documentation before enabling it.

## Terms of Service & Licensing

Sorcerer is an independent orchestration workbench. It operates as a wrapper around existing CLI-based AI agents such as Claude Code, Antigravity CLI, and Codex CLI.

- **Independent Tool**: Sorcerer is not affiliated with, endorsed by, or sponsored by Anthropic, Google, OpenAI, or any other AI service provider.
- **Provider Authentication**: Use a valid account and the authentication method supported by your CLI provider. Account permissions, model access, usage limits and billing remain controlled by that provider.
- **No Circumvention**: Sorcerer does not bypass, modify, or multiplex user authentication or subscriptions. It relies entirely on the user's own local installation and valid authentication for these CLI tools.
- **Compliance**: Users are responsible for ensuring their use of underlying CLI tools through Sorcerer complies with the respective providers' Terms of Service. Sorcerer interacts with these tools via standard terminal interfaces (PTY) and does not modify their binary code or internal logic.

## How it works

Sorcerer wraps AI CLI sessions in native pseudo-terminals (`node-pty` + `xterm.js`), manages git worktrees for branch isolation, and integrates with provider-specific capabilities where available, such as Claude team data in `~/.claude/teams/`. All session data is stored locally in SQLite.

## Built with

Electron, React 19, TypeScript, electron-vite, xterm.js, node-pty, sql.js, Zustand, chokidar, simple-git

## Project Charter

Sorcerer is a mission control for AI-first development, as such it should not implement features that traditional IDEs already do well. Editors focus on typing code, Sorcerer focuses on helping users interact with coding agents in one place - handling concurrent sessions, git worktrees, and cross-project context.

## Contributing

Please help us make Sorcerer better. Please read our [Contributing Guidelines](CONTRIBUTING.md) to get started.

## License

[Apache-2.0](LICENSE) — Created by [Joe Scalise](https://scalise.us) and built and released with [AetherCI](https://aetherci.com).
