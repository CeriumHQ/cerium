import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";

/**
 * Replaces a small settings file atomically: a crash or a failure partway through leaves either the
 * old file or the new one, never half of one. The temporary file sits beside it so the rename stays
 * on the same filesystem.
 */
export const writeFileAtomicSync = (file: string, contents: string): void => {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, contents);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
  } catch (error) {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The original write or rename failure is the one the caller needs.
    }
    throw error;
  }
};
