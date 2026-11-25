# Cerium Host

Run Cerium on a workstation, home server or VPS and select it in your Cerium account. Install the agent CLIs you want to use and sign in to them as the same OS user that runs this host.

## Install

Install a self-contained build (includes Node 24) on Linux, macOS, or Windows:

```sh
# Linux & macOS (x64, ARM64)
curl -fsSL https://cerium.nonlooped.xyz/install.sh | sh
```

```powershell
# Windows PowerShell (x64, ARM64)
irm https://cerium.nonlooped.xyz/install.ps1 | iex
```

Pass `--nightly` or `--version <v>` to `install.sh` (`sh -s -- --nightly`), or `-Nightly` / `-Version <v>` when invoking `install.ps1` as a script, to install a specific release. Or install from npm with Node 24.11 or later:

```sh
npm install -g @cerium/host
```

Then sign in and start the background service:

```sh
cerium-host login --name "Home server"
cerium-host service install
cerium-host status
```

Use `cerium-host login --no-browser` to sign in from another computer. Open the printed URL, confirm the device and paste the code into the original terminal. SSH sessions select this flow automatically. A local graphical session opens a browser and listens for its callback on loopback. If the Cerium desktop app is launched on the same machine using the default data directory, it automatically attaches to the running `cerium-host` daemon.

## Run and manage the host

```sh
cerium-host run --data-dir ~/.cerium-host --name "Build machine"
cerium-host service install --data-dir ~/.cerium-host
cerium-host status --data-dir ~/.cerium-host --json
cerium-host service logs -f
cerium-host service restart
cerium-host service stop
cerium-host service start
cerium-host service uninstall
cerium-host logout --data-dir ~/.cerium-host
```

Stop the host before changing its saved account, then start it again. Use the same data directory for sign-in and the daemon. The default is `~/.cerium`. Install and run under your own user account. Linux uses a systemd user unit and requests lingering for startup at boot. macOS uses a per-user LaunchAgent and Windows uses a scheduled task at user logon. Both need a signed-in OS session. Run the foreground command under your container's supervisor for a container installation.

`cerium-host update --check` checks GitHub Releases. Standalone installs use `cerium-host update` to verify the archive digest, activate the new version and restart an installed service. A manually started foreground process picks up the release the next time it starts. Use `--channel nightly` or select a specific release with `--version`. For npm installs, the command prints the npm upgrade command. From a connected Cerium device, you can also check and apply a standalone host update in Settings → Updates. The host restarts after its agents finish and you confirm the update. Run `cerium-host --help` for the full command list.

## Build from this checkout

```sh
bun run build:cli
bun run package:cli -- --target=linux-x64 --version=1.2.3 --out=./out
CERIUM_VERSION=1.2.3 bun run --cwd apps/cli build:npm
npm pack ./apps/cli/out/npm
```

The npm staging directory contains the bundled JavaScript, SQL migrations, license, and patched node-pty dependency. To publish that prepared directory use `npm publish ./apps/cli/out/npm --access public`.
