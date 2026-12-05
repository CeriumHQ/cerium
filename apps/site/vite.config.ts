import { join } from "node:path";

import { defineConfig } from "vite-plus";

// Cerium's website: the home page, /downloads/, /remote/, /guides/*, /privacy/, and /terms/, static, built to dist/.
// Its own port keeps it clear of the UI's dev server.
export default defineConfig({
  build: {
    target: "es2022",
    rolldownOptions: {
      input: {
        home: join(import.meta.dirname, "index.html"),
        downloads: join(import.meta.dirname, "downloads", "index.html"),
        remote: join(import.meta.dirname, "remote", "index.html"),
        privacy: join(import.meta.dirname, "privacy", "index.html"),
        terms: join(import.meta.dirname, "terms", "index.html"),
        guides: join(import.meta.dirname, "guides", "index.html"),
        guideEffortRouter: join(import.meta.dirname, "guides", "effort-router", "index.html"),
        guideTeams: join(import.meta.dirname, "guides", "teams", "index.html"),
        guideComputerUse: join(import.meta.dirname, "guides", "universal-computer-use", "index.html"),
        guideClaudeCodex: join(import.meta.dirname, "guides", "claude-code-and-codex", "index.html"),
        guideAde: join(import.meta.dirname, "guides", "multi-agent-ade", "index.html"),
        guideRateLimit: join(import.meta.dirname, "guides", "claude-code-to-codex-rate-limit", "index.html"),
        guideCiWorktree: join(
          import.meta.dirname,
          "guides",
          "fix-failing-github-actions-ci-worktree",
          "index.html",
        ),
        guideCodexReview: join(import.meta.dirname, "guides", "codex-review-claude-code-diffs", "index.html"),
      },
    },
  },
  server: { port: 5190 },
  preview: { port: 5191 },
});
