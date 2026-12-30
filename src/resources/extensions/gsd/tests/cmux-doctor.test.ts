import test from "node:test";
import assert from "node:assert/strict";
import { buildCmuxDoctorReport, formatCmuxDoctorReport } from "../../cmux/doctor.ts";
import type { ResolvedCmuxConfig } from "../../cmux/index.ts";

const enabled: ResolvedCmuxConfig = {
  available: true, cliAvailable: true, enabled: true,
  socketPath: "/private/caller/socket", workspaceId: "private-workspace",
  surfaceId: "private-surface", notifications: true, sidebar: true, splits: true,
  browser: true, vault: true, resume: true,
};
const advertised = {
  version: 2, access_mode: "automation",
  methods: ["notification.create", "surface.list", "surface.split", "surface.send_text",
    "surface.resume.get", "surface.resume.set", "surface.resume.clear",
    "surface.resume.conditional_set.v1", "feed.push"],
};

test("doctor reports explicit advertisements without exercising any feature", () => {
  let reads = 0;
  const report = buildCmuxDoctorReport(enabled, true, () => { reads++; return advertised; });
  assert.equal(reads, 1);
  assert.equal(report.capabilityProbe.status, "observed");
  assert.equal(report.capabilityProbe.protocolVersion, 2);
  assert.equal(report.capabilityProbe.accessMode, "automation");
  assert.equal(report.capabilityProbe.methods.conditionalSet, "advertised");
  assert.equal(report.features.vault, "cas-advertised");
  assert.equal(report.features.resume, "cas-advertised");
  assert.equal(report.features.splits, "enabled-unverified");
  assert.equal(report.features.browser, "reserved");
  assert.equal(report.vaultRegistration, "not-checked");
  assert.equal(report.nativeApproval, "not-checked");
  assert.equal(report.computerUse, "not-probed");
  assert.match(formatCmuxDoctorReport(report), /not permission or proof/);
});

test("doctor labels older hosts without CAS explicitly, not as permission failures", () => {
  const report = buildCmuxDoctorReport(enabled, true, () => ({
    ...advertised, methods: advertised.methods.filter((method) => !method.includes("conditional_set")),
  }));
  assert.equal(report.capabilityProbe.status, "observed");
  assert.equal(report.features.vault, "cas-not-advertised");
  assert.equal(report.features.resume, "cas-not-advertised");
  assert.ok(report.hints.some((hint) => hint.includes("does not advertise conditional")));
});

test("doctor never probes capabilities while disabled or unset", () => {
  for (const preference of [false, undefined]) {
    const report = buildCmuxDoctorReport({ ...enabled, enabled: false }, preference, () => {
      assert.fail("disabled doctor must not query the socket");
    });
    assert.equal(report.capabilityProbe.status, "skipped-disabled");
    assert.equal(report.capabilityProbe.methods.conditionalSet, "unknown");
    assert.equal(report.features.vault, "inactive");
  }
});

test("doctor never probes capabilities with missing caller context", () => {
  const report = buildCmuxDoctorReport({ ...enabled, available: false, enabled: false, workspaceId: undefined }, true, () => {
    assert.fail("missing caller context must not query the socket");
  });
  assert.equal(report.caller.workspace, "missing");
  assert.equal(report.socket, "not-checked");
  assert.equal(report.capabilityProbe.status, "skipped-unavailable");
});

test("doctor distinguishes missing socket from missing CLI", () => {
  for (const config of [
    { ...enabled, available: false, enabled: false },
    { ...enabled, cliAvailable: false },
  ]) {
    const report = buildCmuxDoctorReport(config, true, () => assert.fail("unavailable host"));
    assert.equal(report.capabilityProbe.status, "skipped-unavailable");
    assert.equal(report.socket, config.available ? "detected-not-verified" : "not-detected");
    assert.equal(report.cli, config.cliAvailable ? "available" : "unavailable");
  }
});

test("doctor separates failed reads and malformed inventories from absent capability", () => {
  for (const raw of [null, undefined, { ok: false, methods: advertised.methods }]) {
    const report = buildCmuxDoctorReport(enabled, true, () => raw);
    assert.equal(report.capabilityProbe.status, "failed");
    assert.equal(report.features.resume, "capability-unknown");
  }
  const thrown = buildCmuxDoctorReport(enabled, true, () => { throw new Error("private-exception"); });
  assert.equal(thrown.capabilityProbe.status, "failed");
  assert.doesNotMatch(JSON.stringify(thrown), /private-exception/);
  for (const raw of ["secret", [], { methods: [1] }, {}, { methods: Array(4097).fill("a") },
    { methods: ["x".repeat(257)] }]) {
    const report = buildCmuxDoctorReport(enabled, true, () => raw);
    assert.equal(report.capabilityProbe.status, "malformed");
    assert.equal(report.features.vault, "capability-unknown");
    assert.equal(report.capabilityProbe.methods.conditionalSet, "unknown");
  }
});

test("doctor output is bounded and redacts paths, IDs and arbitrary host strings", () => {
  // Synthetic canary, never an actual credential.
  const redactionCanary = "nonsecret-fixture-value";
  const report = buildCmuxDoctorReport(enabled, true, () => ({
    ...advertised,
    methods: [...advertised.methods, "secret-unrecognized-method"],
    mode: "private-mode", access_mode: "private-mode", version: 10000000,
    scope: "private-scope", socket: "/private/host/socket", token: redactionCanary,
  }));
  const rendered = formatCmuxDoctorReport(report) + JSON.stringify(report);
  assert.doesNotMatch(rendered, /\/private\/|private-workspace|private-surface|private-mode|private-scope|nonsecret-fixture-value|secret-unrecognized-method|10000000/);
  assert.equal(report.capabilityProbe.accessMode, "unknown");
  assert.equal(report.capabilityProbe.protocolVersion, null);
  assert.ok(rendered.length < 5000);
});

test("doctor represents a remote capability inventory without claiming local desktop access", () => {
  const report = buildCmuxDoctorReport({ ...enabled, vault: false, resume: false }, true, () => ({
    ...advertised, scope: "remote_workspace",
  }));
  assert.equal(report.capabilityProbe.scope, "remote_workspace");
  assert.equal(report.features.vault, "inactive");
  assert.equal(report.features.resume, "inactive");
  assert.equal(report.computerUse, "not-probed");
});
