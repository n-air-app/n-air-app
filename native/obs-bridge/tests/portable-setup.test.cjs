'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..', '..', '..');
const script = path.join(root, 'scripts', 'setup-obs-bridge.ps1');
const manifest = require('../../../scripts/obs-bridge-setup-inputs.json');
const product = require('../patches/full-product-inputs.json');
const windows = { skip: process.platform !== 'win32' };
function quote(value) { return `'${value.replace(/'/g, "''")}'`; }
function fixture(run) {
  const parent = path.join(root, '.local', 'obs-bridge-setup-tests');
  fs.mkdirSync(parent, { recursive: true });
  const directory = fs.mkdtempSync(path.join(parent, 'offline-'));
  try { run(directory); } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
function ps(directory, code) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
    `$ErrorActionPreference='Stop'; . ${quote(script)}; $fixture=${quote(directory)}; ${code}`,
  ], {
    encoding: 'utf8', timeout: 120000,
    env: { ...process.env, PSModulePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') },
  });
  assert.ifError(result.error);
  return result;
}
function passed(result) { assert.equal(result.status, 0, result.stdout + result.stderr); }
function failed(result, message) { assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, message); }

test('portable setup manifest pins source/runtime/prebuilt provenance and fixed JSON identity', () => {
  assert.equal(manifest.source.commit, product.sourceCommit);
  assert.equal(manifest.source.tag, '30.2.4sl41');
  assert.equal(manifest.runtime.sha256, product.productEvidence.osnReleaseArchiveSha256);
  assert.equal(manifest.runtime.bytes, product.productEvidence.osnReleaseArchiveBytes);
  assert.equal(manifest.prebuiltManifest, 'native/obs-bridge/patches/full-product-inputs.json');
  assert.equal(manifest.json.sha256, 'bac28658a4c9410faa55960a70c1ac541e8a51bbaae57dc395e23ca5abd3159a');
  assert.equal(manifest.json.bytes, 982475);
  assert.match(manifest.json.url, /\/aa0e847e5b57a00696bdcb6a834b927231b81613\//);
  for (const input of [manifest.runtime, manifest.json]) {
    assert.match(input.url, /^https:\/\//);
    assert.match(input.sha256, /^[a-f0-9]{64}$/);
    assert.ok(input.bytes > 0);
  }
});

test('setup contract keeps inputs isolated and build-free', () => {
  const content = fs.readFileSync(script, 'utf8');
  for (const name of ['NODE_INCLUDE_DIR', 'NODE_LIBRARY', 'NODE_EXECUTABLE', 'JSON_INCLUDE_DIR',
    'OBS_SDK_ROOT', 'OBS_MUX_SOURCE_DIR', 'OBS_MUX_DEPS_DIR', 'OBS_MUX_BASE_RUNTIME_DIR',
    'OBS_PREVIEW_RESOURCES_DIR', 'OBS_MUX_RTVC_BASELINE_PACKAGE']) assert.ok(content.includes(name), name);
  assert.match(content, /CACHE \{2\} "Portable obs-bridge setup input" FORCE/);
  assert.match(content, /'\.local\\obs-bridge-inputs'/);
  assert.match(content, /'obs-source'/);
  assert.match(content, /inherits = 'obs-bridge-portable-base'/);
  assert.match(content, /OBS_BRIDGE_INPUTS_FILE = \$inputsFile/);
  assert.match(content, /@\('INCLUDE', 'LIB', 'LIBPATH', 'PATH'\)/);
  assert.match(content, /\$nodeDirectory;\$\(\$tools.environment.PATH\)/);
  assert.match(content, /'pthread.h', 'sched.h', 'semaphore.h'/);
  assert.match(content, /'obs-config.h'/);
  assert.match(content, /'obsconfig.h'/);
  assert.match(content, /'util\\simde\\x86\\sse2.h'/);
  assert.match(content, /'win-x64\/node.lib'/);
  assert.match(content, /SHASUMS256.txt/);
  assert.equal(manifest.node.sdkVersion, '24.22.1');
  assert.deepEqual(manifest.node.supportedMajors, [24, 26]);
  assert.match(content, /\$sdkVersion = \$manifest.node.sdkVersion/);
  assert.match(content, /Get-NodeDownload \$sdkVersion/);
  assert.match(content, /nodeVersion = \$sdkVersion; manifestSha256/);
  assert.doesNotMatch(content, /Get-NodeDownload \$node.version/);
  assert.match(content, /-vcvars_ver=14\.44/);
  assert.ok(content.includes("$environment.VCToolsVersion -notmatch '^14\\.44\\.'"));
  assert.doesNotMatch(content, /git(?:\.exe)?[^\n]*(?:restore|reset --hard)|ctest\.exe/);
  assert.doesNotMatch(content, /--build|Build-ObsBridge|\[switch\]\$InputsOnly/);
});

test('native commands repair inherited PowerShell module paths for CMake child processes', windows, () => fixture(directory => {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const modules = path.join(directory, 'Modules');
  const utility = path.join(modules, 'Microsoft.PowerShell.Utility');
  fs.mkdirSync(utility, { recursive: true });
  fs.writeFileSync(path.join(utility, 'Microsoft.PowerShell.Utility.psd1'),
    "@{ ModuleVersion='1.0'; GUID='b8a8b71d-ce7b-4801-b2a4-0acefd508882'; PowerShellVersion='7.0' }");
  for (const entry of ['setup', 'compile', 'test']) {
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `
      $ErrorActionPreference='Stop';
      . ${quote(path.join(root, 'scripts', `${entry}-obs-bridge.ps1`))};
      & (Join-Path $PSHOME 'powershell.exe') -NoProfile -Command "Get-FileHash -LiteralPath ${quote(script)} -Algorithm SHA256 | ConvertTo-Json -Compress";
      exit $LASTEXITCODE`], {
      encoding: 'utf8', timeout: 30000, env: { ...process.env, PSModulePath: modules },
    });
    assert.ifError(result.error);
    passed(result);
    assert.equal(JSON.parse(result.stdout.trim()).Hash.toLowerCase(),
      crypto.createHash('sha256').update(fs.readFileSync(script)).digest('hex'));
  }
}));

