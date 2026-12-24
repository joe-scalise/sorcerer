# AI CLI providers

Sorcerer launches your installed CLI in a native terminal. Sign in using that CLI's documented authentication flow. Detection in **Settings → Providers** checks CLI availability, not account entitlement. Refresh providers after installing or updating a CLI.

## Codex question controls

Click inside the terminal to focus it, then use the question shortcuts shown by your Codex version. Sorcerer passes **Shift+Left/Right**, **Alt+Up/Down**, **Tab/Shift+Tab**, arrows, Enter and Escape through to the CLI in main and pop-out terminals. Questions and answers stay inside Codex's own interface.

Sorcerer's session navigation uses **Ctrl+Alt+Up/Down**. Older Sorcerer versions intercepted Alt+Up/Down for session navigation, conflicting with Codex's question and queued-message controls. Shift+Left/Right are separate forward/backward actions in Codex; use the direction displayed by the prompt.

## GitHub Copilot CLI

Install the standalone [`copilot` CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli), then run `copilot login` or use `/login` in Copilot. The retired `gh copilot` extension is not this provider. Keep Copilot current with its own updater/package manager.

In Sorcerer, open **Settings → Providers**, refresh, and choose **GitHub Copilot CLI** when creating a Project session. You can set it as the default provider. Leave the model empty to use Copilot's default, or enter a model ID available in your account. Run `/model` in the terminal to see your available models. An unsupported-model response is a provider/account error; update the CLI and select an available model.

Fresh sessions receive separate Copilot UUIDs, including sessions sharing a project folder. Resume opens that saved UUID after checking its folder. New Session/restart creates a new UUID. Existing conversations can be imported through Sorcerer's session import dialog. If the conversation files are missing or moved, resume is blocked; import the intended conversation or start fresh rather than selecting another conversation automatically.

Copilot history is read from `~/.copilot/session-state`, honoring `COPILOT_HOME` when configured in the environment inherited by Sorcerer. Only metadata and the beginning of the event log are inspected. Sorcerer does not change Copilot's stored credentials or trust preferences. Folder trust and authentication prompts appear inside the terminal when needed.

The unattended toggle passes `--allow-all`, allowing tools, paths and URLs according to Copilot's policy. With the toggle off, Copilot's native permission configuration applies. MCP configuration uses `--additional-mcp-config` and accepts a JSON object or file path. Copilot instruction files remain the way to configure instructions; Sorcerer's appended System Prompt field is unavailable.

Experimental standalone Agents support Copilot interactive sessions and scheduled missions. Missions require unattended mode because they run without a permission-prompt interface. Each Agent persists its own conversation UUID. A missing saved conversation blocks resume instead of continuing another Agent's history. Restart gives the Agent a new conversation.

Sorcerer pop-outs and browser/Android terminal streaming use the same PTY and work with Copilot. Claude-specific team/task data and Claude's native remote-control feature are not provided by this integration.

Reference: [GitHub CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference). Sorcerer inspects help to support both legacy UUID creation (tested with 1.0.24) and current `--session-id` creation (tested with 1.0.98).

## Antigravity CLI

