import { probeTarget, requireFixtureRun } from "./lib/transport";

requireFixtureRun();

const targets = [
  "VALENCE_BASE_URL", "VALENCE_SECOND_HOST_URL", "VALENCE_ENGINE_ONLY_URL",
  "VALENCE_HUB_ONLY_URL", "VALENCE_TEST_LEDGER_URL",
].map(probeTarget);
if (process.env.VALENCE_AUTHENTICATED_RECOVERY_URL) {
  targets.push(probeTarget("VALENCE_AUTHENTICATED_RECOVERY_URL"));
}
if (new Set(targets).size !== targets.length) {
  throw new Error("Each implementation role, the independent ledger and any authenticated recovery service must have distinct fixture endpoints");
}
const bindings: string[] = (process.env.VALENCE_BINDINGS ?? "").split(",").map((binding: string) => binding.trim());
if (!bindings.includes("digital") || bindings.some((binding) => !["digital", "physical"].includes(binding))) {
  throw new Error("Declare the digital binding and any physical binding in VALENCE_BINDINGS");
}
if (bindings.includes("physical") && process.env.VALENCE_RECOVERY_GRACE_DAYS?.trim() !== "0") {
  throw new Error("The full physical profile requires the zero-grace expiry fixture");
}
for (const fixture of ["VALENCE_CATALOGUE_SIGNATURE_FIXTURE", "VALENCE_RECOVERY_READ_FIXTURE"]) {
  if (!process.env[fixture]?.trim()) throw new Error(`${fixture} is required for conformance`);
}


const suites = [
  "absence/absence.test.ts",
  "absence/refusal-names.test.ts",
  "approval/approval.test.ts",
  "binding/binding.test.ts",
  "disclosure/disclosure.test.ts",
  "exit/exit.test.ts",
  "floor/floor.test.ts",
  "lineage/lineage.test.ts",
  "machine/machine.test.ts",
  "machine/returns.test.ts",
  "merchant-exit/merchant-exit.test.ts",
  "opacity/opacity.test.ts",
  "permissions/permissions.test.ts",
  "registry/registry.test.ts",
  "roles/roles.test.ts",
  "silence/silence.test.ts",
];

const discovered = [...new Bun.Glob("**/*.test.ts").scanSync({
  cwd: import.meta.dir,
  onlyFiles: true,
  followSymlinks: false,
})].sort();
if (JSON.stringify(discovered) !== JSON.stringify(suites)) {
  throw new Error("The conformance inventory does not match the test files");
}

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name, value]) => name.startsWith("VALENCE_") && value !== undefined),
);

// Bun's assertion output can contain entire response objects and fixture identifiers.
const result = Bun.spawn({
  cmd: [process.execPath, "--no-env-file", "test", ...suites.map((suite) => `./${suite}`)],
  cwd: import.meta.dir,
  env,
  stdin: "ignore",
  stdout: "ignore",
  stderr: "pipe",
});
const decoder = new TextDecoder();
let footer = "";
for await (const chunk of result.stderr) {
  footer = (footer + decoder.decode(chunk, { stream: true })).slice(-8192);
}
footer = (footer + decoder.decode()).replace(/\x1b\[[0-9;]*m/g, "");
const exitCode = await result.exited;
if (exitCode !== 0) {
  throw new Error(`Conformance incomplete: Bun test exited with status ${exitCode}`);
}
const resultCounts = /(?:^|\n)\s*(\d+) pass\n(?:\s*(\d+) skip\n)?\s*0 fail\n/.exec(footer);
const files = /(?:^|\n)Ran \d+ tests across (\d+) files?\./.exec(footer);
if (!resultCounts || Number(files?.[1]) !== suites.length || Number(resultCounts[1]) === 0) {
  throw new Error("Conformance incomplete: Bun did not report results for the complete inventory");
}
const passed = Number(resultCounts[1]);
const skipped = Number(resultCounts[2] ?? 0);
if (bindings.includes("physical") && skipped !== 1) {
  throw new Error("Conformance incomplete: the physical fixture must only skip the digital-only control");
}
console.log(`${suites.length} test files for the ${bindings.join("+")} fixture: ${passed} passed, ${skipped} skipped.`);