for (const mode of ['normal', 'isolated', 'failure', 'check-only']) {
  test(`native start uses the requested saved data and restores environment (${mode})`, windows, () => fixture(directory => {
    const build = path.join(directory, 'build');
    const profile = path.join(directory, 'profile');
    fs.mkdirSync(build);
    for (const file of ['obs_bridge.node', 'obs_backend.exe']) fs.writeFileSync(path.join(build, file), 'fixture');
    fs.writeFileSync(path.join(build, 'bridge-runtime-path.txt'), build);
    const extra = mode === 'isolated' || mode === 'check-only' ? `-ProfilePath ${quote(profile)}` : '';
    passed(ps(directory, `
      $env:NAIR_CACHE_DIR='inherited-profile';
      $env:NAIR_OBS_BACKEND='previous-backend';
      $env:NAIR_WINDOWS_ADDON='previous-windows-addon';
      $originalPath=$env:PATH;
      $originalCwd=(Get-Location).Path;
      function node {
        if ($args[0] -eq '-p') { '26.12.1'; $global:LASTEXITCODE=0; return };
        Write-Json (Join-Path $fixture 'call.json') @{arguments=@($args)};
        if ($args[1] -eq 'development-start') {
          Write-Json (Join-Path $fixture 'launch.json') @{cache=$env:NAIR_CACHE_DIR;arguments=@($args);cwd=(Get-Location).Path}
        };
        $global:LASTEXITCODE=${mode === 'failure' ? 7 : 0}
      };
      try {
        & ${quote(path.join(root, 'scripts', 'start-obs-bridge.ps1'))} -BuildDirectory ${quote(build)} ${extra} ${mode === 'check-only' ? '-CheckOnly' : ''};
        ${mode === 'failure' ? "throw 'Expected failure missing'" : ''}
      } catch {
        ${mode === 'failure' ? "if ($_ -notmatch 'N Air exited with code 7') { throw }" : 'throw'}
      };
      if ($env:NAIR_CACHE_DIR -ne 'inherited-profile' -or $env:NAIR_OBS_BACKEND -ne 'previous-backend' -or $env:NAIR_WINDOWS_ADDON -ne 'previous-windows-addon' -or $env:PATH -ne $originalPath -or (Get-Location).Path -ne $originalCwd) { throw 'Environment was not restored' }`));
    const launchFile = path.join(directory, 'launch.json');
    if (mode === 'check-only') {
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'call.json'), 'utf8')).arguments,
        [path.join(root, 'bin', 'obs-bridge-package-cli.js'), 'development-check', build]);
      assert.ok(!fs.existsSync(launchFile));
      assert.ok(!fs.existsSync(profile));
    } else {
      const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
      assert.equal(launch.cache, mode === 'isolated' ? profile : null);
      assert.deepEqual(launch.arguments, [path.join(root, 'bin', 'obs-bridge-package-cli.js'), 'development-start', build]);
      assert.equal(launch.cwd.toLowerCase(), root.toLowerCase());
      assert.equal(fs.existsSync(profile), mode === 'isolated');
    }
  }));
}

