import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, get, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireDaemonLock } from "@cerium/backend/runtime";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { startLocalUi } from "../src/localUi.ts";

function read(url: URL, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    get(url, { headers }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
      res.on("error", reject);
    }).on("error", reject);
  });
}

describe("local browser UI", () => {
  let directory: string;
  let dataDirectory: string;
  let ui: Awaited<ReturnType<typeof startLocalUi>>;
  let url: URL;
  let cookie: string;
  let lock: ReturnType<typeof acquireDaemonLock> | undefined;
  const start = (port: number | undefined, allowHosts?: string[]) =>
    startLocalUi({
      directory,
      dataDirectory,
      host: "127.0.0.1",
      port,
      ...(allowHosts ? { allowHosts } : {}),
    });
  const page = (path: string, headers?: Record<string, string>) => read(new URL(path, url), headers);
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "cerium-ui-"));
    dataDirectory = join(directory, "data");
    await mkdir(join(directory, "assets"));
    await Promise.all([
      writeFile(join(directory, "index.html"), "<head></head><main>Cerium</main>"),
      writeFile(join(directory, "artifact.html"), "<p>Artifact</p>"),
      writeFile(join(directory, "assets", "ui-abcd1234.js"), "export {};"),
    ]);
    ui = await start(0);
    url = new URL(ui.url);
    cookie = (await read(url)).headers["set-cookie"]![0]!.split(";")[0]!;
  });
  afterEach(async () => {
    ui.close();
    lock?.release();
    lock = undefined;
    await rm(directory, { recursive: true, force: true });
  });
  it("exchanges the launch token for a strict session cookie and a clean location", async () => {
    const result = await read(url);
    expect(url.searchParams.get("token")).toMatch(/^[0-9a-f]{64}$/);
    expect(result).toMatchObject({
      status: 303,
      headers: { location: "/", "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
    expect(result.headers["set-cookie"]![0]).toContain("HttpOnly; SameSite=Strict; Path=/");
    expect(cookie).not.toContain(url.searchParams.get("token"));
    expect((await page("/")).status).toBe(401);
    expect((await page("/?token=bad")).status).toBe(401);
    expect((await page("/", { cookie })).status).toBe(200);
  });
  it("rejects unrelated Hosts, unsigned and cross-origin API requests", async () => {
    expect(await read(url, { host: `other.test:${url.port}` })).toMatchObject({
      status: 403,
      body: expect.stringContaining("--allow-host"),
    });
    expect((await read(url, { host: `localhost.other.test:${url.port}` })).status).toBe(403);
    for (const path of ["/__cerium/connection", "/media"]) {
      expect(await page(path)).toMatchObject({ status: 401, headers: { "cache-control": "no-store" } });
      for (const site of ["cross-site", "same-site", "none"])
        expect((await page(path, { cookie, "sec-fetch-site": site })).status).toBe(403);
      expect((await page(path, { cookie, origin: "null" })).status).toBe(403);
    }
  });
  it("answers to loopback names on any port, as tunnels and port forwards reach it", async () => {
    for (const host of [`localhost:${url.port}`, "localhost:8080", "127.0.0.1:9000", "[::1]:4317"]) {
      const result = await read(url, { host });
      expect(result.status).toBe(303);
      const session = result.headers["set-cookie"]![0]!.split(";")[0]!;
      expect((await page("/", { host, cookie: session })).status).toBe(200);
      expect(
        (await page("/__cerium/connection", { host, cookie: session, origin: `http://${host}` })).status,
      ).toBe(503);
    }
  });
  it("answers to names the user allowed", async () => {
    const allowing = await start(0, ["mybox.local"]);
    try {
      const at = new URL(allowing.url);
      expect((await read(at, { host: "MyBox.local:4317" })).status).toBe(303);
      expect((await read(at, { host: "other.local:4317" })).status).toBe(403);
    } finally {
      allowing.close();
    }
  });
  it("serves an allowed reverse proxy's HTTPS origin and keeps its requests same-origin", async () => {
    const proxied = await start(0, ["https://box.example"]);
    try {
      const at = new URL(proxied.url);
      const host = "box.example";
      const entered = await read(at, { host });
      expect(entered.status).toBe(303);
      expect(entered.headers["set-cookie"]![0]).toContain("; Secure");
      const session = entered.headers["set-cookie"]![0]!.split(";")[0]!;
      const page = await read(new URL("/", at), { host, cookie: session });
      expect(page.headers["content-security-policy"]).toContain("connect-src 'self' wss://box.example");
      const api = (origin: string) =>
        read(new URL("/__cerium/connection", at), {
          host,
          cookie: session,
          origin,
          "sec-fetch-site": "same-origin",
        });
      expect((await api("https://box.example")).status).toBe(503);
      expect((await api("http://box.example")).status).toBe(403);
      expect((await api("https://evil.example")).status).toBe(403);
      expect((await read(at, { host: "box.example:8443" })).status).toBe(403);
      expect(proxied.proxied).toEqual([`https://box.example/?token=${at.searchParams.get("token")}`]);
    } finally {
      proxied.close();
    }
  });
  it("serves the SPA, hashed assets and opaque artifact frame with suitable policies", async () => {
    expect(await page("/project/deep/path", { cookie })).toMatchObject({
      status: 200,
      body: expect.stringContaining('<base href="/">'),
      headers: {
        "cache-control": "no-cache",
        "content-security-policy": expect.stringContaining("frame-ancestors 'none'"),
      },
    });
    expect(await page("/assets/ui-abcd1234.js")).toMatchObject({
      status: 200,
      body: "export {};",
      headers: {
        "cache-control": expect.stringContaining("immutable"),
        "content-type": expect.stringContaining("javascript"),
      },
    });
    expect(await page("/artifact.html")).toMatchObject({
      status: 200,
      body: "<p>Artifact</p>",
      headers: {
        "content-type": expect.stringContaining("text/html"),
        "cache-control": "no-cache",
        "content-security-policy": "sandbox allow-scripts allow-forms",
      },
    });
    for (const path of ["/assets/missing", "/missing.css", "/__cerium/other", "/remote", "/rpc"])
      expect((await page(path, { cookie })).status).toBe(404);
  });
  it("requires the requested port, and can select an available port by default", async () => {
    await expect(start(Number(url.port))).rejects.toThrow(/already in use/);
    const first = await start(undefined);
    try {
      const second = await start(undefined);
      try {
        expect(new URL(second.url).port).not.toBe(new URL(first.url).port);
      } finally {
        second.close();
      }
    } finally {
      first.close();
    }
  });
  it("follows the lock and new daemon credentials for connections and media ranges", async () => {
    const api = () => page("/__cerium/connection", { cookie, "sec-fetch-site": "same-origin" });
    expect((await api()).status).toBe(503);
    const media = createServer((req, res) => {
      if (req.headers.range !== "bytes=1-2" || req.headers.cookie || req.url !== "/media?token=new&path=file")
        return res.writeHead(400).end();
      res
        .writeHead(206, {
          "accept-ranges": "bytes",
          "content-range": "bytes 1-2/8",
          "content-length": "2",
          "content-type": "video/mp4",
        })
        .end("bc");
    });
    media.listen(0, "127.0.0.1");
    await once(media, "listening");
    try {
      const publish = (port: number, token: string) => {
        lock = acquireDaemonLock(dataDirectory, { version: "1", name: "local" });
        lock.publishConnection({ url: `ws://127.0.0.1:${port}/rpc`, token, channel: "dev", rpcVersion: 1 });
      };
      publish(9999, "old");
      const first = JSON.parse((await api()).body);
      expect(first.url).toBe(`ws://${url.host}/rpc`);
      lock!.release();
      expect((await api()).status).toBe(503);
      publish((media.address() as AddressInfo).port, "new");
      const second = JSON.parse((await api()).body);
      expect(second.token).not.toBe(first.token);
      expect((await page(`/media?token=${first.token}`, { cookie })).status).toBe(401);
      expect(
        await page(`/media?token=${second.token}&path=file`, { cookie, range: "bytes=1-2" }),
      ).toMatchObject({
        status: 206,
        body: "bc",
        headers: { "content-range": "bytes 1-2/8", "content-type": "video/mp4", "cache-control": "no-store" },
      });
    } finally {
      media.close();
    }
  });
  it("authenticates both upgrade routes and preserves the negotiated socket stream", async () => {
    const routes: string[] = [];
    const backend = createServer();
    backend.on("upgrade", (req, socket) => {
      routes.push(req.url!);
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: fixture\r\n\r\n",
      );
      socket.once("data", (message) => socket.end(message));
    });
    backend.listen(0, "127.0.0.1");
    await once(backend, "listening");
    try {
      lock = acquireDaemonLock(dataDirectory, { version: "1", name: "local" });
      lock.publishConnection({
        url: `ws://127.0.0.1:${(backend.address() as AddressInfo).port}/rpc`,
        token: "live",
        channel: "dev",
        rpcVersion: 1,
      });
      const { token } = JSON.parse((await page("/__cerium/connection", { cookie })).body);
      const headers = { connection: "Upgrade", upgrade: "websocket" };
      expect((await page("/rpc", headers)).status).toBe(401);
      expect((await page("/remote", { ...headers, cookie, origin: "https://other.test" })).status).toBe(403);
      expect((await page("/rpc", { ...headers, cookie, "sec-fetch-site": "same-site" })).status).toBe(403);
      for (const path of [`/rpc?token=${token}`, `/remote?token=${token}&machine=host-1`]) {
        const req = get(new URL(path, url), { headers: { ...headers, cookie, origin: url.origin } });
        const [response, socket] = await once(req, "upgrade");
        expect(response.headers["sec-websocket-accept"]).toBe("fixture");
        socket.write(Buffer.from([0x82, 0x00]));
        const [responseBytes] = await once(socket, "data");
        expect(responseBytes).toEqual(Buffer.from([0x82, 0x00]));
        socket.destroy();
      }
      expect(routes).toEqual(["/rpc?token=live", "/remote?token=live&machine=host-1"]);
    } finally {
      backend.close();
    }
  });
});
