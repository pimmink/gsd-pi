import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readManualHandoffFile } from "../../cmux/local-handoff-file.ts";

const supported = process.platform === "darwin" || process.platform === "linux";
function fixture(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "gsd-handoff-file-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("reads only explicit owned UTF-8 handoff, preserving text and normalizing CRLF", { skip: !supported }, (t) => {
  const file = join(fixture(t), "review.handoff.md");
  writeFileSync(file, "Synthetic review\r\n• next step\tα", { mode: 0o600 });
  assert.equal(readManualHandoffFile(file), "Synthetic review\n• next step\tα");
  assert.throws(() => readManualHandoffFile("review.handoff.md"));
  const notHandoff = file.replace(".handoff", "");
  writeFileSync(notHandoff, "NOT_A_HANDOFF", { mode: 0o600 });
  assert.throws(() => readManualHandoffFile(notHandoff));
});

test("rejects a final symlink, directory, FIFO and externally writable file", { skip: !supported }, (t) => {
  const dir = fixture(t);
  const target = join(dir, "source.handoff.txt");
  writeFileSync(target, "synthetic", { mode: 0o600 });
  const link = join(dir, "link.handoff.txt");
  symlinkSync(target, link);
  assert.throws(() => readManualHandoffFile(link));

  const directory = join(dir, "directory.handoff.txt");
  mkdirSync(directory);
  assert.throws(() => readManualHandoffFile(directory));

  const fifo = join(dir, "pipe.handoff.txt");
  execFileSync("mkfifo", [fifo], { timeout: 1000 });
  assert.throws(() => readManualHandoffFile(fifo));

  chmodSync(target, 0o622);
  assert.throws(() => readManualHandoffFile(target));
});

test("bounds reads at 32KiB and refuses invalid UTF-8, ANSI and bidi controls", { skip: !supported }, (t) => {
  const file = join(fixture(t), "review.handoff.txt");
  writeFileSync(file, "x".repeat(32 * 1024), { mode: 0o600 });
  assert.equal(Buffer.byteLength(readManualHandoffFile(file)), 32 * 1024);
  writeFileSync(file, "x".repeat(32 * 1024 + 1));
  assert.throws(() => readManualHandoffFile(file));
  for (const payload of [Buffer.from([0xc3, 0x28]), Buffer.from("\x1b]52;abc\x07"),
    Buffer.from("abc\rdef"), Buffer.from("abc\u202edef"), Buffer.from("abc\u200fdef"), Buffer.from("abc\u061cdef")]) {
    writeFileSync(file, payload);
    assert.throws(() => readManualHandoffFile(file));
  }
});

test("returns a valid empty handoff", { skip: !supported }, (t) => {
  const file = join(fixture(t), "empty.handoff.txt");
  writeFileSync(file, "", { mode: 0o600 });
  assert.equal(readManualHandoffFile(file), "");
});
