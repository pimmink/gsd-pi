/**
 * Read-only cmux diagnostics. Capability advertisements are not permission or
 * operational proof; never exercise a mutating command from the doctor.
 */
import type { ResolvedCmuxConfig } from "./index.js";

type Observation = "advertised" | "not-advertised" | "unknown";
type ProbeStatus = "skipped-disabled" | "skipped-unavailable" | "failed" | "malformed" | "observed";
type FeatureStatus = "inactive" | "enabled-unverified" | "reserved" | "cas-advertised" | "cas-not-advertised" | "capability-unknown";

const accessModes = new Set(["off", "cmuxOnly", "automation", "password", "allowAll"]);
const methods = {
  notifications: "notification.create",
  surfaceList: "surface.list",
  surfaceSplit: "surface.split",
  surfaceSendText: "surface.send_text",
  resumeGet: "surface.resume.get",
  resumeSet: "surface.resume.set",
  resumeClear: "surface.resume.clear",
  conditionalSet: "surface.resume.conditional_set.v1",
  feedPush: "feed.push",
} as const;

interface CapabilityObservation {
  status: ProbeStatus;
  protocolVersion: number | null;
  accessMode: string;
  scope: "remote_workspace" | "unknown";
  methods: Record<keyof typeof methods, Observation>;
}

function observeCapabilities(status: ProbeStatus, raw?: unknown): CapabilityObservation {
  let advertised: Set<string> | undefined;
  let protocolVersion: number | null = null;
  let accessMode = "unknown";
  let scope: CapabilityObservation["scope"] = "unknown";
  if (status === "observed") {
    if (raw === null || raw === undefined) {
      status = "failed";
    } else if (typeof raw !== "object" || Array.isArray(raw)) {
      status = "malformed";
    } else {
      const result = raw as Record<string, unknown>;
      if (result.ok === false) {
        status = "failed";
      } else if (!Array.isArray(result.methods) || result.methods.length > 4096 ||
        !result.methods.every((value) => typeof value === "string" && value.length <= 256)) {
        status = "malformed";
      } else {
        advertised = new Set<string>(result.methods);
        if (typeof result.version === "number" && Number.isSafeInteger(result.version) &&
          result.version >= 0 && result.version <= 65535) {
          protocolVersion = result.version;
        }
        const mode = result.mode ?? result.access_mode;
        if (typeof mode === "string" && accessModes.has(mode)) accessMode = mode;
        if (result.scope === "remote_workspace") scope = "remote_workspace";
      }
    }
  }

  const observations = Object.fromEntries(
    Object.entries(methods).map(([key, name]) => [
      key, advertised ? (advertised.has(name) ? "advertised" : "not-advertised") : "unknown",
    ]),
  ) as CapabilityObservation["methods"];
  return { status, protocolVersion, accessMode, scope, methods: observations };
}

function observeFeature(enabled: boolean): FeatureStatus {
  return enabled ? "enabled-unverified" : "inactive";
}

function observeRestoreFeature(enabled: boolean, cas: Observation): FeatureStatus {
  if (!enabled) return "inactive";
  if (cas === "advertised") return "cas-advertised";
  if (cas === "not-advertised") return "cas-not-advertised";
  return "capability-unknown";
}

export function buildCmuxDoctorReport(
  config: ResolvedCmuxConfig,
  preferredEnabled: boolean | undefined,
  getCapabilities: () => unknown,
) {
  const hasCaller = Boolean(config.workspaceId && config.surfaceId);
  let capabilityProbe: CapabilityObservation;
  if (preferredEnabled !== true || (config.available && !config.enabled)) {
    capabilityProbe = observeCapabilities("skipped-disabled");
  } else if (!hasCaller || !config.available || !config.cliAvailable) {
    capabilityProbe = observeCapabilities("skipped-unavailable");
  } else {
    try {
      capabilityProbe = observeCapabilities("observed", getCapabilities());
    } catch {
      capabilityProbe = observeCapabilities("failed");
    }
  }

  const effective = config.enabled && preferredEnabled === true;
  const features: Record<string, FeatureStatus> = {
    notifications: observeFeature(effective && config.notifications),
    sidebar: observeFeature(effective && config.sidebar),
    splits: observeFeature(effective && config.splits),
    browser: effective && config.browser ? "reserved" : "inactive",
    vault: observeRestoreFeature(effective && config.vault, capabilityProbe.methods.conditionalSet),
    resume: observeRestoreFeature(effective && config.resume, capabilityProbe.methods.conditionalSet),
  };
  const hints: string[] = [];
  if (!hasCaller) hints.push("Open GSD inside the intended cmux workspace and surface.");
  else if (!config.available) hints.push("The declared automation socket was not detected; reopen the correct cmux terminal.");
  if (!config.cliAvailable) hints.push("The cmux CLI was unavailable; check the official installation and PATH.");
  if (preferredEnabled !== true) hints.push("The integration is not opted in; use /gsd cmux on only if desired.");
  if (capabilityProbe.status === "failed" || capabilityProbe.status === "malformed") {
    hints.push("The capability query is inconclusive; check the cmux host and caller socket.");
  }
  if ((config.vault || config.resume) && capabilityProbe.methods.conditionalSet === "not-advertised") {
    hints.push("This host does not advertise conditional resume-set; use a compatible host or leave Vault/resume off.");
  }
  return {
    schemaVersion: 1,
    masterPreference: preferredEnabled === undefined ? "unset" : preferredEnabled ? "on" : "off",
    effectiveEnabled: effective,
    caller: {
      workspace: config.workspaceId ? "present" : "missing",
      surface: config.surfaceId ? "present" : "missing",
    },
    socket: hasCaller ? (config.available ? "detected-not-verified" : "not-detected") : "not-checked",
    cli: config.cliAvailable ? "available" : "unavailable",
    capabilityProbe,
    features,
    vaultRegistration: "not-checked",
    nativeApproval: "not-checked",
    computerUse: "not-probed",
    hints,
    limitations: [
      "Advertisements are informational, not permission or proof of a working command.",
      "Legacy sidebar, notification and split CLI paths were not exercised.",
      "Vault registration, trusted-prefix policy and native approvals are not inspected or modified.",
      "The report omits socket paths, identifiers, arbitrary host strings and raw responses.",
    ],
  };
}

export function formatCmuxDoctorReport(report: ReturnType<typeof buildCmuxDoctorReport>): string {
  const lines = [
    "cmux doctor (read-only)",
    `Preference: ${report.masterPreference}; effective=${report.effectiveEnabled ? "on" : "off"}`,
    `Caller: workspace=${report.caller.workspace}, surface=${report.caller.surface}; socket=${report.socket}; CLI=${report.cli}`,
    `Capabilities: ${report.capabilityProbe.status}; protocol=${report.capabilityProbe.protocolVersion ?? "unknown"}; access=${report.capabilityProbe.accessMode}; scope=${report.capabilityProbe.scope}`,
    ...Object.entries(report.features).map(([feature, status]) => `  ${feature}: ${status}`),
    "Advertised method observations:",
    ...Object.entries(report.capabilityProbe.methods).map(([method, observation]) =>
      `  ${methods[method as keyof typeof methods]}: ${observation}`),
    "Vault registration: not checked; native approval: not checked; Computer Use: not probed.",
    ...report.limitations,
    ...report.hints.map((hint) => `Next: ${hint}`),
  ];
  return lines.join("\n");
}
