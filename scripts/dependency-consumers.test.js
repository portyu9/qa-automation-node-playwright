'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const manifest = require('../package.json');
const from = (name) => createRequire(require.resolve(name + '/package.json'));

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-coverage-{literal}-'));
  for (const directory of ['src/private', 'tests', 'node_modules/example']) {
    fs.mkdirSync(path.join(root, directory), { recursive: true });
  }
  for (const file of ['src/alpha.js', 'src/.hidden.js', 'src/private/secret.js', 'src/private/allowed.js', 'src/type.ts', 'tests/spec.js', 'node_modules/example/lib.js']) {
    fs.writeFileSync(path.join(root, file), 'module.exports = 1;\n');
  }
  return root;
}

test('Jest, coverage, Babel and ESLint consumers resolve the patched dependency closure', () => {
  const graph = {
    glob: ['@jest/reporters', 'jest-config', 'jest-runtime', 'test-exclude'],
    minimatch: ['eslint', '@eslint/config-array', 'test-exclude', 'glob'],
    semver: ['@babel/core', '@babel/helper-compilation-targets', 'istanbul-lib-instrument', 'jest-snapshot', 'make-dir'],
  };
  for (const [dependency, consumers] of Object.entries(graph)) {
    for (const consumer of consumers) {
      assert.equal(from(consumer)(dependency + '/package.json').version, manifest.overrides[dependency], consumer);
    }
  }
});

test('real TestExclude preserves sync/async discovery, negation, hidden files and outside-root rejection', async () => {
  const root = fixture();
  try {
    const TestExclude = require('test-exclude');
    const policy = new TestExclude({
      cwd: root, include: ['src/**/*.js'],
      exclude: ['src/private/**', '!src/private/allowed.js'],
      excludeNodeModules: true,
    });
    assert.equal(policy.shouldInstrument(path.join(root, 'src/alpha.js')), true);
    assert.equal(policy.shouldInstrument(path.join(root, 'src/private/secret.js')), false);
    assert.equal(policy.shouldInstrument(path.join(root, 'src/private/allowed.js')), true);
    assert.equal(policy.shouldInstrument(path.join(root, '../outside.js')), false);
    const expected = ['src/.hidden.js', 'src/alpha.js', 'src/private/allowed.js'];
    assert.deepEqual(policy.globSync().sort(), expected);
    assert.deepEqual((await policy.glob()).sort(), expected);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

test('glob absolute exclusions work beneath literal brace paths without scanning excluded sources', async () => {
  const root = fixture();
  try {
    const glob = from('jest-config')('glob');
    const options = { cwd: root, nodir: true, dot: true, ignore: path.join(root, 'src/private/**') };
    const expected = ['src/.hidden.js', 'src/alpha.js'];
    assert.deepEqual(glob.globSync('src/**/*.js', options).sort(), expected);
    assert.deepEqual((await glob.glob('src/**/*.js', options)).sort(), expected);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

test('glob retains abort rejection instead of returning false successful discovery', async () => {
  const root = fixture();
  try {
    const { glob } = from('jest-runtime')('glob');
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(glob('**/*', { cwd: root, signal: abort.signal }), { name: 'AbortError' });
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

test('patched matcher preserves literal escapes and reusable matcher semantics', () => {
  const matcher = from('test-exclude')('minimatch');
  for (const literal of ['a[b].js', '{alpha,beta}.js', 'a?b.js']) {
    const escaped = matcher.escape(literal, { magicalBraces: true });
    assert.equal(matcher.minimatch(literal, escaped), true);
    assert.equal(matcher.minimatch('unrelated.js', escaped), false);
  }
  const compiled = new matcher.Minimatch('src/**/!(*.test).js');
  assert.equal(compiled.match('src/alpha.js'), true);
  assert.equal(compiled.match('src/alpha.test.js'), false);
});

test('actual Babel target parsing and Istanbul instrumentation remain executable with patched semver', () => {
  const getTargets = require('@babel/helper-compilation-targets').default;
  assert.equal(getTargets({ node: '22.0.0' }, { ignoreBrowserslistConfig: true }).node, '22.0.0');
  const babel = require('@babel/core');
  const transformed = babel.transformSync('const add = (a, b) => a + b;', {
    babelrc: false, configFile: false, ast: true, filename: 'qualified.js',
  });
  assert.equal(transformed.ast.type, 'File');
  const instrumenter = require('istanbul-lib-instrument').createInstrumenter({ compact: false });
  const code = instrumenter.instrumentSync('module.exports = (a, b) => a + b;', '/qualified/source.js');
  const sandbox = { module: { exports: {} } };
  vm.runInNewContext(code, sandbox, { timeout: 1000 });
  assert.equal(sandbox.module.exports(2, 3), 5);
  const coverage = sandbox.__coverage__['/qualified/source.js'];
  assert.ok(Object.values(coverage.s).some((count) => count > 0));
  assert.ok(Object.values(coverage.f).some((count) => count > 0));
});

test('real make-dir consumer retains nested directory creation with patched semver', async () => {
  const root = fixture();
  try {
    const makeDir = require('make-dir');
    const target = path.join(root, 'output/deep');
    assert.equal(await makeDir(target), target);
    assert.equal(fs.statSync(target).isDirectory(), true);
    const semver = from('make-dir')('semver');
    assert.equal(semver.satisfies('22.23.2', '>=22 <23'), true);
    assert.equal(semver.satisfies('23.0.0', '>=22 <23'), false);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});
