import { test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scriptPath = path.join(__dirname, "ecs-bill-reconcile.py");
const skip = process.platform === "win32" ? "needs a POSIX shell for the fake psql/docker stubs" : false;

function pythonPath() {
  return process.env.PYTHON || "python3";
}

// A rental delivered 2026-12-09 07:21:24Z and released 07:57:49Z: 2185 delivered seconds.
const READY_AT = "2026-12-09T07:21:24.078571033Z";
const RELEASED_AT = "2026-12-09T07:57:49.013631321Z";
const RENTAL_ROW = ["ecs_test", "0", "s8e.large.2", "res-1", "24266667", READY_AT, RELEASED_AT].join("\t");
const FULL_COVERAGE = "2026-12-09 07:21:24 - 2026-12-09 07:57:49";

function sandbox({ rentalRow = RENTAL_ROW, billAmount = "0.24266667", consumeDate = FULL_COVERAGE } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catsco-bill-reconcile-"));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);

  fs.writeFileSync(
    path.join(bin, "psql"),
    `#!/usr/bin/env bash\ncase "$*" in\n  *"-c"*) printf '%s\\n' "${rentalRow}" ;;\nesac\nexit 0\n`,
    { mode: 0o755 },
  );

  const row = consumeDate
    ? `{"payableAmount":"${billAmount}","consumeDate":"${consumeDate}"}`
    : "";
  const callLog = path.join(root, "calls.log");
  fs.writeFileSync(callLog, "");
  fs.writeFileSync(
    path.join(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      `printf '%s\\n' "$*" >> "${callLog}"`,
      // The provider publishes December usage in its January cycle.
      `case "$*" in`,
      `  *"--billingCycleId 202701"*"--resourceId res-1"*) printf '%s\\n' '{"returnObj":{"result":[${row}],"totalCount":1}}' ;;`,
      `  *) printf '%s\\n' '{"returnObj":{"result":null,"totalCount":0}}' ;;`,
      `esac`,
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  return { root, bin, callLog };
}

function run(args, bin) {
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    OC_DB_DSN: "postgres://user:pw@localhost:5432/db?search_path=catsco",
  };
  const out = spawnSync(pythonPath(), [scriptPath, ...args], { env, encoding: "utf8", timeout: 120000 });
  return { code: out.status, stdout: out.stdout || "", stderr: out.stderr || "" };
}

test("ecs-bill-reconcile: matches a quote settlement against the provider bill", { skip }, () => {
  const { bin } = sandbox();
  const { code, stdout } = run(["--json"], bin);
  assert.strictEqual(code, 0);
  const report = JSON.parse(stdout);
  assert.strictEqual(report.entries.length, 1);
  assert.strictEqual(report.entries[0].quote_units, 24266667);
  // 0.24266667 CNY x 100,000,000 units per CNY
  assert.strictEqual(report.entries[0].cloud_units, 24266667);
  assert.strictEqual(report.entries[0].covered_seconds, 2185);
  assert.strictEqual(report.entries[0].status, "match");
  assert.strictEqual(report.totals.mismatch, 0);
});

test("ecs-bill-reconcile: reports a mismatch and a non-zero exit code", { skip }, () => {
  const { bin } = sandbox({ billAmount: "0.30000000" });
  const { code, stdout } = run(["--json"], bin);
  assert.strictEqual(code, 1);
  const report = JSON.parse(stdout);
  assert.strictEqual(report.entries[0].cloud_units, 30000000);
  assert.strictEqual(report.entries[0].status, "mismatch");
  assert.strictEqual(report.totals.mismatch, 1);
});

test("ecs-bill-reconcile: keeps a partially published bill out of the mismatch count", { skip }, () => {
  // The provider has only published the first 31 seconds of a 36 minute machine.
  const { bin } = sandbox({ consumeDate: "2026-12-09 07:21:17 - 2026-12-09 07:21:48" });
  const { code, stdout } = run(["--json"], bin);
  assert.strictEqual(code, 0);
  const report = JSON.parse(stdout);
  assert.strictEqual(report.entries[0].covered_seconds, 31);
  assert.strictEqual(report.entries[0].status, "partial");
  assert.strictEqual(report.totals.partial, 1);
  assert.strictEqual(report.totals.mismatch, 0);
});

test("ecs-bill-reconcile: keeps a machine pending while the provider bill is unpublished", { skip }, () => {
  const { bin } = sandbox();
  fs.writeFileSync(
    path.join(bin, "docker"),
    "#!/usr/bin/env bash\nprintf '%s\\n' '{\"returnObj\":{\"result\":null,\"totalCount\":0}}'\nexit 0\n",
    { mode: 0o755 },
  );
  const { code, stdout } = run(["--json"], bin);
  assert.strictEqual(code, 0);
  const report = JSON.parse(stdout);
  assert.strictEqual(report.entries[0].cloud_units, 0);
  assert.strictEqual(report.entries[0].status, "pending");
  assert.strictEqual(report.totals.pending, 1);
});

test("ecs-bill-reconcile: refuses to run without a DSN", { skip }, () => {
  const { bin } = sandbox();
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, OC_DB_DSN: "" };
  const out = spawnSync(pythonPath(), [scriptPath, "--json"], { env, encoding: "utf8", timeout: 120000 });
  assert.strictEqual(out.status, 2);
  assert.match(out.stderr || "", /OC_DB_DSN/);
});

test("ecs-bill-reconcile: picks billing cycles in Beijing time", { skip }, () => {
  // 2026-12-31 23:30Z is 2027-01-01 07:30 in Beijing, so the provider books that
  // usage in the January cycle, never in December.
  const lateRow = ["ecs_late", "0", "s8e.large.2", "res-1", "24000000",
    "2026-12-31T23:30:00Z", "2026-12-31T23:59:00Z"].join("\t");
  const { bin, callLog } = sandbox({ rentalRow: lateRow, consumeDate: "" });
  run(["--json"], bin);
  const calls = fs.readFileSync(callLog, "utf8");
  assert.match(calls, /--billingCycleId 202701/);
  assert.match(calls, /--billingCycleId 202702/);
  assert.doesNotMatch(calls, /--billingCycleId 202612/);
});