for (const mode of ['enabled', 'missing', 'failure', 'check-only']) {
  test(`native start explicitly selects the Windows addon (${mode})`, windows, () => fixture(directory => {
    const build = path.join(directory, 'build');
    fs.mkdirSync(build);
    for (const file of ['obs_bridge.node', 'obs_backend.exe']) fs.writeFileSync(path.join(build, file), 'fixture');
    fs.writeFileSync(path.join(build, 'bridge-runtime-path.txt'), build);
    const addon = path.join(build, 'nair_windows.node');
    if (mode !== 'missing') fs.writeFileSync(addon, 'fixture');
    passed(ps(directory, `
      $env:NAIR_WINDOWS_ADDON='previous-windows-addon';
      function node {
        if ($args[0] -eq '-p') { '24.22.1'; $global:LASTEXITCODE=0; return };
        ${mode === 'missing' ? "throw 'Windows addon is missing'" : ''};
        Write-Json (Join-Path $fixture 'call.json') @{arguments=@($args)};
        if ($args[1] -eq 'development-start') {
          Write-Json (Join-Path $fixture 'launch.json') @{arguments=@($args)}
        };
        $global:LASTEXITCODE=${mode === 'failure' ? 7 : 0}
      };
      try {
        & ${quote(path.join(root, 'scripts', 'start-obs-bridge.ps1'))} -BuildDirectory ${quote(build)} -WindowsNative ${mode === 'check-only' ? '-CheckOnly' : ''};
        ${['missing', 'failure'].includes(mode) ? "throw 'Expected failure missing'" : ''}
      } catch {
        ${mode === 'missing' ? "if ($_ -notmatch 'Windows addon is missing') { throw }" : mode === 'failure' ? "if ($_ -notmatch 'N Air exited with code 7') { throw }" : 'throw'}
      };
      if ($env:NAIR_WINDOWS_ADDON -ne 'previous-windows-addon') { throw 'Addon environment was not restored' };
      exit 0`));
    const launchFile = path.join(directory, 'launch.json');
    if (mode === 'check-only') {
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'call.json'), 'utf8')).arguments,
        [path.join(root, 'bin', 'obs-bridge-package-cli.js'), 'development-check', build, '--windows-native']);
    }
    if (mode === 'missing' || mode === 'check-only') assert.ok(!fs.existsSync(launchFile));
    else assert.deepEqual(JSON.parse(fs.readFileSync(launchFile, 'utf8')).arguments,
      [path.join(root, 'bin', 'obs-bridge-package-cli.js'), 'development-start', build, '--windows-native']);
  }));
}

const compileScript = path.join(root, 'scripts', 'compile-obs-bridge.ps1');
const testScript = path.join(root, 'scripts', 'test-obs-bridge.ps1');

test('native test entry point runs serial CTest without acquisition or compilation', windows, () => fixture(directory => {
  passed(ps(directory, `
    . ${quote(testScript)} -PresetName 'custom-preset' -TestRegex '^transport$';
    if ($PresetName -ne 'custom-preset' -or $TestRegex -ne '^transport$') { throw 'Arguments were reset' };
    $script:calls=@();
    function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) { $script:calls+=@{exe=$exe;arguments=$arguments;cwd=$cwd} };
    Test-ObsBridge $fixture 'fixture-ctest.exe' $PresetName '';
    Test-ObsBridge $fixture 'fixture-ctest.exe' $PresetName $TestRegex;
    Write-Json (Join-Path $fixture 'calls.json') $script:calls`));
  const calls = JSON.parse(fs.readFileSync(path.join(directory, 'calls.json'), 'utf8'));
  const args = ['--preset', 'custom-preset', '--output-on-failure', '--no-tests=error', '--parallel', '1'];
  assert.deepEqual(calls.map(call => call.arguments), [args, [...args, '--tests-regex', '^transport$']]);
  for (const call of calls) {
    assert.equal(call.exe, 'fixture-ctest.exe');
    assert.equal(call.cwd, path.join(directory, 'native', 'obs-bridge'));
  }
  assert.equal(require('../../../package.json').scripts['native:test'],
    'powershell -NoProfile -ExecutionPolicy Bypass -File scripts/test-obs-bridge.ps1');
  assert.doesNotMatch(fs.readFileSync(testScript, 'utf8'), /Build-ObsBridge|Invoke-ObsBridgeSetup/);
}));