Install the Antigravity CLI (`agy`) and sign in using its built-in Google OAuth flow (stored in your OS keyring) or configure `GEMINI_API_KEY` in your environment. Sorcerer locates `agy` on `PATH` as well as standard install locations (`%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, `~/.local/bin/agy`, `/opt/homebrew/bin/agy`, and `/usr/local/bin/agy` on macOS/Linux). Sorcerer does not manage or copy Antigravity credentials.

In Sorcerer, open **Settings → Providers**, refresh, and choose **Antigravity CLI** when creating a Project session. You can set it as the default provider. Sorcerer discovers available models by running `agy models` and parsing its model list; leave the model empty to use Antigravity's CLI default, pick a discovered model, or enter a custom model slug.

Antigravity CLI allocates its own conversation UUID when a fresh session starts. Sorcerer captures that conversation identity automatically when a single unambiguous CLI conversation is created for the session's folder, then resumes the exact conversation with `--conversation <UUID>` after verifying that the conversation exists and belongs to the same working directory. New Session / restart starts a fresh conversation without `--continue` or `-c`. Existing Antigravity CLI conversations can be imported through Sorcerer's session import dialog. If a saved conversation is missing or belongs to another folder, resume is blocked so Sorcerer never attaches to the wrong history.

Antigravity conversation metadata is read read-only from `~/.gemini/antigravity-cli/conversation_summaries.db` and checked against non-symlink backing files in `~/.gemini/antigravity-cli/conversations/`. Only root CLI conversations (`app_data_dir = 'antigravity-cli'` with no parent conversation) are considered; Antigravity Desktop App conversations and subagent threads are excluded.

The unattended toggle passes `--dangerously-skip-permissions`, auto-approving all tool permission requests without prompting. With the toggle off, Antigravity CLI's normal permission prompts apply. Standalone Agents support interactive sessions and scheduled missions via `-p`.

Unsupported facets are explicit: Antigravity CLI uses its own MCP configuration and instruction files rather than Sorcerer's per-launch MCP Config or appended System Prompt fields, and Claude-specific team/task views and Claude native remote control are not provided. Sorcerer pop-outs, Quick Notes, and browser/Android terminal streaming work normally over the PTY.

## Startup update checks

To avoid startup update banners, prompts, and background `update.lock` races across launched terminals, provider probes, and model discovery, Sorcerer disables automatic startup update checks by default for active providers. Manual CLI updates (`claude update`, `agy update`, `opencode upgrade`, package managers, etc.) continue to work.

You can toggle this behavior per provider in **Settings → Providers → Skip update checks**. It is enabled by default, persisted as `skipUpdateChecks.<providerId>`, and applies on the next session or agent launch. Turning it off omits Sorcerer's startup update-suppression flags and env vars for that provider's launched terminals (background provider probes and model discovery still keep update checks disabled).

| Provider | Default suppression | Mechanism | User override |
|---|---|---|---|
| **Claude Code** | `DISABLE_AUTOUPDATER=1` | Env var | Toggle **Skip update checks** off, or set `DISABLE_AUTOUPDATER=0` (or any value) in the environment inherited by Sorcerer |
| **Antigravity CLI** | `AGY_CLI_DISABLE_AUTO_UPDATE=true` | Env var | Toggle **Skip update checks** off, or set `AGY_CLI_DISABLE_AUTO_UPDATE=false` in the environment inherited by Sorcerer |
| **OpenCode** | `OPENCODE_DISABLE_AUTOUPDATE=true` | Env var | Toggle **Skip update checks** off, or set `OPENCODE_DISABLE_AUTOUPDATE=false` in the environment inherited by Sorcerer |
| **GitHub Copilot CLI** | `--no-auto-update` and `COPILOT_AUTO_UPDATE=false` | CLI flag + env var | Toggle **Skip update checks** off, or set `COPILOT_AUTO_UPDATE=true` to override the env var (`--no-auto-update` is omitted only when the toggle is off) |
| **Codex CLI** | `-c check_for_update_on_startup=false` | CLI flag | Toggle **Skip update checks** off; or set `check_for_update_on_startup = false` in `~/.codex/config.toml` |

Environment defaults only apply when the variable is unset (`undefined`) in Sorcerer's inherited environment, so explicit user settings are preserved across sessions, probes, and non-PTY model discovery (`agy models`, `opencode models`). Sorcerer does not overwrite `OPENCODE_CONFIG_CONTENT` or use umbrella flags such as `DISABLE_UPDATES` or `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`.

**Caveats:**
- **Codex CLI:** Codex 0.177.1 accepts `-c check_for_update_on_startup=false` quietly without stderr warnings, though `-c`/`--config` is marked deprecated in `codex --help`. Sorcerer inspects `codex --help` and automatically stops passing `-c` if a future version removes `-c`/`--config`. If you prefer not to rely on `-c`, set `check_for_update_on_startup = false` in `~/.codex/config.toml`.
- **GitHub Copilot CLI (npm installs):** According to `copilot help config`, npm/JS installs of Copilot only report that a newer version is available and require a manual `npm install` to update.

## Deprecated providers

**Gemini CLI (`gemini`)** has been deprecated in Sorcerer and replaced by **Antigravity CLI (`agy`)**. New sessions and agents can no longer be launched with Gemini CLI. Existing legacy Gemini CLI sessions remain visible so you can inspect session info, read Quick Notes, archive them, or remove them from Sorcerer without deleting project files or CLI history. To continue working in those projects, create a new session with Antigravity CLI.

## Adding another provider

The [backend architecture proposal](plans/2026-04-20-provider-backend-architecture.md) describes the long-term direction. The current extension points are:

1. Implement a `ProviderRunner` for metadata, executable resolution, argument construction, environment and model suggestions. Register it in `provider-runners.ts`.
2. If safe native resume/import is supported, attach a `ProviderSessionBackend`. Return fresh/resume plans and implement exact identity/folder validation and normalized external discovery. Keep database writes and process spawning in host orchestration.
3. Declare unsupported capabilities honestly. Do not emulate resume by selecting the provider's globally most recent conversation.
4. Check Project create/restart/resume, diagnostics, import, experimental Agent start/resume/restart and scheduled missions. Verify executable discovery and quoted paths on each supported OS. Exercise upgrade from an existing cached registry.
5. Test malformed/missing/mismatched identities and independent histories sharing one directory. Verify actual installed CLI flags and storage metadata against current official documentation. Update this guide and curated release notes.

Copilot and Antigravity CLI use this session-backend facet. Older providers still use compatibility paths; a full migration is not implied.
