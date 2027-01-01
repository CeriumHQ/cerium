import react from "@astrojs/react";
import { defineConfig, fontProviders } from "astro/config";

const redHat = (name, cssVariable, file, weight, fallbacks) => ({
  name,
  cssVariable,
  provider: fontProviders.local(),
  fallbacks,
  options: {
    variants: [
      {
        src: [`@fontsource-variable/${file}/files/${file}-latin-wght-normal.woff2`],
        weight,
        style: "normal",
      },
    ],
  },
});

// Cerium's website: static, built to dist/, which the relay serves at its root (apps/relay/scripts/assets.ts).
// The relay answers /download and the addresses under it with the newest installers, so the page is /downloads/.
export default defineConfig({
  site: "https://cerium.nonlooped.xyz",
  trailingSlash: "always",
  // The relay has browsers keep what is under /assets/.
  build: { assets: "assets" },
  // Pages of the website before this one. Cerium's README on npm and older posts link to them.
  redirects: Object.fromEntries(
    [
      "remote",
      "guides",
      "guides/claude-code-and-codex",
      "guides/claude-code-to-codex-rate-limit",
      "guides/codex-review-claude-code-diffs",
      "guides/effort-router",
      "guides/fix-failing-github-actions-ci-worktree",
      "guides/multi-agent-ade",
      "guides/teams",
      "guides/universal-computer-use",
    ].map((old) => [`/${old}/`, "/"]),
  ),
  integrations: [react()],
  devToolbar: { enabled: false },
  // Its own port keeps it clear of the UI's dev server.
  server: { port: 5190 },
  fonts: [
    redHat("Red Hat Display", "--font-display", "red-hat-display", "300 900", ["system-ui", "sans-serif"]),
    redHat("Red Hat Text", "--font-sans", "red-hat-text", "300 700", ["system-ui", "sans-serif"]),
    redHat("Red Hat Mono", "--font-mono", "red-hat-mono", "300 700", ["ui-monospace", "monospace"]),
  ],
  markdown: { shikiConfig: { theme: "css-variables" } },
  vite: {
    resolve: { dedupe: ["react", "react-dom", "motion"] },
    build: { cssTarget: ["chrome123", "safari17.5", "firefox120"] },
  },
});
