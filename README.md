<div align="center">

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/wordmark-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/media/wordmark-light.svg" />
  <img src=".github/media/wordmark-light.svg" alt="Cerium" width="380" />
</picture>

<h2>Stop babysitting coding agent tabs.<br />Pick a team instead of a model.</h2>

<p>
  <strong>Cerium</strong> is a free, open-source Agentic Development Environment (ADE) for
  <strong>Claude Code, Codex, Cursor, OpenCode, GitHub Copilot, Devin</strong>, and three more local harnesses. Run reusable cross-harness <strong>Teams</strong> in one thread, let the <strong>Effort Router</strong> pick each turn's reasoning effort automatically, and give all nine harnesses desktop <strong>Computer Use</strong>—using the subscriptions you already pay for, with zero proxy and zero API markup.
</p>

<p>
  <a href="https://github.com/CeriumHQ/cerium/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/CeriumHQ/cerium?style=flat-square&label=release&color=27272a&labelColor=18181b" /></a>
  <a href="https://github.com/CeriumHQ/cerium/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/CeriumHQ/cerium/ci.yml?branch=main&style=flat-square&label=ci&labelColor=18181b" /></a>
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-27272a?style=flat-square&labelColor=18181b" /></a>
</p>

<p>
  <a href="#install"><b>Try in 10 seconds</b></a> ·
  <a href="https://cerium.nonlooped.xyz/downloads/"><b>Download Desktop App</b></a> ·
  <a href="https://cerium.nonlooped.xyz/remote/"><b>Phone &amp; Remote</b></a> ·
  <a href="https://cerium.nonlooped.xyz"><b>Website</b></a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

</div>

<br />

<p align="center">
  <img src=".github/media/demo-team.webp" alt="Cerium running a Claude Code lead that delegates tests to Codex, docs to OpenCode, and a timing audit to Cursor inside one thread, followed by cross-lab diff review and CI recovery automations" width="100%" />
</p>

<br />

```sh
# Try the full workspace in your local browser right now (no account, no desktop installer)
npx @ceriumhq/host ui
```

