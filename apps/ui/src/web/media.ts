import { byteRange } from "@cerium/rpc";

import { MEDIA_BLOCK, MEDIA_PREFIX, type MediaHead } from "./serviceWorker.ts";

/** The app version and controlling worker can change independently. A probe also names this
 * window, so resumed range requests find it even after the worker has restarted. */
const probes = new WeakMap<ServiceWorker, Promise<string | undefined>>();

async function mediaClient(signal: AbortSignal) {
  const sw = navigator.serviceWorker;
  if (!sw) return undefined;
  if (!sw.controller) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        sw.removeEventListener("controllerchange", done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, 2000);
      sw.addEventListener("controllerchange", done);
      signal.addEventListener("abort", done);
      if (signal.aborted) done();
    });
  }
  const controller = sw.controller;
  if (!controller || signal.aborted) return undefined;
  let probe = probes.get(controller);
  if (!probe) {
    probe = fetch(MEDIA_PREFIX + "probe", { cache: "no-store", signal: AbortSignal.timeout(2000) })
      .then((response) => response.headers.get("x-cerium-media-client") || undefined)
      .catch(() => undefined);
    probes.set(controller, probe);
  }
  return probe;
}

export interface MediaFile {
  size: number;
  type: string;
  name: string;
  read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
}

const files = new Map<string, { file: MediaFile; signal: AbortSignal }>();

function serveBlock(event: MessageEvent) {
  if (event.source !== navigator.serviceWorker.controller || event.data?.type !== MEDIA_PREFIX) return;
  const port = event.ports[0];
  if (!port) return;
  const found = files.get(event.data.key);
  const send = (value: unknown, transfer: Transferable[] = []) => {
    port.postMessage(value, transfer);
    port.close();
  };
  if (!found || found.signal.aborted) return send(null);
  const { file } = found;
  if ("range" in event.data) {
    const range = byteRange(event.data.range ?? undefined, file.size);
    const part = range._tag === "Part";
    const unsatisfiable = range._tag === "Unsatisfiable";
    return send({
      status: unsatisfiable ? 416 : part ? 206 : 200,
      type: file.type,
      size: file.size,
      offset: part ? range.start : 0,
      length: unsatisfiable ? 0 : part ? range.end - range.start + 1 : file.size,
    } satisfies MediaHead);
  }
  const { offset, length } = event.data;
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 1 ||
    length > MEDIA_BLOCK ||
    offset + length > file.size
  )
    return send(null);
  const controller = new AbortController();
  port.onmessage = () => controller.abort();
  void file.read(offset, length, AbortSignal.any([found.signal, controller.signal])).then(
    (bytes) => send(bytes, [bytes.buffer]),
    () => send(null),
  );
}

/** A file-scoped, unguessable URL. The request never gets to choose a machine or a path. */
export async function webMediaUrl(file: MediaFile, signal: AbortSignal): Promise<string | undefined> {
  const client = await mediaClient(signal);
  if (!client || signal.aborted) return undefined;
  const key = crypto.randomUUID();
  files.set(key, { file, signal });
  navigator.serviceWorker.addEventListener("message", serveBlock);
  signal.addEventListener(
    "abort",
    () => {
      files.delete(key);
    },
    { once: true },
  );
  return MEDIA_PREFIX + client + "/" + key + "/" + encodeURIComponent(file.name);
}
