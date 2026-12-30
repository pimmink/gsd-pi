import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@gsd/pi-coding-agent";
import type { Component } from "@gsd/pi-tui";
import { reviewManualHandoff } from "../../cmux/local-handoff-review.ts";
import { handleCmux } from "../commands-cmux.ts";

const BODY = "SYNTHETIC_HANDOFF_ONLY\n" + Array.from({ length: 30 }, (_, i) => `row-${i}`).join("\n");
type ReviewContext = Parameters<typeof reviewManualHandoff>[0];
type Runtime = NonNullable<Parameters<typeof reviewManualHandoff>[1]>;
type CustomFactory = Parameters<ExtensionCommandContext["ui"]["custom"]>[0];

function setup() {
  const calls = { custom: 0, path: 0, reads: 0, notices: [] as string[], renders: [] as string[][] };
  let session = "synthetic-session";
  let beforeInput: (() => void) | undefined;
  let beforeViewer: (() => void) | undefined;
  const runtime: Runtime = {
    platform: "linux", env: {}, argv: [], stdinIsTTY: true, stdoutIsTTY: true,
    readFile: (path) => { calls.reads++; assert.equal(path, "/synthetic/review.handoff.txt"); return BODY; },
  };
  const ctx = {
    mode: "tui", hasUI: true, isLocalInteractiveDesktop: true, isIdle: () => true,
    sessionManager: { getSessionId: () => session },
    ui: {
      notify: (message: string) => calls.notices.push(message),
      input: async () => { calls.path++; beforeInput?.(); return "/synthetic/review.handoff.txt"; },
      custom: async (factory: CustomFactory) => {
        calls.custom++;
        let done = false;
        if (calls.custom === 2) beforeViewer?.();
        const component = await factory(
          { terminal: { rows: 24 }, requestRender() {} } as never,
          {} as never, {} as never, () => { done = true; },
        ) as Component & { dispose?(): void };
        calls.renders.push([...component.render(80)]);
        if (calls.custom === 1) component.handleInput?.("y");
        else {
          component.handleInput?.("\x1b[6~");  // Page Down
          if (!done) {
            calls.renders.push([...component.render(80)]);
            component.handleInput?.("\x1b");  // Escape
          }
        }
        assert.equal(done, true);
        component.dispose?.();
      },
    },
  };
  return {
    ctx: ctx as unknown as ReviewContext, raw: ctx, runtime, calls,
    setSession: (value: string) => { session = value; },
    beforeInput: (callback: () => void) => { beforeInput = callback; },
    beforeViewer: (callback: () => void) => { beforeViewer = callback; },
  };
}

test("actual component consumes a human key before opening one file and displays escaped plaintext only", async () => {
  const f = setup();
  const result = await reviewManualHandoff(f.ctx, f.runtime);
  assert.equal(result, undefined);
  assert.equal(f.calls.reads, 1);
  assert.equal(f.calls.path, 1);
  assert.equal(f.calls.custom, 2);
  assert.doesNotMatch(f.calls.renders[0]!.join("\n"), /SYNTHETIC_HANDOFF_ONLY/);
  assert.match(f.calls.renders[1]!.join("\n"), /Untrusted local handoff/);
  assert.match(f.calls.renders[1]!.join("\n"), /SYNTHETIC_HANDOFF_ONLY/);
  assert.match(f.calls.renders[2]!.join("\n"), /row-29/);
  assert.deepEqual(f.calls.notices, []);
});

test("RPC, nonlocal, non-TTY, busy, remote, child and unsupported OS never ask for or read a file", async () => {
  const mutations: Array<(f: ReturnType<typeof setup>) => Runtime | void> = [
    (f) => { f.raw.mode = "rpc"; },
    (f) => { f.raw.hasUI = false; },
    (f) => { f.raw.isLocalInteractiveDesktop = false; },
    (f) => { f.raw.isIdle = () => false; },
    (f) => ({ ...f.runtime, stdinIsTTY: false }),
    (f) => ({ ...f.runtime, stdoutIsTTY: false }),
    (f) => ({ ...f.runtime, platform: "win32" }),
    (f) => ({ ...f.runtime, env: { SSH_CONNECTION: "synthetic" } }),
    (f) => ({ ...f.runtime, env: { PI_TUI_DEBUG: "1" } }),
    (f) => ({ ...f.runtime, env: { PI_TUI_WRITE_LOG: "synthetic" } }),
    (f) => ({ ...f.runtime, env: { GSD_SUBAGENT_CHILD: "1" } }),
    (f) => ({ ...f.runtime, env: { GSD_PARALLEL_WORKER: "1" } }),
    (f) => ({ ...f.runtime, env: { GSD_HEADLESS: "1" } }),
    (f) => ({ ...f.runtime, argv: ["node", "gsd", "--mode=rpc"] }),
  ];
  for (const mutate of mutations) {
    const f = setup();
    await reviewManualHandoff(f.ctx, mutate(f) ?? f.runtime);
    assert.deepEqual([f.calls.custom, f.calls.path, f.calls.reads], [0, 0, 0]);
  }
});

