<div align="center">

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/media/wordmark-light.svg" />
  <img src=".github/media/wordmark-light.svg" alt="Cerium" width="380" />
</picture>

<h3>One thread. Every agent.</h3>

<p>
  Let Claude Code delegate tests to Codex, docs to OpenCode, and diff reviews to Cursor inside a
  single thread—running locally on the subscriptions you already pay for, with mid-task rate-limit
  failover, interactive artifacts, and zero API markup.
</p>

<p>
  <a href="https://github.com/CeriumHQ/cerium/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/CeriumHQ/cerium?style=flat-square&label=release&color=27272a&labelColor=18181b" /></a>
  <a href="https://github.com/CeriumHQ/cerium/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/CeriumHQ/cerium/ci.yml?branch=main&style=flat-square&label=ci&labelColor=18181b" /></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-27272a?style=flat-square&labelColor=18181b" /></a>
</p>

<p>
  <a href="#install"><b>Install</b></a> ·
  <a href="#run-in-your-browser-or-on-a-server"><b>Browser UI &amp; CLI</b></a> ·
  <a href="https://cerium.nonlooped.xyz/remote/"><b>Remote access</b></a> ·
  <a href="https://cerium.nonlooped.xyz">Website</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

</div>

<br />

<p align="center">
  <img src=".github/media/hero.webp" alt="Cerium running a Claude lead that delegates tests to Codex, docs to OpenCode, and a timing review to Cursor in a single thread" width="100%" />
</p>

## Why Cerium

Other multi-agent apps put Claude Code and Codex in separate tabs or Kanban cards. Cerium lets them actually work together inside one conversation—driving your local CLIs directly on your existing subscriptions, with no proxy and no API markup.

