import { MEDIA_PREFIX } from "../web/serviceWorker.ts";

/** Starts a browser download while the user's tap is still active. */
export const downloadUrl = (url: string, name: string) => {
  const link = document.createElement("a");
  // Native downloads can bypass the service worker. Navigate to an attachment response so the
  // worker supplies the streaming body and the browser hands it straight to its download manager.
  if (url.startsWith(MEDIA_PREFIX)) link.href = url + "?download";
  else {
    const image = /^data:(image\/[\w.+-]+);base64,/i.exec(url);
    if (image) {
      // Keep a large base64 URL out of the browser's navigation and download IPC.
      const parts: Blob[] = [];
      const chars = 128 * 1024;
      for (let start = image[0].length; start < url.length; start += chars) {
        const block = atob(url.slice(start, start + chars));
        parts.push(new Blob([Uint8Array.from(block, (char) => char.charCodeAt(0))]));
      }
      const objectUrl = URL.createObjectURL(new Blob(parts, { type: image[1]! }));
      link.href = objectUrl;
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } else {
      link.href = url;
    }
    link.download = name;
  }
  link.click();
};
