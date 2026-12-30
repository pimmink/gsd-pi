import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";
import { assertDesktopDriverProcessAllowed } from "../shared/desktop-ownership.js";

type DesktopContext = { hasUI: boolean; isLocalInteractiveDesktop: boolean };
/** Reuse the host-derived desktop admission signal, never ambient caller IDs alone.
 * This is a conservative command admission check, not authentication or a driver lease.
 */
export function canInspectLocalCmux(
  ctx: DesktopContext,
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
  platform: NodeJS.Platform = process.platform,
  stdinTTY: boolean | undefined = process.stdin.isTTY,
  stdoutTTY: boolean | undefined = process.stdout.isTTY,
): boolean {
  if (ctx.hasUI !== true || ctx.isLocalInteractiveDesktop !== true ||
      platform !== "darwin" || stdinTTY !== true || stdoutTTY !== true) return false;
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY ||
      Object.keys(env).some(key => key.startsWith("CMUX_REMOTE_") && Boolean(env[key]))) return false;
  try {
    assertDesktopDriverProcessAllowed(env, argv, ctx.isLocalInteractiveDesktop);
    return true;
  } catch {
    return false;
  }
}

export type Surface = { id: string; type: string; url?: string };
type Scope = { window: string; workspace: string; caller: string; session: string };
export type Topology = { scope: Scope; surfaces: Surface[] };
type Config = { enabled: boolean; available: boolean; cliAvailable: boolean; workspaceId?: string; surfaceId?: string; socketPath: string };
type JsonRunner = (args: string[]) => unknown;
const uuid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
export const stableSurfaceId = uuid;
const obj = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const arr = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
function resolveScope(raw: unknown, config: Config, session: string): Scope | null {
  const caller = obj(obj(raw)?.caller);
  const window = uuid(caller?.window_id);
  const workspace = uuid(caller?.workspace_id);
  const surface = uuid(caller?.surface_id);
  if (!session || !window || !workspace || !surface || workspace !== uuid(config.workspaceId) ||
      surface !== uuid(config.surfaceId) || caller?.surface_type !== "terminal") return null;
  return { window, workspace, caller: surface, session };
}
export function readOwnedTopology(config: Config, session: () => string, run: JsonRunner): Topology | null {
  if (!config.enabled || !config.available || !config.cliAvailable || !uuid(config.workspaceId) || !uuid(config.surfaceId)) return null;
  try {
    const currentSession = session();
    if (!currentSession) return null;
    const scope = resolveScope(run(["--json", "--id-format", "both", "identify"]), config, currentSession);
    if (!scope) return null;
    const tree = obj(run(["--json", "--id-format", "both", "tree", "--workspace", scope.workspace]));
    const workspaces = arr(tree?.windows).flatMap(win => {
      const w = obj(win);
      return uuid(w?.id) === scope.window ? arr(w?.workspaces).filter(ws => uuid(obj(ws)?.id) === scope.workspace) : [];
    });
    if (workspaces.length !== 1) return null;
    const workspace = obj(workspaces[0]);
    const surfaces: Surface[] = [];
    const seen = new Set<string>();
    for (const pane of arr(workspace?.panes)) {
      // A global Dock pane may appear in a workspace tree but is not owned by it.
      const p = obj(pane);
      if (!p || p.dock_scope != null) continue;
      for (const raw of arr(p.surfaces)) {
        const s = obj(raw);
        const id = uuid(s?.id);
        if (!id || seen.has(id) || typeof s?.type !== "string") return null;
        seen.add(id);
        surfaces.push({ id, type: s.type, ...(typeof s.url === "string" ? { url: s.url } : {}) });
      }
    }
    if (!surfaces.some(s => s.id === scope.caller && s.type === "terminal")) return null;
    const after = resolveScope(run(["--json", "--id-format", "both", "identify"]), config, session());
    if (!after || after.session !== scope.session || after.window !== scope.window || after.workspace !== scope.workspace || after.caller !== scope.caller) return null;
    return { scope, surfaces };
  } catch {
    return null;
  }
}
function socketIdentity(path: string): string | null {
  try {
    const s = lstatSync(path, { bigint: true });
    return s.isSocket() && (typeof process.getuid !== "function" || s.uid === BigInt(process.getuid())) ? `${s.dev}:${s.ino}` : null;
  } catch { return null; }
}
/** No socket fallback, shell, raw stderr, focus, navigation, or mutation. */
export function createOwnedReader(config: Config, session: () => string, admitted: () => boolean, env: NodeJS.ProcessEnv = process.env): () => Topology | null {
  return () => {
    if (!admitted() || !config.enabled || !config.available || !config.cliAvailable) return null;
    const socket = env.CMUX_SOCKET_PATH;
    if (!socket || !isAbsolute(socket) || socket !== config.socketPath) return null;
    const token = socketIdentity(socket);
    if (!token) return null;
    const result = readOwnedTopology(config, session, args => {
      if (!admitted() || socketIdentity(socket) !== token) throw new Error("stale scope");
      const stdout = execFileSync("cmux", args, {
        encoding: "utf8", timeout: 3000, maxBuffer: 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...env, CMUX_QUIET: "1", CMUX_SOCKET_PATH: socket, CMUX_WORKSPACE_ID: config.workspaceId, CMUX_SURFACE_ID: config.surfaceId },
      });
      if (!admitted() || socketIdentity(socket) !== token) throw new Error("stale scope");
      return JSON.parse(stdout);
    });
    return admitted() && socketIdentity(socket) === token ? result : null;
  };
}
