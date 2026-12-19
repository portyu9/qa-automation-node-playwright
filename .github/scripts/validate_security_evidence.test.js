'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const validator = join(__dirname, 'validate_security_evidence.js');
const severities = ['info', 'low', 'moderate', 'high', 'critical'];

function cleanReport() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: {
      dependencies: { total: 424, dev: 424 },
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 },
    },
  };
}

function runRaw(content) {
  const cwd = mkdtempSync(join(tmpdir(), 'visual-npm-evidence-'));
  try {
    const packages = Object.fromEntries(
      Array.from({ length: 424 }, (_, index) => [
        `node_modules/fixture-${index}`,
        { version: '1.0.0', dev: true },
      ]),
    );
    writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify({ packages }));
    if (content !== undefined) writeFileSync(join(cwd, 'audit.json'), content);
    const result = spawnSync(process.execPath, [validator, 'npm-audit', 'audit.json'], {
      cwd,
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    return result;
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

function rejects(report) {
  const result = runRaw(JSON.stringify(report));
  assert.equal(result.status, 1, `unexpected acceptance: ${result.stdout}`);
  assert.match(result.stderr, /Security evidence validation failed/);
}

test('accepts a complete zero-advisory development graph', () => {
  const result = runRaw(JSON.stringify(cleanReport()));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ALL=0/);
});

for (const severity of severities) {
  test(`rejects ${severity} advisories, including development-only dependencies`, () => {
    const report = cleanReport();
    report.metadata.vulnerabilities[severity] = 1;
    report.metadata.vulnerabilities.total = 1;
    report.vulnerabilities.example = { severity, isDirect: false };
    rejects(report);
  });
}

for (const severity of [...severities, 'total']) {
  for (const invalid of [undefined, null, '0', false, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    test(`rejects missing or malformed ${severity} count: ${String(invalid)}`, () => {
      const report = cleanReport();
      report.metadata.vulnerabilities[severity] = invalid;
      rejects(report);
    });
  }
}

test('rejects inconsistent vulnerability totals', () => {
  const report = cleanReport();
  report.metadata.vulnerabilities.total = 1;
  rejects(report);
});

test('rejects a nonempty inventory even when every metadata counter claims zero', () => {
  const report = cleanReport();
  report.vulnerabilities.example = { severity: 'unknown' };
  rejects(report);
});

for (const inventory of [undefined, null, [], '', 0]) {
  test(`rejects malformed vulnerability inventory: ${JSON.stringify(inventory)}`, () => {
    const report = cleanReport();
    report.vulnerabilities = inventory;
    rejects(report);
  });
}

for (const version of [undefined, null, 1, '2', 3]) {
  test(`rejects unsupported audit report version: ${String(version)}`, () => {
    const report = cleanReport();
    report.auditReportVersion = version;
    rejects(report);
  });
}

for (const error of [null, {}, { code: 'EAUDITNOLOCK' }]) {
  test(`rejects an error envelope despite zero counters: ${JSON.stringify(error)}`, () => {
    const report = cleanReport();
    report.error = error;
    rejects(report);
  });
}

for (const dependencies of [
  undefined,
  {},
  { total: 299, dev: 249 },
  { total: '424', dev: 424 },
  { total: 424, dev: '424' },
  { total: 424, dev: 425 },
  { total: 424, dev: 0 },
  { total: Number.MAX_SAFE_INTEGER + 1, dev: 424 },
]) {
  test(`rejects incomplete development graph: ${JSON.stringify(dependencies)}`, () => {
    const report = cleanReport();
    report.metadata.dependencies = dependencies;
    rejects(report);
  });
}

for (const report of [null, [], {}, { auditReportVersion: 2 }]) {
  test(`rejects incomplete audit document: ${JSON.stringify(report)}`, () => {
    rejects(report);
  });
}

for (const content of [undefined, '', '{not-json']) {
  test(`fails closed on unreadable evidence: ${String(content)}`, () => {
    const result = runRaw(content);
    assert.equal(result.status, 1);
  });
}
