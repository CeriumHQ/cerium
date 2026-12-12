import { join } from "node:path";

import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite-plus";

/** Removes light-mode token blocks when bundling the dark-only site, leaving apps/ui's stylesheets untouched. */
function stripLightThemeBlocks(css: string): string {
  let out = "";
  let i = 0;
  const marker = '[data-theme="light"]';
  while (i < css.length) {
    const hit = css.indexOf(marker, i);
    if (hit === -1) {
      out += css.slice(i);
      break;
    }
    // Walk back to the start of this rule's selector (after the previous `}`, `*/`, or start of file).
    let start = hit;
    while (start > i && css[start - 1] !== "}" && css[start - 1] !== ";") start--;
    const open = css.indexOf("{", hit);
    if (open === -1) {
      out += css.slice(i);
      break;
    }
    let depth = 1;
    let end = open + 1;
    while (end < css.length && depth > 0) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}") depth--;
      end++;
    }
    out += css.slice(i, start);
    i = end;
  }
  return out;
}

const darkOnlyTokens = (): Plugin => ({
  name: "cerium-site-dark-only-tokens",
  enforce: "pre",
  transform(code, id) {
    if (/[\\/]apps[\\/]ui[\\/]src[\\/]styles[\\/](tokens|themes)\.css$/.test(id)) {
      return { code: stripLightThemeBlocks(code), map: null };
    }
    return undefined;
  },
});

/** Preloads the primary Latin fonts and the home page's hero screenshot to shorten the LCP critical path. */
const preloadCriticalAssets = (): Plugin => ({
  name: "cerium-site-preload-critical",
  transformIndexHtml: {
    order: "post",
    handler(_html, ctx) {
      if (!ctx.bundle) return [];
      const tags: Array<HtmlTagDescriptor> = [];
      const files = Object.keys(ctx.bundle);
      for (const pattern of [
        /^assets\/anybody-latin-wdth-normal-.*\.woff2$/,
        /^assets\/red-hat-text-latin-wght-normal-.*\.woff2$/,
      ]) {
        const match = files.find((file) => pattern.test(file));
        if (match) {
          tags.push({
            tag: "link",
            attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: "", href: `/${match}` },
            injectTo: "head",
          });
        }
      }
      if (ctx.path === "/index.html") {
        const desktop = files.find((file) => /^assets\/thread-cerium-(?!phone-).+\.webp$/.test(file));
        const phone = files.find((file) => /^assets\/thread-cerium-phone-.+\.webp$/.test(file));
        if (desktop) {
          tags.push({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "image",
              type: "image/webp",
              fetchpriority: "high",
              media: "(min-width: 701px)",
              href: `/${desktop}`,
            },
            injectTo: "head",
          });
        }
        if (phone) {
          tags.push({
            tag: "link",
            attrs: {
              rel: "preload",
              as: "image",
              type: "image/webp",
              fetchpriority: "high",
              media: "(max-width: 700px)",
              href: `/${phone}`,
            },
            injectTo: "head",
          });
        }
      }
      return tags;
    },
  },
});

// Cerium's website: the home page, /downloads/, /remote/, /guides/*, /privacy/, and /terms/, static, built to dist/.
// Its own port keeps it clear of the UI's dev server.
export default defineConfig({
  plugins: [darkOnlyTokens(), preloadCriticalAssets()],
  build: {
    target: "es2022",
    cssTarget: ["chrome119", "safari16.4", "firefox128"],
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
