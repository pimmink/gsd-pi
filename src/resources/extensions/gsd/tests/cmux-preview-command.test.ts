import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@gsd/pi-coding-agent";
import { handleCmux } from "../commands-cmux.ts";

test("actual preview command refuses remote, RPC or non-interactive context before CLI or preferences", async () => {
  const notices: string[] = [];
  const ctx = {
    hasUI: true,
    isLocalInteractiveDesktop: false,
    cwd: process.cwd(),
    ui: { notify: (message: string) => notices.push(message) },
    sessionManager: {
      getCwd: () => process.cwd(),
      getSessionId: () => { throw new Error("session must not be queried"); },
    },
  } as unknown as ExtensionCommandContext;
  await handleCmux("preview 10000000-0000-4000-8000-000000000004 http://127.0.0.1:3000", ctx);
  assert.deepEqual(notices, ["cmux inspection requires an explicit local interactive desktop command."]);
});
