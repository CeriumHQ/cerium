import type { Env } from "./env.ts";

/** The configured Clerk instance loads its UI from its own Frontend API host. */
const clerkSource = (publishableKey: string): string | undefined => {
  try {
    const host = atob(publishableKey.split("_")[2] ?? "").replace(/\$$/, "");
    return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : undefined;
  } catch {
    return undefined;
  }
};

// The sign-in document is bundled with the Worker. Every copy served carries this policy,
// including the canonical redirect from the old static-asset aliases.
export const linkPage = (request: Request, env: Env, html: string): Response => {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const url = new URL(request.url);
  const alias = url.pathname !== "/link";
  const response = new Response(alias || request.method === "HEAD" ? null : html, {
    status: alias ? 307 : 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
  if (alias) response.headers.set("Location", `/link${url.search}`);
  const clerk = clerkSource(env.CLERK_PUBLISHABLE_KEY);
  const sources = clerk === undefined ? "'self'" : `'self' ${clerk}`;
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "object-src 'none'",
      "form-action 'self'",
      `script-src ${sources} https://challenges.cloudflare.com https://*.protect.clerk.com`,
      `connect-src ${sources} https://*.protect.clerk.com:*`,
      `frame-src ${sources} https://challenges.cloudflare.com https://*.protect.clerk.com`,
      `img-src ${sources} data: https://img.clerk.com`,
      "style-src 'self' 'unsafe-inline'",
      "worker-src 'self' blob:",
    ].join("; "),
  );
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("Cache-Control", "no-store");
  return response;
};