> Or grab the native desktop app for **[Windows 11, macOS, and Linux](https://cerium.nonlooped.xyz/downloads/)**, or install the self-contained CLI below.

---

## Why people switch to Cerium

You already pay for Claude, ChatGPT/Codex, Cursor, or Copilot. Other tools stop at giving each agent its own tab—leaving you to re-explain who does what every prompt, babysit reasoning-effort toggles, and stay trapped inside the terminal.

Cerium puts all nine local harnesses into one coordinated workspace:

### 1. Teams: a whole roster, picked like a model.

Define reusable, named teams once in **Settings → Teams** (for example, _Ship it_: Planning, Design, Copy & Docs, Final Review). Map each role to any model across your 9 installed local harnesses—with its own reasoning effort, speed, guidance, and optional read-only review flag.

Pick a Team straight from the composer's model menu instead of a single model. Its lead orchestrates the whole roster inside **one thread** on **one checkout** with standing delegation approval—no repetitive spawn prompts, no re-explaining roles every turn. Specialists keep their context across follow-ups, and read-only reviewers audit the checkout before the lead reports back ([Teams guide](https://cerium.nonlooped.xyz/guides/teams/)).

### 2. Effort Router: automatic reasoning effort for every turn.

Set an agent's reasoning effort to **Auto** in **Settings → Capabilities → Effort router** and stop babysitting effort toggles or burning quota running quick lookups at `high`/`max`.

Before each turn, a fast decision model (`typesafe/jev-1.13` via OpenRouter's Decisions API, ~$0.042/M input tokens, output free—pennies a month on your own locally stored OpenRouter key) reads only your message, the last two exchanges, pending todos, and lightweight previous-turn facts—never file contents, tool output, or system prompts. Built-in safeguards keep it out of your way: **prompt-cache safe** (never switches mid-session on models whose prompt cache resets on effort change), **recovery-aware** (never drops effort right after a failed turn), and graceful fallback to your baseline level on low confidence or timeout. Route spawned subagents on **Auto** or **Lead's level**, inspect each pick's confidence, latency, and cost in the turn footer, and track monthly spend in Settings ([Effort Router guide](https://cerium.nonlooped.xyz/guides/effort-router/)).

### 3. Universal Computer Use: desktop control for all 9 harnesses.

Turn on **Settings → Capabilities → Computer use** once and **every one of Cerium's 9 harnesses** can inspect and operate desktop apps—not locked to a single provider. Powered by `agent-desktop`, auto-installed on demand with SHA-256 verification across macOS, Windows, and Linux.

- **Accessibility-first by default:** Agents inspect windows through the OS accessibility tree (structured snapshots and element refs) without hijacking your physical mouse or keyboard.
- **Opt-in real input:** Turn on **Mouse and keyboard** only when an app needs physical pointer or key events—serialized so parallel agents never collide.
- **Visible and interruptible:** Live per-agent labeled on-screen cursors, confirmation prompts unless running on Auto or Full access, and a live **Using your computer** composer tray with elapsed time and one-click instant **Stop** ([Computer Use guide](https://cerium.nonlooped.xyz/guides/universal-computer-use/)).

### 4. Built for how you actually work all day.

|                                |                                                                                                                                                                                                                                                                                          |
| :----------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cross-lab diff review**      | Stop letting a model grade its own homework. Send Claude's patch to Codex (or any rival lab) before you commit; every finding quotes exact diff lines and goes back to the lead in one click ([diff review guide](https://cerium.nonlooped.xyz/guides/codex-review-claude-code-diffs/)). |
| **Automations & CI auto-fix**  | Trigger fresh git-worktree threads on schedules, GitHub events, or the moment a check fails—pulling failed logs, fixing the break, and pushing the patch ([CI auto-fix guide](https://cerium.nonlooped.xyz/guides/fix-failing-github-actions-ci-worktree/)).                             |
| **Interactive HTML artifacts** | When a table or wall of markdown isn't enough, agents render live interactive HTML charts, timelines, and simulators inline. Drag controls to test real tradeoffs, then click one button to send your chosen numbers straight back to the thread.                                        |
| **Rate-limit failover**        | Hit a usage cap at 90% done? Switch to Codex, Cursor, OpenCode, or Copilot mid-thread, and your full history, file edits, and active plan carry straight over ([failover guide](https://cerium.nonlooped.xyz/guides/claude-code-to-codex-rate-limit/)).                                  |
| **Worktrees & checkpoints**    | Every thread can run in its own isolated git worktree with inline staging, commits, and PR workflows. Rewind conversation and files together in one click.                                                                                                                               |
| **Phone & remote control**     | Leave Cerium running on your desktop, Mac mini, or VPS. Approve tool calls, review cross-lab diffs, and run a touch terminal from any browser, with push alerts and offline reply queueing ([how remote works](https://cerium.nonlooped.xyz/remote/)).                                   |
| **One Hub across all 9**       | Manage MCP servers, skills, and project instructions once for every harness—alongside per-thread shells, an inspectable browser preview agents can drive, session import from 8 local CLIs, turn forks, `/btw` side questions, and local on-device Whisper dictation.                    |

<p align="center">
  <img src=".github/media/demo-artifact.webp" alt="Dragging live sliders inside an interactive Cerium HTML artifact to tune queue rate-limit count, interval, and concurrency in real time" width="100%" />
</p>

### 5. Software you actually want open for ten hours a day.

Native frosted acrylic and macOS vibrancy, ten hand-tuned dark and light palettes, split panes, and keyboard-first navigation with zero clutter.

<p align="center">
  <img src=".github/media/demo-themes.webp" alt="Switching between Cerium's frosted acrylic themes in Settings Appearance over a live desktop wallpaper" width="100%" />
</p>

---

## Install

### Fast path: run locally in your browser (10 seconds, zero account)

```sh
# With Node.js 24.11+
npx @ceriumhq/host ui
```

Don't want to manage Node? Use the self-contained installer (bundles Node 24, verifies SHA-256 digests, and opens the full workspace on `127.0.0.1` with a one-time bootstrap token):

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

### Desktop app

Download the [latest stable release](https://github.com/CeriumHQ/cerium/releases/latest) or visit [cerium.nonlooped.xyz/downloads](https://cerium.nonlooped.xyz/downloads/):

- **Linux (x64):** Native `.deb` (Ubuntu/Debian), `.rpm` (Fedora/RHEL), or self-updating AppImage (`chmod +x Cerium-*.AppImage`, needs `libfuse2` / `libfuse2t64` on Ubuntu 24.04+).
- **Windows 11 (x64):** `Cerium-Setup-<version>-x64.exe` _(currently an unsigned indie build; verify its build provenance below before confirming SmartScreen, or use `cerium-host ui` above)_.
- **macOS (Apple silicon):** `Cerium-<version>-arm64.dmg` _(currently an unnotarized ad-hoc indie build; verify its build provenance below before allowing it once in **System Settings → Privacy & Security**)_.

Every desktop build and CLI archive is compiled in public GitHub Actions with a verifiable [SLSA build provenance attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations). Verify any download before bypassing OS Gatekeeper or SmartScreen warnings:

```sh
gh attestation verify <downloaded-file> -R CeriumHQ/cerium
```

Discord Rich Presence is available when `CERIUM_DISCORD_CLIENT_ID` holds the public Discord application's ID. A `cerium` Rich Presence asset on that application supplies the logo. Without the variable, the Discord option stays hidden.

### Run 24/7 on a server & control from your phone

Turn any workstation, Mac mini, or VPS into an always-on agent host (`systemd` on Linux, `launchd` on macOS, scheduled task on Windows):

```sh
cerium-host login --name "Home server"
cerium-host service install
cerium-host status
```

Over SSH, `cerium-host login` automatically switches to manual code handoff (`--no-browser`). Update anytime with `cerium-host update` (or remotely from **Settings → Updates**), pass `--nightly` for nightly builds, or launch the desktop app on the same machine to attach straight to the running daemon. Full CLI reference in [`apps/cli/README.md`](apps/cli/README.md).

---

## Works with the harnesses you already pay for

Install any of these locally and sign in as usual. Cerium detects them automatically, never reads your provider tokens or API keys, and puts no proxy in front of your providers. Your use of each harness remains subject to that provider's own Terms of Service and subscription rules.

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
<summary>Per-harness notes</summary>

- **Antigravity** requires CLI 1.5.0+, runs work threads with your existing MCP config enabled, and cannot enforce read-only mode (so it is unavailable for chat threads). Cerium directs it to delegate over the MCP bus, though its CLI has no flag to disable native subagents.
- **GitHub Copilot** uses manual approval prompts in Auto mode. It imports local CLI sessions and supports thread forks, `/btw`, and manual compaction. Hub server and skill switches apply across projects.
- **Cursor** uses the local Agent SDK's workspace-scoped sessions. The standalone Cursor CLI keeps a separate chat history. Cursor's Hub server switches apply per project.
- **Devin** runs each session on a copy of your Devin settings with native subagents turned off, so helpers coordinate over Cerium's MCP bus. Devin has no appendable system prompt over ACP, so Cerium's instructions open a thread's first turn.
- **Grok Build** supports turn-boundary forks, private side questions, compaction, and background command cancellation. The Hub shows MCP connection status and tools while a Grok Build session is open with your MCP servers enabled.
- **Muse Code** supports native thread forks and exposes configured MCP servers and skills in the Hub. On Windows, it runs commands with Full access only, as `muse serve` cannot sandbox commands there.
- **OpenCode** answers `/btw` from the session's context. OpenCode 2.3.2+ also surfaces background shell jobs and supports stopping running jobs.

</details>

<details>
<summary>Architecture &amp; build from source</summary>

<br />

```mermaid
flowchart LR
  UI["Cerium UI<br/>(Desktop, Browser, or Phone)"] <-- "RPC over WebSocket / Relay" --> Backend["Cerium backend<br/>(Desktop or cerium-host)"]
  Backend --> Store[("SQLite<br/>event log")]
  Backend --> Harnesses["Local harnesses<br/>(Claude, Codex, Cursor, OpenCode,<br/>Muse, Antigravity, Copilot, Grok, Devin)"]
  Harnesses <-. "Injected MCP bus:<br/>spawn, message, stop" .-> Backend
```

Adapters normalize each harness's protocol (SDK, JSON-RPC, or ACP) into one append-only local SQLite event log. Cerium runs no custom agent loop of its own: agents coordinate strictly through an injected local MCP server, keeping every subagent visible and inspectable inside the thread.

Requires [Node.js](https://nodejs.org) 24.11+ and [Bun](https://bun.sh) 1.4+:

```sh
git clone https://github.com/CeriumHQ/cerium.git
cd cerium
bun install
bun run dev      # backend, UI, and desktop window (--browser for browser UI only)
bun run verify   # format, lint, typecheck, and tests
```

</details>

---

## Privacy, security & license

- **Local-first, no usage analytics:** Threads stay in local SQLite and each harness talks directly to its own provider. No usage analytics or ad tracking.
- **Optional remote sync:** Only used if you sign in to steer machines from your phone; TLS protects each connection to the relay, which stores synced thread history, drafts, and tasks (not end-to-end encrypted) and forwards live requests ([Privacy Policy](https://cerium.nonlooped.xyz/privacy/) · [Terms of Service](https://cerium.nonlooped.xyz/terms/)).
- **Optional scrubbed crash reports:** Anonymous crash reports are off by default in packaged desktop builds, scrubbed before sending ([`apps/desktop/src/scrub.ts`](apps/desktop/src/scrub.ts)), and only sent if you turn them on in **Settings → General**.
- **Apache 2.0:** Free and open source under the [Apache License 2.0](LICENSE) with bundled third-party attributions in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Contributions welcome ([CONTRIBUTING.md](CONTRIBUTING.md)); report vulnerabilities privately via [GitHub Security Advisories](https://github.com/CeriumHQ/cerium/security/advisories/new) ([SECURITY.md](SECURITY.md)).

<sub>Cerium is an independent project, not affiliated with or endorsed by Anthropic, OpenAI, Anysphere, Anomaly, Meta, Google, GitHub, xAI, or Cognition.</sub>