test('native test entry point checks setup and propagates failures', windows, () => fixture(directory => {
  failed(ps(directory, `
    . ${quote(testScript)};
    function Assert-BridgeCompileNode {};
    function Get-BridgeCompileToolchain { throw 'missing setup fixture' };
    function Test-ObsBridge { throw 'TEST MUST NOT RUN' };
    Invoke-ObsBridgeTest`), /missing setup fixture/);
  fs.mkdirSync(path.join(directory, 'native', 'obs-bridge'), { recursive: true });
  failed(ps(directory, `
    . ${quote(testScript)};
    function fixture-ctest.exe { $global:LASTEXITCODE=7 };
    Test-ObsBridge $fixture 'fixture-ctest.exe' 'custom-preset' ''`), /Native tests.*failed with exit code 7/);
}));

test('selection preserves legacy defaults and round-trips either supplier without building', windows, () => fixture(directory => {
  passed(ps(directory, `
    $legacy=Get-ObsBridgeSelection $fixture;
    if ($legacy.presetName -ne 'obs-bridge-local' -or $legacy.binaryDirectory -ne (Join-Path $fixture 'native\\obs-bridge\\build-portable')) { throw 'Legacy defaults changed' };
    foreach ($supplier in @('streamlabs','upstream')) {
      $binary=Join-Path $fixture "build-$supplier";
      Write-ObsBridgeSelection $fixture "obs-bridge-$supplier" $binary $supplier 'test-version';
      $selected=Get-ObsBridgeSelection $fixture;
      if ($selected.presetName -ne "obs-bridge-$supplier" -or $selected.binaryDirectory -ne $binary) { throw 'Selection mismatch' };
      if (Test-Path -LiteralPath $binary) { throw 'Selection must not build' }
    }`));
}));

test('invalid selection fails closed without replacing the prior selection', windows, () => fixture(directory => {
  const local = path.join(directory, '.local');
  fs.mkdirSync(local);
  const selection = path.join(local, 'obs-bridge-selection.json');
  const content = JSON.stringify({ schemaVersion: 1, owner: 'user-owned', presetName: 'legacy', binaryDirectory: directory, supplier: 'current', version: 'test' });
  fs.writeFileSync(selection, content);
  failed(ps(directory, `Get-ObsBridgeSelection $fixture`), /Invalid bridge selection/);
  failed(ps(directory, `Write-ObsBridgeSelection $fixture 'next' $fixture 'upstream' '33.0.1'`), /Invalid bridge selection/);
  assert.equal(fs.readFileSync(selection, 'utf8'), content);
}));

test('compile and test resolve selection without supplier-specific execution', windows, () => fixture(directory => {
  for (const entry of ['compile', 'test']) {
    passed(ps(directory, `
      . ${quote(path.join(root, 'scripts', `${entry}-obs-bridge.ps1`))};
      function Assert-BridgeCompileNode {};
      function Get-ObsBridgeSelection { @{presetName='fixture-selected'} };
      function Get-BridgeCompileToolchain($root,$preset) {
        if ($preset -ne 'fixture-selected') { throw 'Selected preset ignored' };
        @{cmake=(Join-Path $PSHOME 'powershell.exe')}
      };
      function Build-ObsBridge($root,$cmake,$preset) { if ($preset -ne 'fixture-selected') { throw 'Wrong build' } };
      function Require-File {};
      function Test-ObsBridge($root,$ctest,$preset,$regex) { if ($preset -ne 'fixture-selected') { throw 'Wrong test' } };
      ${entry === 'compile' ? 'Invoke-ObsBridgeCompile' : 'Invoke-ObsBridgeTest'}`));
    const content = fs.readFileSync(path.join(root, 'scripts', `${entry}-obs-bridge.ps1`), 'utf8');
    assert.doesNotMatch(content, /Supplier|streamlabs|upstream/);
  }
}));

test('compile preserves custom preset and refuses missing setup without acquisition', windows, () => fixture(directory => {
  passed(ps(directory, `
    . ${quote(compileScript)} -PresetName 'custom-preset';
    if ($PresetName -ne 'custom-preset') { throw 'Preset was reset' }`));
  failed(ps(directory, `
    . ${quote(compileScript)};
    function Get-PinnedDownload { throw 'NETWORK MUST NOT RUN' };
    Get-BridgeCompileToolchain $fixture 'custom-preset'`), /Run pnpm run native:setup first/);
  const native = path.join(directory, 'native', 'obs-bridge');
  fs.mkdirSync(native, { recursive: true });
  fs.writeFileSync(path.join(native, 'CMakeUserPresets.json'), JSON.stringify({
    version: 3,
    configurePresets: [{ name: 'custom-preset', vendor: { 'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1', inputsDirectory: directory } } }],
  }));
  failed(ps(directory, `. ${quote(compileScript)}; Get-BridgeCompileToolchain $fixture 'custom-preset'`), /Setup toolchain is missing/);
}));