test("unsupported custom UI return cannot impersonate a human confirmation", async () => {
  const f = setup();
  f.raw.ui.custom = async () => true as never;
  await reviewManualHandoff(f.ctx, f.runtime);
  assert.equal(f.calls.path, 0);
  assert.equal(f.calls.reads, 0);
});

test("Escape, empty selection and session change before reading never read a file", async () => {
  const cancelled = setup();
  cancelled.raw.ui.custom = async (factory) => {
    const component = await factory({} as never, {} as never, {} as never, () => {});
    component.handleInput?.("\x1b");
  };
  await reviewManualHandoff(cancelled.ctx, cancelled.runtime);
  assert.equal(cancelled.calls.path, 0);
  assert.equal(cancelled.calls.reads, 0);

  const noPath = setup();
  noPath.raw.ui.input = async () => undefined as never;
  await reviewManualHandoff(noPath.ctx, noPath.runtime);
  assert.equal(noPath.calls.reads, 0);

  const switched = setup();
  switched.beforeInput(() => switched.setSession("replacement-session"));
  await reviewManualHandoff(switched.ctx, switched.runtime);
  assert.equal(switched.calls.reads, 0);
});

test("read response and overlay after session switch never display the handoff", async () => {
  const switched = setup();
  await reviewManualHandoff(switched.ctx, {
    ...switched.runtime,
    readFile: () => {
      switched.calls.reads++;
      switched.setSession("replacement-session");
      return BODY;
    },
  });
  assert.equal(switched.calls.custom, 1);
  assert.equal(switched.calls.reads, 1);
  assert.doesNotMatch(switched.calls.renders.flat().join("\n"), /SYNTHETIC_HANDOFF_ONLY/);

  const overlay = setup();
  overlay.beforeViewer(() => overlay.setSession("replacement-session"));
  await reviewManualHandoff(overlay.ctx, overlay.runtime);
  assert.equal(overlay.calls.custom, 2);
  assert.doesNotMatch(overlay.calls.renders.flat().join("\n"), /SYNTHETIC_HANDOFF_ONLY/);
});

test("read errors do not publish payload or sensitive path into notifications", async () => {
  const f = setup();
  await reviewManualHandoff(f.ctx, {
    ...f.runtime, readFile: () => { throw new Error("SYNTHETIC_PRIVATE_PATH_MARKER"); },
  });
  assert.equal(f.calls.custom, 1);
  assert.equal(f.calls.notices.length, 1);
  assert.doesNotMatch(f.calls.notices.join("\n"), /SYNTHETIC_PRIVATE_PATH_MARKER/);
});

test("registered cmux subcommand enters the actual explicit review path without a host", {
  skip: process.platform !== "darwin" && process.platform !== "linux",
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "gsd-local-review-command-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "note.handoff.txt");
  writeFileSync(file, BODY, { mode: 0o600 });

  // Exercise the real handler and file reader. These are synthetic desktop/TTY
  // capabilities, not a physical native UI acceptance or a real cmux socket.
  const snapshot = [process.stdin, process.stdout].map((stream) =>
    [stream, Object.getOwnPropertyDescriptor(stream, "isTTY")] as const);
  t.after(() => {
    for (const [stream, descriptor] of snapshot) {
      if (descriptor) Object.defineProperty(stream, "isTTY", descriptor);
      else Reflect.deleteProperty(stream, "isTTY");
    }
  });
  for (const [stream] of snapshot) Object.defineProperty(stream, "isTTY", {
    value: true, configurable: true, writable: true,
  });
  const denied = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY", "GSD_SUBAGENT_CHILD",
    "GSD_PARALLEL_WORKER", "GSD_HEADLESS", "PI_TUI_DEBUG", "PI_TUI_WRITE_LOG", "CMUX_WORKSPACE_ID", "CMUX_SURFACE_ID", "CMUX_SOCKET_PATH"];
  const old = Object.fromEntries(denied.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of denied) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  });
  for (const key of denied) delete process.env[key];

  const f = setup();
  f.raw.ui.input = async () => file;
  await handleCmux("inbox local-review", f.ctx as ExtensionCommandContext);
  assert.equal(f.calls.custom, 2);
  assert.match(f.calls.renders[1]!.join("\n"), /SYNTHETIC_HANDOFF_ONLY/);
  assert.deepEqual(f.calls.notices, []);
});
