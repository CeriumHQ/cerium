import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createReadStream, statSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { createServer, request, STATUS_CODES, type IncomingMessage, type ServerResponse } from "node:http";
import { isIP, type Socket } from "node:net";
import { extname, join, relative, sep } from "node:path";
import { pipeline, type Duplex } from "node:stream";
import { hostName, isLoopbackName } from "@cerium/protocol";
import { readRuntimeConnection } from "@cerium/backend/runtime";

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".json": "application/json",
  ".wasm": "application/wasm",
};

const equal = (value: string | undefined | null, expected: string) => {
  const bytes = Buffer.from(value ?? "");
  const secret = Buffer.from(expected);
  return bytes.length === secret.length && timingSafeEqual(bytes, secret);
};

const authority = (host: string, port: number) =>
  new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`).host;

function proxyMedia(target: URL, incoming: IncomingMessage, response: ServerResponse) {
  const range = incoming.headers.range;
  const upstream = request(target, { method: incoming.method, headers: range ? { range } : {} }, (media) => {
    response.statusCode = media.statusCode ?? 502;
    for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const value = media.headers[name];
      if (value !== undefined) response.setHeader(name, value);
    }
    // A workspace file opened directly at /media must never run scripts in the UI's origin.
    response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
    pipeline(media, response, () => {});
  });
  upstream.on("error", () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  response.on("close", () => upstream.destroy());
  upstream.end();
}

/** Relay only the negotiated WebSocket handshake and frames. Cookies stay on the UI server. */
function proxySocket(target: URL, incoming: IncomingMessage, client: Duplex, head: Buffer) {
  const headers: Record<string, string> = { connection: "Upgrade", upgrade: "websocket" };
  for (const key of [
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-protocol",
  ]) {
    const value = incoming.headers[key];
    if (typeof value === "string") headers[key] = value;
  }
  const handshake = request(target, { headers });
  client.on("close", () => handshake.destroy());
  handshake.on("error", () => client.destroy());
  handshake.on("response", (res) => {
    res.resume();
    client.end(`HTTP/1.1 ${res.statusCode} Connection rejected\r\nConnection: close\r\n\r\n`);
  });
  handshake.on("upgrade", (res, remote, remoteHead) => {
    if (client.destroyed) return remote.destroy();
    const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
    for (const key of ["sec-websocket-accept", "sec-websocket-extensions", "sec-websocket-protocol"]) {
      const value = res.headers[key];
      if (typeof value === "string") lines.push(`${key}: ${value}`);
    }
    client.write(lines.join("\r\n") + "\r\n\r\n");
    if (remoteHead.length) client.write(remoteHead);
    if (head.length) remote.write(head);
    remote.on("error", () => client.destroy());
    remote.on("close", () => client.destroy());
    client.on("close", () => remote.destroy());
    client.pipe(remote);
    remote.pipe(client);
  });
  handshake.end();
}

export async function startLocalUi(options: {
  directory: string;
  dataDirectory: string;
  host: string;
  port: number | undefined;
  /**
   * Other names a browser may reach the UI by, on any port: a LAN name, a forwarded port's. An
   * origin, as `https://box.example`, is a reverse proxy's, which passes its own `Host` along.
   */
  allowHosts?: readonly string[];
}) {
  const { directory, dataDirectory, host } = options;
  const allowHosts = new Set<string>();
  /** The origin a browser sees behind each allowed proxy, by the `Host` the proxy passes. */
  const proxies = new Map<string, string>();
  for (const entry of options.allowHosts ?? []) {
    const origin = /^https?:\/\//i.test(entry) ? URL.parse(entry) : null;
    if (origin) proxies.set(origin.host, origin.origin);
    else {
      const name = hostName(entry);
      if (name !== undefined) allowHosts.add(name);
    }
  }
  // Relative build URLs must also resolve from a deep SPA route.
  const index = (await readFile(join(directory, "index.html"), "utf8")).replace(
    "<head>",
    '<head><base href="/">',
  );
  const files = new Map<string, string>();
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files.set("/" + relative(directory, file).split(sep).join("/"), file);
  }
  const bootstrap = randomBytes(32).toString("hex");
  const session = randomBytes(32).toString("hex");
  const publicHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  let port: number;
  // DNS rebinding sends the attacker's own name, so the Host must be one this computer answers to:
  // a loopback name on any port, as a tunnel or port forward gives it, the listening address or
  // the address the request reached, or a name the user allowed.
  const originFor = (req: IncomingMessage) => {
    const given = req.headers.host?.toLowerCase();
    const name = hostName(given);
    if (!given || name === undefined) return undefined;
    const proxied = proxies.get(given);
    if (proxied !== undefined) return proxied;
    if (isLoopbackName(name) || allowHosts.has(name)) return `http://${given}`;
    const local = req.socket.localAddress?.split("%")[0]?.replace(/^::ffff:(?=\d+\.)/, "");
    const allowed = [publicHost, ...(local ? [local] : [])].map((address) => authority(address, port));
    return allowed.includes(given) ? `http://${given}` : undefined;
  };
  const cookieName = () => `cerium_ui_${port}`;
  const authenticated = (req: IncomingMessage) =>
    req.headers.cookie?.split(";").some((item) => equal(item.trim(), `${cookieName()}=${session}`));
  const access = (req: IncomingMessage, origin: string) => {
    const site = req.headers["sec-fetch-site"];
    if (
      (site !== undefined && site !== "same-origin") ||
      (req.headers.origin && req.headers.origin !== origin)
    )
      return 403;
    return authenticated(req) ? 200 : 401;
  };
  const connectionFile = join(dataDirectory, "connection.json");
  let cachedLive:
    | {
        readonly checkedAt: number;
        readonly mtimeMs: number;
        readonly live: ReturnType<typeof readRuntimeConnection>;
      }
    | undefined;
  const currentConnection = () => {
    const now = Date.now();
    const stat = statSync(connectionFile, { throwIfNoEntry: false });
    const mtimeMs = stat?.mtimeMs ?? -1;
    if (
      cachedLive !== undefined &&
      cachedLive.live !== undefined &&
      cachedLive.mtimeMs === mtimeMs &&
      now - cachedLive.checkedAt < 1_500
    ) {
      return cachedLive.live;
    }
    const live = readRuntimeConnection(dataDirectory);
    cachedLive = { checkedAt: now, mtimeMs, live };
    return live;
  };
  function backend(url: URL, origin: string) {
    const live = currentConnection();
    if (!live) return { status: 503 } as const;
    // The browser gets a proxy credential scoped to this UI and daemon launch.
    const token = createHmac("sha256", session).update(live.token).digest("hex");
    if (url.pathname === "/__cerium/connection")
      return { connection: { url: `${origin.replace(/^http/, "ws")}/rpc`, token } } as const;
    if (!equal(url.searchParams.get("token"), token)) return { status: 401 } as const;
    const target = new URL(live.url);
    target.protocol = "http:";
    target.pathname = url.pathname;
    target.search = url.search;
    target.searchParams.set("token", live.token);
    return { target } as const;
  }
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const end = (status: number, body?: string) => res.writeHead(status).end(body);
    const origin = originFor(req);
    if (!origin) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      return end(
        403,
        `Cerium UI doesn't answer to this address. Open the URL cerium-host printed, at ${authority(publicHost, port)}, or start it with --allow-host <name>, or a proxy's https:// origin, to reach it by another name.`,
      );
    }
    const url = URL.parse(req.url ?? "", origin);
    if (!url || url.origin !== origin) return end(400);
    if (req.method !== "GET" && req.method !== "HEAD") return end(405);
    if (url.pathname === "/" && url.searchParams.has("token")) {
      if (!equal(url.searchParams.get("token"), bootstrap)) return end(401);
      res.setHeader(
        "Set-Cookie",
        `${cookieName()}=${session}; HttpOnly; SameSite=Strict; Path=/${origin.startsWith("https:") ? "; Secure" : ""}`,
      );
      res.setHeader("Location", "/");
      return end(303);
    }
    if (url.pathname === "/__cerium/connection" || url.pathname === "/media") {
      const status = access(req, origin);
      if (status !== 200) return end(status);
      try {
        const result = backend(url, origin);
        if (result.status) return end(result.status);
        if (result.target) return proxyMedia(result.target, req, res);
        res.setHeader("Content-Type", "application/json");
        return end(200, JSON.stringify(result.connection));
      } catch {
        return end(503);
      }
    }
    const path = url.pathname;
    const file = files.get(path);
    if (!file && (/^\/(?:__cerium|api|assets|media|rpc|remote)(?:\/|$)/.test(path) || extname(path)))
      return end(404);
    if (!file || path === "/index.html") {
      if (!authenticated(req)) return end(401, "Open the Cerium UI URL printed by cerium-host.");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Content-Type", mime[".html"]!);
      res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
      res.setHeader(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self' data:",
          "media-src 'self' blob:",
          `connect-src 'self' ${origin.replace(/^http/, "ws")}`,
          "worker-src 'self' blob:",
          "frame-src 'self'",
          "frame-ancestors 'none'",
          "base-uri 'self'",
          "object-src 'none'",
          "form-action 'none'",
        ].join("; "),
      );
      return end(200, index);
    }
    res.setHeader("Content-Type", mime[extname(file)] ?? "application/octet-stream");
    res.setHeader(
      "Cache-Control",
      /^\/assets\/.+-[\w-]{8}\.[\w]+$/.test(path) ? "public, max-age=31536000, immutable" : "no-cache",
    );
    if (path === "/artifact.html")
      res.setHeader("Content-Security-Policy", "sandbox allow-scripts allow-forms");
    if (req.method === "HEAD") return end(200);
    pipeline(createReadStream(file), res, () => {});
  });
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (req, client, head) => {
    client.on("error", () => client.destroy());
    const reject = (status: number) =>
      client.end(
        `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n`,
      );
    const origin = originFor(req);
    if (!origin) return reject(403);
    const status = access(req, origin);
    if (status !== 200) return reject(status);
    const url = URL.parse(req.url ?? "", origin);
    if (!url || url.origin !== origin || !["/rpc", "/remote"].includes(url.pathname)) return reject(404);
    if (req.method !== "GET" || req.headers.upgrade?.toLowerCase() !== "websocket") return reject(400);
    try {
      const result = backend(url, origin);
      if (!result.target) return reject(result.status ?? 400);
      proxySocket(result.target, req, client, head);
    } catch {
      reject(503);
    }
  });
  const listen = (at: number) => once(server.listen(at, host), "listening");
  try {
    await listen(options.port ?? 4317);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    if (options.port !== undefined)
      throw new Error(`UI port ${options.port} on ${host} is already in use.`, { cause: error });
    await listen(0);
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing UI listener address.");
  port = address.port;
  return {
    url: `http://${authority(publicHost, port)}/?token=${bootstrap}`,
    /** The same, through each allowed proxy. */
    proxied: [...proxies.values()].map((origin) => `${origin}/?token=${bootstrap}`),
    close: () => {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