for (const version of ['24.22.1', '26.12.1', '24.13.0', '25.0.0', '27.0.0']) {
  test(`compile checks Node ${version} before building`, windows, () => fixture(directory => {
    const result = ps(directory, `
      . ${quote(compileScript)};
      function node.exe { '{"version":"${version}","arch":"x64","platform":"win32"}'; $global:LASTEXITCODE=0 };
      Assert-BridgeCompileNode`);
    if (['24.22.1', '26.12.1'].includes(version)) passed(result);
    else failed(result, /Use Windows x64 Node.js 24/);
  }));
}

test('compile builds the selected native preset before compiling application assets', windows, () => fixture(directory => {
  passed(ps(directory, `
    . ${quote(path.join(root, 'scripts', 'compile-obs-bridge.ps1'))};
    $script:calls=@();
    function Get-PresetDocument { @{configurePresets=@(@{name='fixture-preset';binaryDir=(Join-Path $fixture 'build')})} };
    function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) { $script:calls+=@{exe=$exe;arguments=$arguments;cwd=$cwd;stage=$stage} };
    Build-ObsBridge $fixture 'fixture-cmake.exe' 'fixture-preset';
    Write-Json (Join-Path $fixture 'calls.json') $script:calls`));
  const calls = JSON.parse(fs.readFileSync(path.join(directory, 'calls.json'), 'utf8'));
  assert.deepEqual(calls.map(call => call.arguments), [
    ['--preset', 'fixture-preset'], ['--build', '--preset', 'fixture-preset'],
    [path.join(directory, 'bin', 'obs-bridge-package-cli.js'), 'development-stage', path.join(directory, 'build')],
    ['run', 'compile'],
  ]);
  assert.deepEqual(calls.map(call => call.cwd), [path.join(directory, 'native', 'obs-bridge'), path.join(directory, 'native', 'obs-bridge'), directory, directory]);
  assert.equal(calls[2].exe, 'node.exe');
  assert.equal(calls[3].exe, 'pnpm.cmd');
}));

for (const failedStage of ['Native configure', 'Native build', 'Native stage', 'Application compile']) {
  test(`setup stops on ${failedStage} failure`, windows, () => fixture(directory => {
    const result = ps(directory, `
      . ${quote(path.join(root, 'scripts', 'compile-obs-bridge.ps1'))};
      function Get-PresetDocument { @{configurePresets=@(@{name='fixture-preset';binaryDir=(Join-Path $fixture 'build')})} };
      function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) {
        Add-Content -LiteralPath (Join-Path $fixture 'stages.txt') $stage;
        if ($stage -eq '${failedStage}') { throw 'fixture failure' }
      };
      Build-ObsBridge $fixture 'fixture-cmake.exe' 'fixture-preset'`);
    failed(result, /fixture failure/);
    const stages = fs.readFileSync(path.join(directory, 'stages.txt'), 'utf8').trim().split(/\r?\n/);
    const expected = ['Native configure', 'Native build', 'Native stage', 'Application compile'];
    assert.deepEqual(stages, expected.slice(0, expected.indexOf(failedStage) + 1));
  }));
}

test('command failures propagate and restore the working directory', windows, () => fixture(directory => {
  failed(ps(directory, `
    . ${quote(path.join(root, 'scripts', 'compile-obs-bridge.ps1'))};
    function fixture-command { $global:LASTEXITCODE=7 };
    $before=(Get-Location).Path;
    try { Invoke-BridgeCompileCommand 'fixture-command' @() $fixture 'Fixture stage' }
    finally { if ((Get-Location).Path -ne $before) { throw 'Working directory leaked' } }`), /Fixture stage failed with exit code 7/);
}));

test('cache rejects wrong SHA256 and size without acquisition', windows, () => fixture(directory => {
  const bytes = Buffer.from('verified fixture');
  fs.writeFileSync(path.join(directory, 'fixture.zip'), bytes);
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  passed(ps(directory, `$input=@{file='fixture.zip';sha256='${sha}';bytes=${bytes.length};url='https://invalid.example/never'}; function curl.exe { throw 'NETWORK MUST NOT RUN' }; Get-PinnedDownload $input $fixture | Out-Null`));
  failed(ps(directory, `$input=@{file='fixture.zip';sha256='${'0'.repeat(64)}';bytes=${bytes.length};url='https://invalid.example/never'}; function curl.exe { throw 'NETWORK MUST NOT RUN' }; Get-PinnedDownload $input $fixture`), /SHA256 mismatch/);
  failed(ps(directory, `Assert-Download (Join-Path $fixture 'fixture.zip') '${sha}' ${bytes.length + 1}`), /size mismatch/);
}));

