const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const patches = path.resolve(__dirname, '..', 'patches');
const pin = JSON.parse(fs.readFileSync(path.join(patches, 'mux-sdk-inputs.json')));
const root = path.resolve(__dirname, '..', '..', '..', '.local', 'nair-obs');

test('SDK source builds remain explicit opt-in and Available is a partial plugin graph', () => {
  const project = fs.readFileSync(path.join(patches, 'full-sdk-project.cmake'), 'utf8');
  assert.match(project, /option\(OBS_ENABLE_FULL_SDK[^\n]+ OFF\)/);
  assert.match(project, /DEPENDS obs_full_sdk_verify/);
  const plugins = fs.readFileSync(path.join(patches, 'full-sdk-plugins.cmake'), 'utf8');
  assert.doesNotMatch(plugins, /obs-browser|obs-qsv11/);
  assert.match(plugins, /win-capture win-wasapi/);
});

test('product criteria retain baseline plugins and distinguish unresolved upstream inputs', () => {
  const product = JSON.parse(fs.readFileSync(path.join(patches, 'full-product-inputs.json')));
  assert.equal(product.sourceCommit, pin.commit);
  assert.equal(product.provenancePolicy, 'require_original_provenance');
  assert.equal(product.criteria.plugins.length, 24);
  assert.equal(product.productEvidence.osnVersion, '0.25.56');
  assert.match(product.productEvidence.osnCommit, /^[a-f0-9]{40}$/);
  assert.equal(product.productEvidence.vlcBuildInput.archive, 'prebuilt');
  assert.equal(product.productEvidence.vlcBuildInput.version, '3.0.8');
  assert.match(product.productEvidence.vlcBuildInput.headerSha256, /^[a-f0-9]{64}$/);
  for (const plugin of ['obs-browser', 'obs-qsv11', 'vlc-video', 'sl-vst', 'obs-openvr']) {
    assert.ok(product.criteria.plugins.includes(plugin));
  }
  assert.equal(product.archives.length, 7);
  assert.equal(new Set(product.archives.map(archive => archive.name)).size, 7);
  for (const archive of product.archives) {
    assert.match(archive.sha256, /^[a-f0-9]{64}$/);
    assert.ok(archive.url.startsWith('https://'));
    assert.ok(archive.bytes > 0);
  }
  assert.deepEqual(product.unresolved.map(input => input.name), ['vlc', 'openvr', 'crashpad']);
  assert.ok(product.criteria.separateAcceptance.some(item => item.includes('x86')));
});

test('ProductPinned connects all authenticated targets without silently dropping blocked product targets', () => {
  const product = JSON.parse(fs.readFileSync(path.join(patches, 'full-product-inputs.json')));
  const plugins = fs.readFileSync(path.join(patches, 'product-sdk-plugins.cmake'), 'utf8');
  const wrapper = fs.readFileSync(path.join(patches, 'full-sdk.cmake'), 'utf8');
  for (const target of product.criteria.plugins.filter(target => !['obs-openvr', 'sl-vst'].includes(target))) {
    assert.ok(plugins.includes(target), target);
  }
  assert.match(plugins, /require_original_provenance/);
  for (const target of ['obs-openvr', 'sl-vst', 'win-streamlabs-vst']) assert.ok(plugins.includes(target));
  assert.doesNotMatch(plugins, /add_subdirectory\((obs-openvr|sl-vst)\)/);
  assert.match(wrapper, /VLC_INCLUDE_DIR/);
  assert.match(wrapper, /ENABLE_BROWSER ON/);
});

