import type { Topology } from "./readonly-topology.js";

/** Only canonical literal loopback origins; no DNS aliases, credentials or opaque schemes. */
export function localOrigin(value: string, originOnly = true): string | null {
  if (value.length > 2048 || /[\s\\]/u.test(value)) return null;
  const match = /^(https?):\/\/(127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?(?=\/|\?|#|$)/.exec(value);
  if (!match || (originOnly && value !== match[0] && value !== match[0] + "/")) return null;
  try {
    const u = new URL(value);
    if (u.username || u.password || (originOnly && (u.pathname !== "/" || u.search || u.hash))) return null;
    return u.origin;
  } catch { return null; }
}
export type PreviewEvidence = { version: 1; kind: "local-preview"; status: "matched" | "unavailable" | "invalid-target" | "not-matched"; checked: "surface-origin-only" };
/** Metadata-only proof, not a visual UAT result. No URL, title, cookies, or session IDs emitted. */
export function previewEvidence(topology: Topology | null, surface: string, expectedOrigin: string): PreviewEvidence {
  const result = (status: PreviewEvidence["status"]): PreviewEvidence => ({ version: 1, kind: "local-preview", status, checked: "surface-origin-only" });
  const expected = localOrigin(expectedOrigin);
  if (!expected || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(surface)) return result("invalid-target");
  if (!topology) return result("unavailable");
  const targets = topology.surfaces.filter(s => s.id === surface.toLowerCase() && s.type === "browser");
  if (targets.length !== 1) return result("not-matched");
  const observed = targets[0].url;
  return result(observed && localOrigin(observed, false) === expected ? "matched" : "not-matched");
}