test('failed acquisition never promotes corrupt staging and cleans its download', windows, () => fixture(directory => {
  const result = ps(directory, 'function curl.exe { $output=$args[[Array]::IndexOf($args,\'--output\')+1]; Write-Utf8 $output \'bad\'; $global:LASTEXITCODE=0 }; Get-PinnedDownload @{file=\'bad.zip\';sha256=(\'0\'*64);bytes=3;url=\'https://invalid.example/mock\'} $fixture');
  failed(result, /SHA256 mismatch/);
  assert.ok(!fs.existsSync(path.join(directory, 'bad.zip')));
  assert.ok(!fs.existsSync(path.join(directory, 'bad.zip.download')));
}));

test('official Node checksum must uniquely name the matching x64 SDK', windows, () => fixture(directory => {
  const sums = path.join(directory, 'node-24.22.1-SHASUMS256.txt');
  function writeSums(text) {
    fs.writeFileSync(sums, text);
    fs.writeFileSync(`${sums}.receipt.json`, JSON.stringify({ bytes: Buffer.byteLength(text), sha256: crypto.createHash('sha256').update(text).digest('hex') }));
  }
  writeSums(`${'a'.repeat(64)}  win-arm64/node.lib\n`);
  failed(ps(directory, "Get-NodeDownload '24.22.1' 'win-x64/node.lib' $fixture 'https://nodejs.org/dist'"), /Missing or ambiguous official Node checksum/);
  writeSums(`${'a'.repeat(64)}  win-x64/node.lib\n${'b'.repeat(64)}  win-x64/node.lib\n`);
  failed(ps(directory, "Get-NodeDownload '24.22.1' 'win-x64/node.lib' $fixture 'https://nodejs.org/dist'"), /Missing or ambiguous official Node checksum/);
}));

test('component receipts detect unknown/modified/partial inputs and resume owned staging', windows, () => fixture(directory => {
  passed(ps(directory, "$script:inputsRoot=$fixture; New-Item -ItemType Directory (Join-Path $fixture 'sdk.stage') | Out-Null; Write-Utf8 (Join-Path $fixture 'sdk.stage\\partial') 'partial'; Ensure-Component 'sdk' {param($stage) Write-Utf8 (Join-Path $stage 'obs.h') 'header'} | Out-Null; Ensure-Component 'sdk' {throw 'MUST NOT RECREATE'} | Out-Null"));
  fs.writeFileSync(path.join(directory, 'sdk', 'obs.h'), 'tampered');
  failed(ps(directory, "$script:inputsRoot=$fixture; Ensure-Component 'sdk' {throw 'MUST NOT RECREATE'}"), /Modified setup input/);
  fs.unlinkSync(path.join(directory, 'sdk.receipt.json'));
  failed(ps(directory, "$script:inputsRoot=$fixture; Ensure-Component 'sdk' {throw 'MUST NOT RECREATE'}"), /Required file missing/);
}));

test('directory promotion preserves hidden git files and never merges a partial destination', windows, () => fixture(directory => {
  passed(ps(directory, "$stage=Join-Path $fixture 'source.stage'; New-Item -ItemType Directory (Join-Path $stage '.git') | Out-Null; Write-Utf8 (Join-Path $stage '.git\\config') 'git fixture'; (Get-Item -LiteralPath (Join-Path $stage '.git') -Force).Attributes=[IO.FileAttributes]::Directory -bor [IO.FileAttributes]::Hidden; Move-SetupDirectory $stage (Join-Path $fixture 'source')"));
  assert.equal(fs.readFileSync(path.join(directory, 'source', '.git', 'config'), 'utf8'), 'git fixture');
  assert.ok(!fs.existsSync(path.join(directory, 'source.stage')));
  fs.mkdirSync(path.join(directory, 'source.stage'));
  fs.writeFileSync(path.join(directory, 'source.stage', 'user-file'), 'keep');
  failed(ps(directory, "Move-SetupDirectory (Join-Path $fixture 'source.stage') (Join-Path $fixture 'source')"), /Refusing existing setup destination/);
  assert.equal(fs.readFileSync(path.join(directory, 'source.stage', 'user-file'), 'utf8'), 'keep');
}));