for (const [name, change] of [
  ['schema', { schemaVersion: 2 }],
  ['Full scope', { requestedScope: 'Full' }],
  ['completion claim', { complete: true }],
  ['source commit', { sourceCommit: '0'.repeat(40) }],
  ['source location', { preparedSource: 'C:\\wrong-source' }],
]) {
  test(`verification fails closed on altered ${name}`, { skip: process.platform !== 'win32' }, () => {
    fs.mkdirSync(root, { recursive: true });
    const fixture = fs.mkdtempSync(path.join(root, 'sdk-test-'));
    try {
      const report = path.join(fixture, 'report.json');
      fs.writeFileSync(report, JSON.stringify({
        schemaVersion: 1, status: 'prepared-not-built', requestedScope: 'Available',
        complete: false, sourceCommit: pin.commit, sourceTag: pin.tag,
        preparedSource: fixture, dependencyRoot: fixture, ...change,
      }));
      const result = spawnSync('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(patches, 'verify-full-sdk.ps1'),
        '-InputReport', report, '-SourceDir', fixture, '-DepsDir', fixture,
      ], { encoding: 'utf8', env: { ...process.env, PSModulePath: 'C:\\WINDOWS\\system32\\WindowsPowerShell\\v1.0\\Modules' } });
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, /Invalid isolated SDK preparation report/);
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  });
}

