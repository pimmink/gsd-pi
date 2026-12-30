import type { Topology } from "./readonly-topology.js";
import { localOrigin } from "./preview-evidence.js";
export const layoutTemplates = { preview: ["browser"], review: ["terminal", "browser"] } as const;
export type LayoutName = keyof typeof layoutTemplates;
export type LayoutPlan = { version: 1; template: LayoutName; status: "ready" | "missing" | "invalid" | "unavailable"; slots: { type: "terminal" | "browser"; status: "attached" | "missing" }[] };
/** A reusable layout describes roles only. Bindings must be explicit, stable, current UUIDs.
 * Dry run never creates a shell, sends a command, moves/focuses a pane, or resolves another workspace.
 */
export function planLayout(topology: Topology | null, template: LayoutName, bindings: string[]): LayoutPlan {
  const types = Object.getOwnPropertyDescriptor(layoutTemplates, template)?.value as (typeof layoutTemplates)[LayoutName] | undefined;
  const result = (status: LayoutPlan["status"], slots: LayoutPlan["slots"] = []): LayoutPlan => ({ version: 1, template, status, slots });
  if (!types || bindings.length > types.length || bindings.some(id => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) return result("invalid");
  const ids = bindings.map(id => id.toLowerCase());
  if (new Set(ids).size !== ids.length) return result("invalid");
  if (!topology) return result("unavailable");
  if (ids.includes(topology.scope.caller)) return result("invalid");
  const slots = types.map((type, i) => {
    const id = ids[i];
    const matches = topology.surfaces.filter(s => s.id === id && s.type === type &&
      (type !== "browser" || (typeof s.url === "string" && localOrigin(s.url, false) !== null)));
    return { type, status: matches.length === 1 ? "attached" as const : "missing" as const };
  });
  return result(slots.every(s => s.status === "attached") ? "ready" : "missing", slots);
}
