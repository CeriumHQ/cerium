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
- If you add, remove, or upgrade runtime dependencies in `apps/ui`, `apps/site`, or bundled backend packages, run `bun run notices` to regenerate `THIRD_PARTY_NOTICES.md`.

## Licensing, provenance & AI-assisted contributions

- All contributions are submitted under the [Apache License 2.0](LICENSE) (see Section 5 of the license).
- By opening a pull request, you confirm that you have the right to submit the contribution — either as your own original work or under a license compatible with Apache 2.0 with required attributions preserved.
- AI-assisted contributions are welcome provided you understand, review, and test every line you submit, take responsibility for its correctness and licensing provenance, and disclose substantial AI assistance in your pull request description.

## Security

Please report security issues privately through [GitHub Security Advisories](https://github.com/CeriumHQ/cerium/security/advisories/new). See [SECURITY.md](SECURITY.md) for details.
