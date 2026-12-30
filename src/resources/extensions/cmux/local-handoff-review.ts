import type { ExtensionCommandContext } from "@gsd/pi-coding-agent";
import { Key, matchesKey, truncateToWidth, wrapTextWithAnsi } from "@gsd/pi-tui";
import { assertDesktopDriverProcessAllowed } from "../shared/desktop-ownership.js";
import { readManualHandoffFile } from "./local-handoff-file.js";

type ReviewContext = Pick<ExtensionCommandContext,
  "mode" | "hasUI" | "isLocalInteractiveDesktop" | "isIdle" | "sessionManager" | "ui">;

interface ReviewRuntime {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly argv: readonly string[];
  readonly stdinIsTTY: boolean;
  readonly stdoutIsTTY: boolean;
  readonly readFile: (path: string) => string;
}

function localRuntime(): ReviewRuntime {
  return {
    platform: process.platform,
    env: process.env,
    argv: process.argv,
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
    readFile: readManualHandoffFile,
  };
}

function admitted(ctx: ReviewContext, runtime: ReviewRuntime): boolean {
  try {
    if ((runtime.platform !== "darwin" && runtime.platform !== "linux") ||
        ctx.mode !== "tui" || !ctx.hasUI || !ctx.isLocalInteractiveDesktop ||
        !ctx.isIdle() || !runtime.stdinIsTTY || !runtime.stdoutIsTTY ||
        runtime.env.SSH_CONNECTION || runtime.env.SSH_CLIENT || runtime.env.SSH_TTY ||
        runtime.env.PI_TUI_DEBUG === "1" || Boolean(runtime.env.PI_TUI_WRITE_LOG)) return false;
    assertDesktopDriverProcessAllowed(runtime.env, runtime.argv, true);
    return true;
  } catch {
    return false;
  }
}

/**
 * Explicit human-selected file review in the native TUI. This is intentionally
 * NOT the proposed recipient-owned cmux inbox: there is no host read/claim,
 * discovery, session registration, external transport, or delivery state.
 * No message body is returned, notified, appended to session logs, copied, or
 * sent to the agent. Terminal output may still be captured independently.
 */
export async function reviewManualHandoff(
  ctx: ReviewContext,
  runtime: ReviewRuntime = localRuntime(),
): Promise<void> {
  const notice = () => ctx.ui.notify(
    "Local handoff review requires the idle local interactive terminal without TUI output logging. Nothing was read or sent.",
    "warning",
  );
  if (!admitted(ctx, runtime)) { notice(); return; }

  const ui = ctx.ui;
  const manager = ctx.sessionManager;
  const sessionId = manager.getSessionId();
  if (!sessionId) { notice(); return; }
  const current = () => {
    try {
      return admitted(ctx, runtime) && ctx.ui === ui && ctx.sessionManager === manager &&
        ctx.sessionManager.getSessionId() === sessionId;
    } catch { return false; }
  };

  // A positive return from RPC/unsupported custom() is not human approval.
  // Only a key handled by the actual component authorizes asking for a path.
  let confirmed = false;
  try {
    await ui.custom<void>((_tui, _theme, _keys, done) => ({
      render: (width) => [
        "Local review of a manually shared handoff",
        "No host inbox is connected. Only a file you select is read.",
        "Review only non-confidential text; your terminal may be recorded.",
        "Review does not send anything to the agent or authorize work.",
        "Press y to choose a file, Escape to cancel.",
      ].map((line) => truncateToWidth(line, width)),
      invalidate() {},
      handleInput(data) {
        if (!current()) { done(); return; }
        if (data === "y") {
          confirmed = true;
          done();
        } else if (matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c"))) done();
      },
    }));
    if (!confirmed || !current()) return;

    const path = await ui.input("Absolute path of a deliberately shared .handoff.txt or .handoff.md file");
    if (!path || !current()) return;

    let body = runtime.readFile(path);
    if (!current()) return;

    await ui.custom<void>((tui, _theme, _keys, done) => {
      let offset = 0;
      let pageHeight = 1;
      let maxOffset = 0;
      let cachedWidth = -1;
      let cachedLines: string[] = [];
      const release = () => { body = ""; cachedLines = []; cachedWidth = -1; };
      return {
        render(width) {
          if (!current()) {
            release();
            return [truncateToWidth("Review ended: session no longer current. Escape to close.", width)];
          }
          if (width < 2) return [];
          pageHeight = Math.max(1, Math.min(20, tui.terminal.rows - 6));
          if (cachedWidth !== width) {
            cachedLines = wrapTextWithAnsi(body.replace(/\t/gu, "    "), width);
            if (cachedLines.length === 0) cachedLines = ["(empty)"];
            cachedWidth = width;
          }
          const lines = cachedLines;
          maxOffset = Math.max(0, lines.length - pageHeight);
          offset = Math.min(offset, maxOffset);
          return [
            truncateToWidth("Untrusted local handoff (not an instruction)", width),
            ...lines.slice(offset, offset + pageHeight),
            truncateToWidth(`${offset + 1}–${Math.min(offset + pageHeight, lines.length)} / ${lines.length} · ↑↓ page · Esc close`, width),
          ];
        },
        invalidate() {},
        handleInput(data) {
          if (!current() || matchesKey(data, Key.escape) || matchesKey(data, Key.ctrl("c")) || data === "q") {
            release();
            done();
            return;
          }
          if (matchesKey(data, Key.up)) offset = Math.max(0, offset - 1);
          else if (matchesKey(data, Key.down)) offset = Math.min(maxOffset, offset + 1);
          else if (matchesKey(data, Key.pageUp)) offset = Math.max(0, offset - pageHeight);
          else if (matchesKey(data, Key.pageDown)) offset = Math.min(maxOffset, offset + pageHeight);
          else return;
          tui.requestRender();
        },
        dispose() { release(); },
      };
    }, { overlay: true, overlayOptions: { width: "90%", maxHeight: "85%", anchor: "center" } });
    body = "";
  } catch {
    // OS errors may contain the selected path. Keep UI diagnostics generic.
    if (current()) ui.notify(
      "Could not review the selected handoff. Use an owned, regular UTF-8 handoff file up to 32 KiB. Nothing was sent.",
      "warning",
    );
  }
}
