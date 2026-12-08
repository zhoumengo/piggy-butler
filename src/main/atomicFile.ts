import { closeSync, copyFileSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";

export function writeFileAtomically(destination: string, content: string | Uint8Array, temporaryPath?: string): void {
  publishFile(destination, (temporary) => writeFileSync(temporary, content), temporaryPath);
}

export function copyFileAtomically(source: string, destination: string): void {
  publishFile(destination, (temporary) => copyFileSync(source, temporary));
}

/** Keep the destination intact until the complete file is ready on the same volume. */
function publishFile(destination: string, write: (temporary: string) => void, temporaryPath?: string): void {
  const temporary = temporaryPath ?? path.join(path.dirname(destination), ".ledger-" + randomUUID() + ".tmp");
  closeSync(openSync(temporary, temporaryPath ? "w" : "wx", 0o600));
  try {
    write(temporary);
    renameSync(temporary, destination);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}
