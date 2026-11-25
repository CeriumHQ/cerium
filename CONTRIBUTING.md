# Contributing to Cerium

Bug reports, harness adapter improvements, UI fixes, and pull requests are welcome.

## Local setup

Requires [Node.js](https://nodejs.org) 24.11+ and [Bun](https://bun.sh) 1.4+.

```sh
git clone https://github.com/CeriumHQ/cerium.git
cd cerium
bun install
bun run dev      # backend, UI, and desktop window (or --browser for browser UI only)
```

To work on the website (`apps/site`):

```sh
bun run --cwd apps/site dev
```

To build the headless CLI (`apps/cli`):

```sh
bun run build:cli
```

## Verification before opening a PR

Run the full local verification suite:

```sh
bun run verify   # format, lint, typecheck, and tests
```

If your changes touch `.github/`, also run:

```sh
bun run lint:workflows
```

## Commit messages & changelog

- Every commit message must be a **single Conventional Commits subject line** (`feat(ui): ...`, `fix(cli): ...`) with no body and no trailers. The pre-push hook and CI reject multi-line messages.
- For user-facing changes, add a bullet under the existing `### Added`, `### Changed`, `### Fixed`, or `### Removed` heading in `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md).

## Security

Please report security issues privately through [GitHub Security Advisories](https://github.com/CeriumHQ/cerium/security/advisories/new). See [SECURITY.md](SECURITY.md) for details.