test('base runtime filters only staging and retains native runtime/resources/licenses', windows, () => fixture(directory => {
  const stage = path.join(directory, 'runtime.stage');
  const runtime = path.join(stage, 'obs-studio-node');
  fs.mkdirSync(runtime, { recursive: true });
  const keep = ['obs.dll', 'obs-ffmpeg-mux.exe', 'LICENSE'];
  const discard = ['obs-studio-node.node', 'client.exe.lib', 'obs.lib', 'obs.pdb', 'package.json', 'index.js', 'debug.log'];
  for (const name of [...keep, ...discard]) fs.writeFileSync(path.join(runtime, name), name);
  for (const name of ['data', 'resources', 'obs-plugins', 'licenses', 'client']) fs.mkdirSync(path.join(runtime, name));
  fs.writeFileSync(path.join(stage, 'archive-package.json'), 'discard');
  fs.writeFileSync(path.join(directory, 'installed-package'), 'untouched');
  passed(ps(directory, "Select-BaseRuntimeFiles (Join-Path $fixture 'runtime.stage')"));
  assert.deepEqual(fs.readdirSync(runtime).sort(), [...keep, 'data', 'resources', 'obs-plugins', 'licenses'].sort());
  assert.deepEqual(fs.readdirSync(stage), ['obs-studio-node']);
  assert.equal(fs.readFileSync(path.join(directory, 'installed-package'), 'utf8'), 'untouched');
}));

test('RTVC defaults require the deploy checksum guard; explicit invalid inputs fail', windows, () => fixture(directory => {
  const patches = path.join(directory, 'native', 'obs-bridge', 'patches');
  fs.mkdirSync(patches, { recursive: true });
  const installed = path.join(directory, 'node_modules', 'obs-studio-node');
  fs.mkdirSync(installed, { recursive: true });
  const guard = path.join(patches, 'deploy-mux-rtvc.ps1');
  fs.writeFileSync(guard, "param($BaselinePackage,$OutputDir,[switch]$CheckInputsOnly); if (-not $CheckInputsOnly) { throw 'must check only' }; throw 'Pinned RTVC input mismatch'");
  passed(ps(directory, "$value=Resolve-RtvcBaseline $fixture '' (Join-Path $fixture 'output'); if ($value -ne '') { throw 'unverified baseline accepted' }"));
  failed(ps(directory, "Resolve-RtvcBaseline $fixture (Join-Path $fixture 'node_modules\\obs-studio-node') (Join-Path $fixture 'output')"), /Pinned RTVC input mismatch/);
  fs.writeFileSync(guard, "param($BaselinePackage,$OutputDir,[switch]$CheckInputsOnly); if (-not $CheckInputsOnly) { throw 'must check only' }; 'verified'");
  passed(ps(directory, "$value=Resolve-RtvcBaseline $fixture '' (Join-Path $fixture 'output'); if ($value -ne (Join-Path $fixture 'node_modules\\obs-studio-node')) { throw 'default baseline not selected' }"));
}));

test('owned preset merge preserves schema and unrelated configure/build/test/vendor fields', windows, () => fixture(directory => {
  const presetPath = path.join(directory, 'presets.json');
  const other = { name: 'user-preset', generator: 'Ninja', cacheVariables: { KEEP: 'yes' } };
  const document = { version: 6, configurePresets: [other], buildPresets: [{ name: 'user-build', configurePreset: 'user-preset' }], testPresets: [{ name: 'user-test', configurePreset: 'user-preset' }], vendor: { 'example/test/1': { untouched: true } } };
  fs.writeFileSync(presetPath, JSON.stringify(document));
  passed(ps(directory, "$path=Join-Path $fixture 'presets.json'; $preset=@{name='obs-bridge-test';inherits='obs-bridge-portable-base';vendor=@{'n-air-app/obs-bridge-setup/1'=@{owner='setup-obs-bridge.ps1'}};environment=@{PATH='node24;msvc'}}; Set-OwnedPreset $path 'obs-bridge-test' $preset; $preset.environment.PATH='node24;new-msvc'; Set-OwnedPreset $path 'obs-bridge-test' $preset"));
  const merged = JSON.parse(fs.readFileSync(presetPath));
  assert.equal(merged.version, 6);
  assert.deepEqual(merged.configurePresets[0], other);
  assert.equal(merged.configurePresets.length, 2);
  assert.equal(merged.configurePresets[1].environment.PATH, 'node24;new-msvc');
  assert.deepEqual(merged.vendor, document.vendor);
  for (const key of ['buildPresets', 'testPresets']) {
    assert.deepEqual(merged[key][0], document[key][0]);
    assert.equal(merged[key].length, 2);
    assert.equal(merged[key][1].name, 'obs-bridge-test');
    assert.equal(merged[key][1].configurePreset, 'obs-bridge-test');
  }
}));