- **Cross-harness delegation in one thread** — A lead agent splits work across any harness you're signed into, with scoped permissions. Helpers coordinate over an injected local MCP bus, and every subagent transcript stays inspectable live.
- **Rate-limit failover without losing state** — Hit Anthropic's cap halfway through a refactor? Switch to Codex, Cursor, or OpenCode in the same thread—your history, file edits, and plan come with you.
- **Cross-lab diff review** — Models miss their own blind spots. Point Codex at a patch Claude wrote before you commit; every finding quotes the exact diff lines and sends back to the lead agent in one click.
- **Interactive HTML artifacts** — When prose isn't enough, agents render live charts, timelines, and simulators inline. Drag controls to test a tradeoff and send your chosen numbers straight back to the thread.
- **Automations & CI recovery** — Trigger threads on a schedule, on GitHub events, or the moment a CI check fails—pulling the failed logs, fixing the break in a fresh git worktree, and pushing the patch.
- **Worktrees, PRs & turn checkpoints** — Durable git worktrees per thread, inline staging/commits, PR and issue workflows, and turn-level checkpoints that rewind both conversation and files together.
- **Terminals, browser preview & computer use** — Per-thread shells, an inspectable browser preview agents can drive (element picking, viewports, light/dark), and opt-in cross-harness computer use with live per-agent cursors.
- **Browser UI, headless server & phone control** — Open Cerium locally in your browser with `cerium-host ui` (no account, no Electron binary), or run it 24/7 on a VPS/home box and steer it from your phone with push alerts, offline queueing, mobile diff review, and a touch terminal ([how remote access works](https://cerium.nonlooped.xyz/remote/)).
- **One Hub across every harness** — Manage MCP servers, skills, and project instructions in one place, fork threads at any turn, ask `/btw` side questions, dictate offline with local Whisper, and import existing sessions from eight local CLIs.

<p align="center">
  <img src=".github/media/artifact.webp" alt="An interactive artifact rendered inside a Cerium thread with live sliders, stats, and a job-queue timeline" width="100%" />
</p>

## Supported harnesses

Install any of these locally and sign in as usual — Cerium detects them automatically. Each harness handles its own auth; Cerium never reads your tokens or API keys.

| Harness            | Integration                           | Sign-in                                     |
| ------------------ | ------------------------------------- | ------------------------------------------- |
| **Claude Code**    | Claude Agent SDK (`claude`)           | `claude` login                              |
| **Codex**          | `codex app-server`                    | `codex login`                               |
| **Cursor**         | `@cursor/sdk`                         | Cursor browser sign-in                      |
| **OpenCode**       | `@opencode/client` (`opencode serve`) | `opencode auth login` _(free models: none)_ |
| **Muse Code**      | `@muse-code/sdk` (`muse serve`)       | `muse login`                                |
| **Antigravity**    | Antigravity CLI over ACP (`agy acp`)  | `agy acp --login`                           |
| **GitHub Copilot** | Copilot CLI over JSON-RPC             | `copilot login`                             |
| **Grok Build**     | Grok Build CLI over ACP               | `grok login`                                |
| **Devin**          | Devin CLI over ACP (`devin acp`)      | `devin auth login`                          |

<details>
<summary>Harness notes</summary>

- **Antigravity** requires CLI 1.5.0+, runs work threads with your existing MCP config enabled, and cannot enforce read-only mode (so it is unavailable for chat threads). Cerium directs it to delegate over the MCP bus, though its CLI has no flag to disable native subagents.
- **GitHub Copilot** uses manual approval prompts in Auto mode. It imports local CLI sessions and supports thread forks, `/btw`, and manual compaction. Hub server and skill switches apply across projects.
- **Cursor** uses the local Agent SDK's workspace-scoped sessions. The standalone Cursor CLI keeps a separate chat history. Cursor's Hub server switches apply per project.
- **Devin** runs each session on a copy of your Devin settings with native subagents turned off, so helpers coordinate over Cerium's MCP bus. Devin has no appendable system prompt over ACP, so Cerium's instructions open a thread's first turn.
- **Grok Build** supports turn-boundary forks, private side questions, compaction, and background command cancellation. The Hub can show MCP connection status and tools while a Grok Build session is open with your MCP servers enabled.
- **Muse Code** supports native thread forks and exposes configured MCP servers and skills in the Hub. On Windows, it runs commands with Full access only, as `muse serve` cannot sandbox commands there.
- **OpenCode** answers `/btw` from the session's context. OpenCode 2.3.2 can also show background jobs and stop running shell jobs.

</details>

<details>
<summary>Architecture</summary>

<br />

```mermaid
flowchart LR
  UI["Cerium UI<br/>(Desktop or Web)"] <-- "RPC over WebSocket / Relay" --> Backend["Cerium backend<br/>(Desktop or cerium-host)"]
  Backend --> Store[("SQLite<br/>event log")]
  Backend --> Harnesses["Local harnesses<br/>(Claude, Codex, Cursor, OpenCode,<br/>Muse, Antigravity, Copilot, Grok, Devin)"]
  Harnesses <-. "MCP bus:<br/>spawn, message, stop" .-> Backend
```

Adapters normalize each harness's stream into one append-only SQLite event log. Cerium runs no agent loop of its own: agents coordinate strictly through an MCP server injected into each session, keeping every subagent visible in the thread. The same backend runs inside the desktop app or standalone via `cerium-host`.

</details>

## Install

### Run in your browser or on a server

Fastest way to try Cerium on Linux, macOS, or Windows (x64 & ARM64)—bundles Node 24, verifies SHA-256 checksums, and opens the full workspace in your browser with **no account and no unsigned desktop installer**:

```sh
# Linux & macOS (x64, ARM64)
curl -fsSL https://cerium.nonlooped.xyz/install.sh | sh
cerium-host ui
```

```powershell
# Windows PowerShell (x64, ARM64)
irm https://cerium.nonlooped.xyz/install.ps1 | iex
cerium-host ui
```

`cerium-host ui` serves Cerium on `127.0.0.1` (protected with a one-time bootstrap token and `SameSite=Strict` session cookie) and automatically attaches if a local `cerium-host` daemon is already running.

To run Cerium 24/7 on a workstation, Mac mini, or VPS and steer it from your phone or any browser ([how remote access works](https://cerium.nonlooped.xyz/remote/)), sign in and install the background service (`systemd` on Linux, `launchd` on macOS, scheduled task on Windows):

```sh
cerium-host login --name "Home server"
cerium-host service install
cerium-host status
```

Over SSH, `cerium-host login` automatically uses the manual code handoff (`--no-browser`). Update anytime with `cerium-host update` (or remotely from **Settings → Updates**), pass `--nightly` to the installer for nightly builds, or launch the desktop app on the same machine to attach directly to a running local daemon. See [`apps/cli/README.md`](apps/cli/README.md) for the full command reference.

### Desktop app

Download the [latest stable release](https://github.com/CeriumHQ/cerium/releases/latest) (or via [cerium.nonlooped.xyz/downloads](https://cerium.nonlooped.xyz/downloads/)):

- **Linux (x64)** — Native `.deb` (`cerium_<version>_amd64.deb` for Ubuntu/Debian), `.rpm` (`cerium-<version>.x86_64.rpm` for Fedora/RHEL), or self-updating AppImage (`chmod +x Cerium-<version>-x86_64.AppImage`, needs `libfuse2` / `libfuse2t64` on Ubuntu 24.04+).
- **Windows 11 (x64)** — Run `Cerium-Setup-<version>-x64.exe` _(unsigned indie build; confirm Windows SmartScreen if prompted, or use `cerium-host ui` above)_.
- **macOS (Apple silicon)** — Open `Cerium-<version>-arm64.dmg` and drag Cerium to Applications _(unnotarized indie build: open once, then allow in **System Settings → Privacy & Security**, or run `xattr -cr /Applications/Cerium.app`)_.

Every desktop package and CLI archive is built in public GitHub Actions and ships with a verifiable [SLSA build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations):

```sh
gh attestation verify <downloaded-file> -R CeriumHQ/cerium
```

Nightly pre-releases are also published on [Releases](https://github.com/CeriumHQ/cerium/releases) for every change on `main`. Switch update channels anytime in **Settings → Updates**.

## Build from source

Requires [Node.js](https://nodejs.org) 24.11+ and [Bun](https://bun.sh) 1.4+.

```sh
git clone https://github.com/CeriumHQ/cerium.git
cd cerium
bun install
bun run dev      # backend, UI, and desktop window (--browser for browser UI only)
bun run verify   # format, lint, typecheck, and tests
```

## Privacy & security

Cerium is local-first and collects no telemetry or usage analytics. Threads live in a local SQLite database, and each harness communicates directly with its own provider. Signing in for remote access also stores thread history, drafts, and tasks on the relay. TLS protects each connection to the relay, which can read synced content and forwarded requests, including diffs and terminal output. Anonymous crash reports are scrubbed before sending ([`apps/desktop/src/scrub.ts`](apps/desktop/src/scrub.ts)) and can be disabled in **Settings → General**. See the full [Privacy Policy](https://cerium.nonlooped.xyz/privacy/).

Contributions, bug reports, and pull requests are welcome. Report security vulnerabilities privately through [GitHub Security Advisories](https://github.com/CeriumHQ/cerium/security/advisories/new) — see [SECURITY.md](SECURITY.md).

## License

Open source under the [Apache License 2.0](LICENSE). Cerium is an independent project, not affiliated with or endorsed by Anthropic, OpenAI, Anysphere, Anomaly, Meta, Google, GitHub, xAI, or Cognition.
