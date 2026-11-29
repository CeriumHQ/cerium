import { fitsRelayFrame, type RelayMessage } from "@cerium/protocol";

export interface RelayWriter {
  send(json: string): void;
}

/** False only when this frame cannot travel. Closing sockets are handled by their close handlers. */
export const sendJson = (socket: RelayWriter, json: string): boolean => {
  if (!fitsRelayFrame(json)) return false;
  try {
    socket.send(json);
  } catch {
    // The socket is closing.
  }
  return true;
};

export const send = (socket: RelayWriter, message: RelayMessage): void => {
  sendJson(socket, JSON.stringify(message));
};