test('archive traversal is rejected before extraction', windows, () => fixture(directory => {
  failed(ps(directory, "function tar.exe { if ($args[0] -ne '-tf') { throw 'EXTRACTION MUST NOT RUN' }; '../outside.txt'; $global:LASTEXITCODE=0 }; Expand-VerifiedArchive 'mock.tar.gz' $fixture"), /Unsafe archive entry/);
}));

for (const version of ['24.22.1', '26.12.1']) {
  test(`Node ${version} reaches the unowned-directory guard before network or checkout`, windows, () => fixture(directory => {
    fs.writeFileSync(path.join(directory, 'user-file'), 'preserve me');
    const result = ps(directory, `
      $InputsDirectory=$fixture; $PresetName='offline-guard-test';
      function node.exe { '{"version":"${version}","arch":"x64","platform":"win32","execPath":"C:\\\\node\\\\node.exe"}'; $global:LASTEXITCODE=0 };
      function Get-VsTools { @{ environment=@{INCLUDE='mock';LIB='mock';LIBPATH='mock';PATH=$env:PATH} } };
      function curl.exe { throw 'NETWORK MUST NOT RUN' };
      Invoke-ObsBridgeSetup`);
    failed(result, /Refusing unowned inputs directory/);
    assert.deepEqual(fs.readdirSync(directory), ['user-file']);
    assert.equal(fs.readFileSync(path.join(directory, 'user-file'), 'utf8'), 'preserve me');
  }));
}

for (const version of ['24.13.0', '25.0.0', '27.0.0']) {
  test(`Node ${version} is rejected before acquisition`, windows, () => fixture(directory => {
    const result = ps(directory, `
      function node.exe { '{"version":"${version}","arch":"x64","platform":"win32","execPath":"C:\\\\node\\\\node.exe"}'; $global:LASTEXITCODE=0 };
      function Get-VsTools { throw 'TOOLS MUST NOT RUN' };
      Invoke-ObsBridgeSetup`);
    failed(result, /Use Windows x64 Node.js 24/);
    assert.deepEqual(fs.readdirSync(directory), []);
  }));
}

test('interrupted source promotion preserves both partial checkout and staging', windows, () => fixture(directory => {
  const manifestPath = path.join(root, 'scripts', 'obs-bridge-setup-inputs.json');
  const productPath = path.join(root, 'native', 'obs-bridge', 'patches', 'full-product-inputs.json');
  const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(path.join(directory, 'setup-owner.json'), JSON.stringify({ owner: 'setup-obs-bridge.ps1', schemaVersion: 1, nodeVersion: '24.22.1', manifestSha256: digest(manifestPath), prebuiltManifestSha256: digest(productPath) }));
  for (const name of ['obs-source', 'obs-source.stage']) {
    fs.mkdirSync(path.join(directory, name));
    fs.writeFileSync(path.join(directory, name, 'user-file'), 'preserve');
  }
  const result = ps(directory, `
    $InputsDirectory=$fixture; $PresetName='offline-guard-test';
    function node.exe { '{"version":"24.22.1","arch":"x64","platform":"win32","execPath":"C:\\\\node24\\\\node.exe"}'; $global:LASTEXITCODE=0 };
    function Get-VsTools { @{ environment=@{INCLUDE='mock';LIB='mock';LIBPATH='mock';PATH=$env:PATH} } };
    function curl.exe { throw 'NETWORK MUST NOT RUN' };
    Invoke-ObsBridgeSetup`);
  failed(result, /Incomplete source promotion without receipt/);
  for (const name of ['obs-source', 'obs-source.stage']) assert.equal(fs.readFileSync(path.join(directory, name, 'user-file'), 'utf8'), 'preserve');
}));

test('user-owned/incompatible presets are refused without modifying user files', windows, () => fixture(directory => {
  const presetPath = path.join(directory, 'presets.json');
  for (const document of [{ version: 2 }, { version: 3, configurePresets: [{ name: 'obs-bridge-local' }] }, { version: 3, configurePresets: {} }]) {
    const original = JSON.stringify(document);
    fs.writeFileSync(presetPath, original);
    failed(ps(directory, "Set-OwnedPreset (Join-Path $fixture 'presets.json') 'obs-bridge-local' @{name='obs-bridge-local'}"), /Incompatible|user-owned/);
    assert.equal(fs.readFileSync(presetPath, 'utf8'), original);
  }
}));
