import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { isAbsolute } from "node:path";

const MAX_HANDOFF_BYTES = 32 * 1024;
const INVALID_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\p{Bidi_Control}]/u;

/**
 * A manually shared text artifact, not a cmux transport or recipient credential.
 * Never discover files, follow the final symlink, or open special files.
 */
export function readManualHandoffFile(path: string): string {
  if (
    process.platform !== "darwin" && process.platform !== "linux" ||
    typeof process.getuid !== "function" ||
    !isAbsolute(path) || !/\.handoff\.(?:txt|md)$/u.test(path) ||
    !constants.O_NOFOLLOW || !constants.O_NONBLOCK
  ) {
    throw new Error("Handoff file unavailable.");
  }

  const selected = lstatSync(path);
  if (!selected.isFile() || selected.uid !== process.getuid() || (selected.mode & 0o022) !== 0 ||
      selected.size > MAX_HANDOFF_BYTES) {
    throw new Error("Handoff file unavailable.");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.dev !== selected.dev || before.ino !== selected.ino ||
        before.uid !== process.getuid() || (before.mode & 0o022) !== 0 ||
        before.size > MAX_HANDOFF_BYTES) {
      throw new Error("Handoff file unavailable.");
    }

    const buffer = Buffer.alloc(MAX_HANDOFF_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset, buffer.length - offset, null);
      if (read === 0) break;
      offset += read;
    }
    const after = fstatSync(fd);
    if (offset > MAX_HANDOFF_BYTES || offset !== before.size ||
        after.size !== before.size || after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs || after.mode !== before.mode || after.uid !== before.uid) {
      throw new Error("Handoff file changed or is too large.");
    }

    const body = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset))
      .replace(/\r\n/gu, "\n");
    if (INVALID_TEXT.test(body)) throw new Error("Handoff file is not safe plain text.");
    return body;
  } finally {
    closeSync(fd);
  }
}
