/**
 * The web client's Content-Security-Policy: every script is the app's own. Artifact frames load
 * `artifact.html`, which brings a policy of its own.
 */
export const webContentPolicy = () =>
  [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    // GitHub's avatars, and the images in pull requests and issues, come from GitHub's own hosts;
    // the signed-in account's picture (Settings → Account) from Clerk's image host.
    "img-src 'self' data: blob: https://avatars.githubusercontent.com https://*.githubusercontent.com https://github.com https://img.clerk.com",
    // The file viewer plays a thread's sounds and videos from the bytes it read.
    "media-src 'self' blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