test('real ProductPinned inputs reject policy/criteria/status tampering and overlapping or repeated preparation', {
  skip: process.platform !== 'win32' || !process.env.OBS_PRODUCT_SDK_TEST_REPORT,
}, () => {
  const reportPath = process.env.OBS_PRODUCT_SDK_TEST_REPORT;
  const inputs = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  const fixture = fs.mkdtempSync(path.join(root, 'product-input-test-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
  env.PSModulePath = 'C:\\WINDOWS\\system32\\WindowsPowerShell\\v1.0\\Modules';
  const run = (script, args) => spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(patches, script), ...args,
  ], { encoding: 'utf8', timeout: 120000, env });
  try {
    const alteredReport = path.join(fixture, 'report.json');
    for (const alter of [
      input => { input.provenancePolicy = 'accept_measured_hash'; },
      input => { input.criteria.helpers.pop(); },
      input => { input.blockedTargets[0].status = 'built'; },
      input => { input.blockedTargets[1].reason = ''; },
    ]) {
      const changed = structuredClone(inputs);
      alter(changed);
      fs.writeFileSync(alteredReport, JSON.stringify(changed));
      const rejected = run('verify-full-sdk.ps1', ['-InputReport', alteredReport,
        '-SourceDir', inputs.preparedSource, '-DepsDir', inputs.dependencyRoot]);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stdout + rejected.stderr, /Invalid original provenance policy\/target graph/);
    }
    const prepareArgs = ['-SourceDir', path.join(root, 'full-product-source'),
      '-CacheDir', path.join(root, 'full-product-cache'), '-DepsDir', inputs.dependencyRoot];
    const before = fs.readFileSync(reportPath);
    const repeat = run('prepare-product-sdk.ps1', [...prepareArgs, '-OutputSource', inputs.preparedSource,
      '-ReportPath', reportPath]);
    assert.notEqual(repeat.status, 0);
    assert.match(repeat.stdout + repeat.stderr, /Refusing to overwrite/);
    assert.deepEqual(fs.readFileSync(reportPath), before);
    const output = path.join(fixture, 'new-source');
    const overlap = run('prepare-product-sdk.ps1', [...prepareArgs, '-OutputSource', output,
      '-ReportPath', path.join(output, 'report.json')]);
    assert.notEqual(overlap.status, 0);
    assert.match(overlap.stdout + overlap.stderr, /Report must be outside prepared source/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('real offline inputs reject Full, changed hashes, missing outputs and repeat preparation', {
  skip: process.platform !== 'win32' || !process.env.OBS_FULL_SDK_TEST_REPORT,
}, () => {
  const inputs = JSON.parse(fs.readFileSync(process.env.OBS_FULL_SDK_TEST_REPORT, 'utf8'));
  const fixture = fs.mkdtempSync(path.join(root, 'sdk-input-test-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'psmodulepath'));
  env.PSModulePath = 'C:\\WINDOWS\\system32\\WindowsPowerShell\\v1.0\\Modules';
  const run = (script, args) => spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(patches, script), ...args,
  ], { encoding: 'utf8', timeout: 120000, env });
  try {
    const report = path.join(fixture, 'report.json');
    const verifyArgs = ['-InputReport', report, '-SourceDir', inputs.preparedSource, '-DepsDir', inputs.dependencyRoot];
    for (const field of ['wrapperSha256', 'pluginsWrapperSha256']) {
      fs.writeFileSync(report, JSON.stringify({ ...inputs, [field]: '0'.repeat(64) }));
      const rejected = run('verify-full-sdk.ps1', verifyArgs);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stdout + rejected.stderr, /SDK input hash mismatch/);
    }
    for (const field of ['sourceFiles', 'dependencyFiles']) {
      const changed = structuredClone(inputs);
      changed[field][0].sha256 = '0'.repeat(64);
      fs.writeFileSync(report, JSON.stringify(changed));
      const rejected = run('verify-full-sdk.ps1', verifyArgs);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stdout + rejected.stderr, /SDK input hash mismatch/);
    }
    for (const field of ['sourceFiles', 'dependencyFiles']) {
      const changed = structuredClone(inputs);
      changed[field][1] = changed[field][0];
      fs.writeFileSync(report, JSON.stringify(changed));
      const rejected = run('verify-full-sdk.ps1', verifyArgs);
      assert.notEqual(rejected.status, 0);
      assert.match(rejected.stdout + rejected.stderr, /Duplicate SDK inventory path/);
    }
    fs.writeFileSync(report, JSON.stringify({ ...inputs, patches: [] }));
    const missingPatch = run('verify-full-sdk.ps1', verifyArgs);
    assert.notEqual(missingPatch.status, 0);
    assert.match(missingPatch.stdout + missingPatch.stderr, /Invalid SDK patch inventory/);
    fs.writeFileSync(report, JSON.stringify(inputs));
    const build = path.join(fixture, 'build');
    fs.mkdirSync(build);
    fs.writeFileSync(path.join(build, 'CMakeCache.txt'), `NAIR_FULL_SDK_SCOPE:STRING=Available\nCMAKE_HOME_DIRECTORY:INTERNAL=${inputs.preparedSource.replaceAll('\\', '/')}\n`);
    const output = path.join(fixture, 'artifacts');
    const missing = run('record-full-sdk.ps1', ['-InputReport', report, '-BuildDir', build, '-OutputDir', output]);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout + missing.stderr, /Missing source-built full SDK output/);
    assert.equal(fs.existsSync(output), false);
    const before = fs.readFileSync(process.env.OBS_FULL_SDK_TEST_REPORT);
    const repeat = run('prepare-full-sdk.ps1', ['-SourceDir', process.env.OBS_MUX_SOURCE_DIR,
      '-DepsDir', inputs.dependencyRoot, '-OutputSource', inputs.preparedSource,
      '-ReportPath', process.env.OBS_FULL_SDK_TEST_REPORT, '-Scope', 'Available']);
    assert.notEqual(repeat.status, 0);
    assert.match(repeat.stdout + repeat.stderr, /already exists/);
    assert.deepEqual(fs.readFileSync(process.env.OBS_FULL_SDK_TEST_REPORT), before);
    const full = run('prepare-full-sdk.ps1', ['-SourceDir', process.env.OBS_MUX_SOURCE_DIR,
      '-DepsDir', inputs.dependencyRoot, '-OutputSource', path.join(fixture, 'full-source'),
      '-ReportPath', path.join(fixture, 'full-audit.json'), '-Scope', 'Full']);
    assert.notEqual(full.status, 0);
    assert.match(full.stdout + full.stderr, /Full SDK blocked by missing pinned inputs/);
    assert.equal(fs.existsSync(path.join(fixture, 'full-source')), false);
    const audit = JSON.parse(fs.readFileSync(path.join(fixture, 'full-audit.json')));
    assert.equal(audit.complete, false);
    assert.ok(audit.missingInputs.some(input => input.includes('obs-browser@')));
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
