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
const officialScript = path.join(root, 'scripts', 'setup-obs-official.ps1');
const commonScript = path.join(root, 'scripts', 'obs-bridge-setup-common.ps1');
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
    `$ErrorActionPreference='Stop';
      trap {
        $exception=$_.Exception;
        while ($null -ne $exception) {
          [Console]::Error.WriteLine(('SETUP_EXCEPTION type={0} hresult=0x{1:X8} fixture={2} pid={3}' -f $exception.GetType().FullName,$exception.HResult,${quote(directory)},$PID));
          $exception=$exception.InnerException
        };
        break
      };
      . ${quote(script)}; $fixture=${quote(directory)}; ${code}`,
  ], {
    encoding: 'utf8', timeout: 120000,
    env: { ...process.env, PSModulePath: path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') },
  });
  assert.ifError(result.error);
  return result;
}
function passed(result) { assert.equal(result.status, 0, result.stdout + result.stderr); }
function failed(result, message) { assert.notEqual(result.status, 0); assert.match(result.stdout + result.stderr, message); }

test('shared setup manifest pins only the consumed JSON and Node SDK contracts', () => {
  assert.equal(manifest.json.sha256, 'bac28658a4c9410faa55960a70c1ac541e8a51bbaae57dc395e23ca5abd3159a');
  assert.equal(manifest.json.bytes, 982475);
  assert.match(manifest.json.url, /\/aa0e847e5b57a00696bdcb6a834b927231b81613\//);
  for (const input of [manifest.json]) {
    assert.match(input.url, /^https:\/\//);
    assert.match(input.sha256, /^[a-f0-9]{64}$/);
    assert.ok(input.bytes > 0);
  }
  assert.equal(manifest.node.sdkVersion, '24.22.1');
  assert.deepEqual(manifest.node.supportedMajors, [24, 26]);
});

test('setup defaults to official and never acquires the old source-built routes', () => {
  const content = fs.readFileSync(script, 'utf8');
  assert.match(content, /\$PresetName = 'obs-bridge-official'/);
  assert.match(content, /\$Supplier = 'official'/);
  assert.match(content, /if \(\$Supplier -ne 'official'\)/);
  assert.match(content, /setup-obs-official\.ps1/);
  assert.match(content, /Invoke-ObsOfficialSetup/);
  assert.ok(content.indexOf('$ready = Invoke-ObsOfficialSetup') < content.indexOf('Write-ObsBridgeSelection $root'));
  assert.doesNotMatch(content, /Get-PinnedDownload|Get-NodeDownload|Invoke-Git|setup-obs-upstream|full-product-inputs|Resolve-RtvcBaseline|Select-BaseRuntimeFiles/);
  assert.doesNotMatch(content, /--build|Build-ObsBridge|ctest\.exe/);
  const presets = require('../CMakePresets.json');
  assert.deepEqual(presets.configurePresets.map(preset => preset.name), ['obs-bridge-official-base']);
  assert.equal(presets.configurePresets[0].cacheVariables.OBS_USE_OFFICIAL_RUNTIME, 'ON');
  assert.equal(presets.configurePresets[0].cacheVariables.BUILD_TESTING, 'ON');
  assert.equal(presets.configurePresets[0].cacheVariables.ELECTRON_EXECUTABLE,
    // CMake expands this variable, not JavaScript.
    // eslint-disable-next-line no-template-curly-in-string
    '${sourceDir}/../../node_modules/electron/dist/electron.exe');
  assert.equal(presets.configurePresets[0].generator, 'Ninja');
});

test('official setup contract keeps verified inputs isolated and OBS build-free', () => {
  const content = fs.readFileSync(officialScript, 'utf8');
  for (const name of ['NODE_INCLUDE_DIR', 'NODE_LIBRARY', 'NODE_EXECUTABLE', 'JSON_INCLUDE_DIR',
    'OBS_SDK_ROOT', 'OBS_UPSTREAM_DEPS_DIR', 'OBS_OFFICIAL_INPUTS_DIR', 'OBS_OFFICIAL_QT_DIR',
    'OBS_RUNTIME_DIR']) assert.ok(content.includes(name), name);
  assert.match(content, /"Pinned official input" FORCE/);
  assert.match(content, /'\.local\\obs-official-30\.2\.3-inputs'/);
  assert.match(content, /'native\\obs-bridge\\build-official-30\.2\.3-ninja'/);
  assert.match(content, /'obs-source'/);
  assert.match(content, /OBS_BRIDGE_INPUTS_FILE = \$inputsFile/);
  assert.match(content, /inherits = 'obs-bridge-official-base'/);
  assert.match(content, /@\('INCLUDE', 'LIB', 'LIBPATH', 'PATH',/);
  assert.match(content, /\$environment.PATH = "\$\(Split-Path \$node.execPath\);/);
  assert.match(content, /'pthread.h', 'sched.h', 'semaphore.h'/);
  assert.match(content, /'obsconfig.h'/);
  assert.match(content, /'win-x64\/node.lib'/);
  assert.match(fs.readFileSync(commonScript, 'utf8'), /SHASUMS256.txt/);
  assert.match(content, /\$sdkVersion = \$common.node.sdkVersion/);
  assert.match(content, /Get-NodeDownload \$sdkVersion/);
  assert.doesNotMatch(content, /Get-NodeDownload \$node.version/);
  assert.doesNotMatch(content, /git(?:\.exe)?[^\n]*(?:restore|reset --hard)|ctest\.exe/);
  assert.doesNotMatch(content, /--build|Build-ObsBridge|full-product-inputs|deploy-mux-|Resolve-RtvcBaseline/);
});

test('official runtime stage keeps helper diagnostics out of its return value', windows, () => fixture(directory => {
  const runtime = path.join(directory, 'official-runtime');
  const bin = path.join(runtime, 'bin', '64bit');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'spout-provenance.json'), JSON.stringify({ schema: 3 }));
  fs.writeFileSync(path.join(bin, 'plugins-provenance.json'), '{}');
  passed(ps(directory, `
    . ${quote(officialScript)};
    function Invoke-NoisyFixtureHelper { 'helper diagnostic'; $global:LASTEXITCODE=0 };
    $result = @(Invoke-ObsOfficialRuntimeStage -Root $fixture -NodeExecutable Invoke-NoisyFixtureHelper -Helper fixture -InputsDirectory $fixture -BinaryDirectory $fixture -EnablePlugins);
    if ($result.Count -ne 1 -or $result[0] -ne (Join-Path $fixture 'official-runtime')) { throw 'Helper output contaminated runtime return' }
  `));
}));

for (const supplier of ['current', 'streamlabs', 'upstream', 'unknown']) {
  test(`setup rejects ${supplier} before selection lookup or acquisition`, windows, () => fixture(directory => {
    failed(ps(directory, `
      $Supplier='${supplier}';
      function Get-ObsBridgeSelectionHash { throw 'SELECTION MUST NOT BE READ' };
      function Get-PinnedDownload { throw 'NETWORK MUST NOT RUN' };
      function Invoke-Git { throw 'CHECKOUT MUST NOT RUN' };
      Invoke-SelectedObsBridgeSetup`), /Deprecated or unsupported OBS supplier/);
    assert.deepEqual(fs.readdirSync(directory), []);
  }));
}

for (const mode of ['success', 'failure']) {
  test(`default setup delegates only to official and commits selection after success (${mode})`, windows, () => fixture(directory => {
    const scripts = path.join(directory, 'scripts');
    fs.mkdirSync(scripts);
    for (const file of ['setup-obs-bridge.ps1', 'obs-bridge-setup-common.ps1', 'obs-bridge-selection.ps1']) {
      fs.copyFileSync(path.join(root, 'scripts', file), path.join(scripts, file));
    }
    fs.writeFileSync(path.join(scripts, 'setup-obs-official.ps1'), `
      param($InputsDirectory,$PresetName,$BinaryDirectory)
      function Invoke-ObsOfficialSetup {
        param($InputsDirectory,$PresetName,$BinaryDirectory)
        if ($PresetName -ne 'obs-bridge-official') { throw 'Default preset ignored' }
        ${mode === 'failure' ? "throw 'official fixture failure'" : ''}
        [pscustomobject]@{presetName=$PresetName;binaryDirectory=(Join-Path (Split-Path $PSScriptRoot -Parent) 'build-official-30.2.3-ninja');supplier='official';version='30.2.3'}
      }
    `);
    const local = path.join(directory, '.local');
    fs.mkdirSync(local);
    const selection = path.join(local, 'obs-bridge-selection.json');
    const original = JSON.stringify({ schemaVersion: 1, owner: 'setup-obs-bridge.ps1', presetName: 'obs-bridge-local', binaryDirectory: path.join(directory, 'build-portable'), supplier: 'streamlabs', version: 'obsolete' });
    fs.writeFileSync(selection, original);
    const result = ps(directory, `& ${quote(path.join(scripts, 'setup-obs-bridge.ps1'))}`);
    if (mode === 'failure') {
      failed(result, /official fixture failure/);
      assert.equal(fs.readFileSync(selection, 'utf8'), original);
    } else {
      passed(result);
      const selected = JSON.parse(fs.readFileSync(selection, 'utf8'));
      assert.equal(selected.supplier, 'official');
      assert.equal(selected.presetName, 'obs-bridge-official');
      assert.equal(selected.binaryDirectory, path.join(directory, 'build-official-30.2.3-ninja'));
    }
    assert.ok(!fs.existsSync(`${selection}.setup-stage`));
    assert.ok(!fs.existsSync(path.join(directory, 'build-official-30.2.3-ninja')));
  }));
}

test('setup and standalone compile repair inherited PowerShell module paths for native command children', windows, () => fixture(directory => {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const modules = path.join(directory, 'Modules');
  const utility = path.join(modules, 'Microsoft.PowerShell.Utility');
  fs.mkdirSync(utility, { recursive: true });
  fs.writeFileSync(path.join(utility, 'Microsoft.PowerShell.Utility.psd1'),
    "@{ ModuleVersion='1.0'; GUID='b8a8b71d-ce7b-4801-b2a4-0acefd508882'; PowerShellVersion='7.0' }");
  for (const entry of ['setup', 'compile', 'test']) {
    const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `
      $ErrorActionPreference='Stop';
      ${entry === 'test' ? `. ${quote(script)};` : ''}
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
    function Get-ObsBridgeSelection { @{presetName='obs-bridge-official'} };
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

test('missing selection has no fallback and official selection round-trips without building', windows, () => fixture(directory => {
  failed(ps(directory, 'Get-ObsBridgeSelection $fixture'), /selection is missing/);
  passed(ps(directory, `
    if ((Get-ObsBridgeSelectionHash $fixture) -ne '') { throw 'Missing selection hash' };
    $binary=Join-Path $fixture 'build-official-30.2.3-ninja';
    Write-ObsBridgeSelection $fixture 'obs-bridge-official' $binary 'official' '30.2.3' '';
    $selected=Get-ObsBridgeSelection $fixture;
    if ($selected.presetName -ne 'obs-bridge-official' -or $selected.binaryDirectory -ne $binary -or $selected.supplier -ne 'official' -or $selected.version -ne '30.2.3') { throw 'Selection mismatch' };
    if (Test-Path -LiteralPath $binary) { throw 'Selection must not build' }`));
}));

for (const supplier of ['current', 'streamlabs', 'upstream']) {
  test(`obsolete ${supplier} selection is rejected but official setup may replace it atomically`, windows, () => fixture(directory => {
    const local = path.join(directory, '.local');
    fs.mkdirSync(local);
    const selection = path.join(local, 'obs-bridge-selection.json');
    const content = JSON.stringify({ schemaVersion: 1, owner: 'setup-obs-bridge.ps1', presetName: 'obs-bridge-local', binaryDirectory: path.join(directory, 'build-portable'), supplier, version: 'obsolete' });
    fs.writeFileSync(selection, content);
    failed(ps(directory, 'Get-ObsBridgeSelection $fixture'), /Obsolete or unsupported bridge selection/);
    failed(ps(directory, `Write-ObsBridgeSelection $fixture 'obs-bridge-local' $fixture '${supplier}' 'obsolete' (Get-ObsBridgeSelectionHash $fixture)`), /Obsolete or unsupported bridge selection/);
    failed(ps(directory, 'Write-ObsBridgeSelection $fixture \'obs-bridge-official\' (Join-Path $fixture \'build-official-30.2.3-ninja\') \'official\' \'30.2.3\' \'wrong\''), /selection changed during setup/);
    assert.equal(fs.readFileSync(selection, 'utf8'), content);
    passed(ps(directory, `
      $hash=Get-ObsBridgeSelectionHash $fixture;
      Write-ObsBridgeSelection $fixture 'obs-bridge-official' (Join-Path $fixture 'build-official-30.2.3-ninja') 'official' '30.2.3' $hash;
      if ((Get-ObsBridgeSelection $fixture).supplier -ne 'official') { throw 'Official replacement failed' }`));
    assert.ok(!fs.existsSync(`${selection}.setup-stage`));
    assert.ok(!fs.existsSync(path.join(directory, 'build-official-30.2.3-ninja')));
  }));
}

test('malformed or unowned selection fails closed without replacing the prior selection', windows, () => fixture(directory => {
  const local = path.join(directory, '.local');
  fs.mkdirSync(local);
  const selection = path.join(local, 'obs-bridge-selection.json');
  for (const content of ['{invalid', JSON.stringify({ schemaVersion: 1 }), JSON.stringify({ schemaVersion: 1, owner: 'user-owned', presetName: 'legacy', binaryDirectory: directory, supplier: 'current', version: 'test' })]) {
    fs.writeFileSync(selection, content);
    const error = /ConvertFrom-Json|Invalid/;
    failed(ps(directory, 'Get-ObsBridgeSelection $fixture'), error);
    failed(ps(directory, 'Get-ObsBridgeSelectionHash $fixture'), error);
    failed(ps(directory, 'Write-ObsBridgeSelection $fixture \'obs-bridge-official\' (Join-Path $fixture \'build-official-30.2.3-ninja\') \'official\' \'30.2.3\' \'\''), error);
    assert.equal(fs.readFileSync(selection, 'utf8'), content);
    assert.ok(!fs.existsSync(`${selection}.setup-stage`));
  }
}));

test('compile and test resolve the official selection without acquiring inputs', windows, () => fixture(directory => {
  for (const entry of ['compile', 'test']) {
    passed(ps(directory, `
      . ${quote(path.join(root, 'scripts', `${entry}-obs-bridge.ps1`))};
      function Assert-BridgeCompileNode {};
      function Get-ObsBridgeSelection { @{presetName='obs-bridge-official'} };
      function Get-BridgeCompileToolchain($root,$preset) {
        if ($preset -ne 'obs-bridge-official') { throw 'Selected preset ignored' };
        @{cmake=(Join-Path $PSHOME 'powershell.exe')}
      };
      function Build-ObsBridge($root,$cmake,$preset) { if ($preset -ne 'obs-bridge-official') { throw 'Wrong build' } };
      function Require-File {};
      function Test-ObsBridge($root,$ctest,$preset,$regex) { if ($preset -ne 'obs-bridge-official') { throw 'Wrong test' } };
      ${entry === 'compile' ? 'Invoke-ObsBridgeCompile' : 'Invoke-ObsBridgeTest'}`));
    const content = fs.readFileSync(path.join(root, 'scripts', `${entry}-obs-bridge.ps1`), 'utf8');
    assert.doesNotMatch(content, /streamlabs|upstream|Get-PinnedDownload|Invoke-ObsBridgeSetup|Invoke-SelectedObsBridgeSetup/);
  }
}));

test('compile preserves custom preset and refuses missing setup without acquisition', windows, () => fixture(directory => {
  passed(ps(directory, `
    . ${quote(compileScript)} -PresetName 'custom-preset';
    if ($PresetName -ne 'custom-preset') { throw 'Preset was reset' }`));
  failed(ps(directory, `
    . ${quote(compileScript)};
    function Get-PinnedDownload { throw 'NETWORK MUST NOT RUN' };
    Get-BridgeCompileToolchain $fixture 'custom-preset'`), /selection is missing/);
  passed(ps(directory, 'Write-ObsBridgeSelection $fixture \'obs-bridge-official\' (Join-Path $fixture \'build-official-30.2.3-ninja\') \'official\' \'30.2.3\' \'\''));
  failed(ps(directory, `. ${quote(compileScript)}; Get-BridgeCompileToolchain $fixture 'custom-preset'`), /Preset must match the official setup selection/);
  failed(ps(directory, `. ${quote(compileScript)}; Get-BridgeCompileToolchain $fixture 'obs-bridge-official'`), /Run pnpm run native:setup first/);
  const native = path.join(directory, 'native', 'obs-bridge');
  fs.mkdirSync(native, { recursive: true });
  fs.writeFileSync(path.join(native, 'CMakeUserPresets.json'), JSON.stringify({
    version: 3,
    configurePresets: [{ name: 'obs-bridge-official', binaryDir: path.join(directory, 'build-official-30.2.3-ninja'), vendor: {
      'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1', inputsDirectory: directory },
      'n-air-app/obs-official-setup/1': { owner: 'setup-obs-official.ps1' },
    } }],
  }));
  failed(ps(directory, `. ${quote(compileScript)}; Get-BridgeCompileToolchain $fixture 'obs-bridge-official'`), /Setup toolchain is missing/);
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

{
  test('native compile builds and stages without compiling application assets', windows, () => fixture(directory => {
    passed(ps(directory, `
    . ${quote(path.join(root, 'scripts', 'compile-obs-bridge.ps1'))};
    $script:calls=@();
    function Get-BridgeConfigureState { @{reuse=$false} };
    function Save-BridgeConfigureState {};
    function Get-PresetDocument {
      @{configurePresets=@(@{name='fixture-preset';binaryDir=(Join-Path $fixture 'build')})}
    };
    function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) { $script:calls+=@{exe=$exe;arguments=$arguments;cwd=$cwd;stage=$stage} };
    Build-ObsBridge $fixture 'fixture-cmake.exe' 'fixture-preset';
    Write-Json (Join-Path $fixture 'calls.json') $script:calls`));
    const calls = JSON.parse(fs.readFileSync(path.join(directory, 'calls.json'), 'utf8'));
    assert.deepEqual(calls.map(call => call.arguments), [
      ['--preset', 'fixture-preset'], ['--build', '--preset', 'fixture-preset'],
      [path.join(directory, 'bin', 'obs-bridge-package-cli.js'), 'development-stage', path.join(directory, 'build')],
    ]);
    assert.deepEqual(calls.map(call => call.cwd), [path.join(directory, 'native', 'obs-bridge'), path.join(directory, 'native', 'obs-bridge'), directory]);
    assert.deepEqual(calls.map(call => call.exe), ['fixture-cmake.exe', 'fixture-cmake.exe', 'node.exe']);
  }));

  test('native compile entry point validates before building without requiring pnpm', windows, () => fixture(directory => {
    const result = ps(directory, `
    . ${quote(compileScript)};
    $script:calls=@();
    function Get-ObsBridgeSelection { $script:calls+='selection'; @{presetName='obs-bridge-official'} };
    function Assert-BridgeCompileNode { $script:calls+='node' };
    function Get-BridgeCompileToolchain($root,$preset) {
      if ($preset -ne 'obs-bridge-official') { throw 'Selected preset ignored' };
      $script:calls+='toolchain'; @{cmake='fixture-cmake.exe'}
    };
    function Get-Command($name) {
      throw 'PNPM MUST NOT BE REQUIRED'
    };
    function Build-ObsBridge($root,$cmake,$preset) {
      if ($cmake -ne 'fixture-cmake.exe' -or $preset -ne 'obs-bridge-official') { throw 'Build arguments mismatch' };
      $script:calls+='build'
    };
    Invoke-ObsBridgeCompile;
    Write-Json (Join-Path $fixture 'calls.json') $script:calls`);
    passed(result);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'calls.json'), 'utf8')),
      ['selection', 'node', 'toolchain', 'build']);
    assert.match(result.stdout, /development stage refreshed/);
    assert.match(result.stdout, /Build N Air assets separately/);
  }));

  for (const validation of ['Get-ObsBridgeSelection', 'Assert-BridgeCompileNode', 'Get-BridgeCompileToolchain']) {
    test(`native compile rejects failed ${validation} before building`, windows, () => fixture(directory => {
      failed(ps(directory, `
      . ${quote(compileScript)};
      function Get-ObsBridgeSelection { @{presetName='obs-bridge-official'} };
      function Assert-BridgeCompileNode {};
      function Get-BridgeCompileToolchain { @{cmake='fixture-cmake.exe'} };
      function ${validation} { throw 'validation fixture failure' };
      function Build-ObsBridge { throw 'BUILD MUST NOT RUN' };
      Invoke-ObsBridgeCompile`), /validation fixture failure/);
    }));
  }

  for (const failedStage of ['Native configure', 'Native build', 'Native stage']) {
    test(`native compile stops on ${failedStage} failure without running later stages`, windows, () => fixture(directory => {
      const result = ps(directory, `
      . ${quote(path.join(root, 'scripts', 'compile-obs-bridge.ps1'))};
      function Get-BridgeConfigureState { @{reuse=$false} };
      function Save-BridgeConfigureState {};
      function Get-PresetDocument { @{configurePresets=@(@{name='fixture-preset';binaryDir=(Join-Path $fixture 'build')})} };
      function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) {
        Add-Content -LiteralPath (Join-Path $fixture 'stages.txt') $stage;
        if ($stage -eq '${failedStage}') { throw 'fixture failure' }
      };
      Build-ObsBridge $fixture 'fixture-cmake.exe' 'fixture-preset'`);
      failed(result, /fixture failure/);
      const stages = fs.readFileSync(path.join(directory, 'stages.txt'), 'utf8').trim().split(/\r?\n/);
      const expected = ['Native configure', 'Native build', 'Native stage'];
      assert.deepEqual(stages, expected.slice(0, expected.indexOf(failedStage) + 1));
    }));
  }
}

for (const linkedNode of [false, true]) {
  test(`configure memo detects changed presets, inputs, recipes, tools and cache (${linkedNode ? 'nvm junction' : 'regular tools'})`, windows, () => fixture(directory => {
    const native = path.join(directory, 'native', 'obs-bridge');
    const inputs = path.join(directory, 'inputs');
    const binary = path.join(directory, 'build');
    for (const folder of [path.join(native, 'official'), path.join(directory, 'native', 'windows-addon'), inputs, binary,
      path.join(directory, 'bin'), path.join(directory, 'scripts')]) fs.mkdirSync(folder, { recursive: true });
    const cmake = path.join(inputs, 'cmake.exe');
    const files = ['cmake.exe', 'ninja.exe', 'cl.exe', 'node.exe', 'inputs.cmake'];
    for (const file of files) fs.writeFileSync(path.join(inputs, file), file);
    const nodeDirectory = path.join(directory, 'nodejs');
    if (linkedNode) fs.symlinkSync(inputs, nodeDirectory, 'junction');
    const nodeExecutable = path.join(linkedNode ? nodeDirectory : inputs, 'node.exe');
    const userPresets = path.join(native, 'CMakeUserPresets.json');
    fs.writeFileSync(userPresets, JSON.stringify({ version: 3, configurePresets: [{ name: 'fixture-preset', binaryDir: binary,
      vendor: { 'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1', inputsDirectory: inputs } } }] }));
    fs.writeFileSync(path.join(inputs, 'toolchain.json'), JSON.stringify({ inputsFile: path.join(inputs, 'inputs.cmake'),
      ninja: path.join(inputs, 'ninja.exe'), compiler: path.join(inputs, 'cl.exe'), nodeExecutable }));
    const recipe = path.join(native, 'official', 'fixture.cmake');
    const verifier = path.join(directory, 'bin', 'obs-bridge-fixture.js');
    const cache = path.join(binary, 'CMakeCache.txt');
    const base = path.join(native, 'CMakePresets.json');
    const manifest = path.join(directory, 'scripts', 'obs-fixture-inputs.json');
    for (const file of [base, path.join(native, 'CMakeLists.txt'), path.join(directory, 'native', 'windows-addon', 'CMakeLists.txt'),
      recipe, verifier, cache, manifest, path.join(binary, 'build.ninja')]) fs.writeFileSync(file, 'fixture');
    passed(ps(directory, `
    . ${quote(compileScript)};
    $cmake=${quote(cmake)};
    $initial=Get-BridgeConfigureState $fixture $cmake 'fixture-preset';
    if ($initial.reuse) { throw 'Unrecorded configure reused' };
    Save-BridgeConfigureState $initial;
    if (-not (Get-BridgeConfigureState $fixture $cmake 'fixture-preset').reuse) { throw 'Matching configure not reused' };
    foreach ($file in @(${[userPresets, base, path.join(inputs, 'inputs.cmake'), recipe, verifier, cmake, nodeExecutable, cache, manifest].map(quote).join(',')})) {
      $bytes=[IO.File]::ReadAllBytes($file);
      try {
        [IO.File]::AppendAllText($file, ' ');
        if ((Get-BridgeConfigureState $fixture $cmake 'fixture-preset').reuse) { throw "Changed configure reused: $file" }
      } finally { [IO.File]::WriteAllBytes($file, $bytes) }
    };
    ${linkedNode ? `
    $toolchainPath=${quote(path.join(inputs, 'toolchain.json'))};
    $bytes=[IO.File]::ReadAllBytes($toolchainPath);
    try {
      $toolchain=Get-Content -LiteralPath $toolchainPath -Raw | ConvertFrom-Json;
      $toolchain.inputsFile=${quote(path.join(nodeDirectory, 'inputs.cmake'))};
      Write-Json $toolchainPath $toolchain;
      $rejected=$false;
      try { Get-BridgeConfigureState $fixture $cmake 'fixture-preset' | Out-Null }
      catch { if ($_.Exception.Message -notlike 'Refusing reparse point:*') { throw }; $rejected=$true };
      if (-not $rejected) { throw 'Linked owned input accepted' }
    } finally { [IO.File]::WriteAllBytes($toolchainPath, $bytes) };` : ''}
    Remove-Item -LiteralPath ${quote(path.join(binary, 'build.ninja'))};
    if ((Get-BridgeConfigureState $fixture $cmake 'fixture-preset').reuse) { throw 'Missing Ninja reused' };
    Write-Utf8 ${quote(path.join(binary, '.nair-configure-state.json'))} '{}';
    if ((Get-BridgeConfigureState $fixture $cmake 'fixture-preset').reuse) { throw 'Invalid memo reused' }`));
  }));
}

for (const failBuild of [false, true]) {
  test(`compatible configure reuse always builds and ${failBuild ? 'does not save on failure' : 'saves on success'}`, windows, () => fixture(directory => {
    const result = ps(directory, `
      . ${quote(compileScript)};
      function Get-BridgeConfigureState { @{reuse=$true} };
      function Save-BridgeConfigureState { Add-Content -LiteralPath (Join-Path $fixture 'calls.txt') 'save' };
      function Get-PresetDocument { @{configurePresets=@(@{name='fixture-preset';binaryDir=(Join-Path $fixture 'build')})} };
      function Invoke-BridgeCompileCommand($exe,$arguments,$cwd,$stage) {
        if ($stage -notin @('Native build', 'Native stage')) { throw 'Unexpected configure' };
        Add-Content -LiteralPath (Join-Path $fixture 'calls.txt') $stage;
        if ($stage -eq 'Native build') { ${failBuild ? "throw 'build failure'" : ''} }
      };
      Build-ObsBridge $fixture 'fixture-cmake.exe' 'fixture-preset'`);
    if (failBuild) failed(result, /build failure/);
    else passed(result);
    assert.deepEqual(fs.readFileSync(path.join(directory, 'calls.txt'), 'utf8').trim().split(/\r?\n/), failBuild ? ['Native build'] : ['Native build', 'save', 'Native stage']);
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

test('shared preset validation preserves schema and unrelated configure/build/test/vendor fields', windows, () => fixture(directory => {
  const presetPath = path.join(directory, 'presets.json');
  const other = { name: 'user-preset', generator: 'Ninja', cacheVariables: { KEEP: 'yes' } };
  const owned = { name: 'obs-bridge-official', vendor: { 'n-air-app/obs-bridge-setup/1': { owner: 'setup-obs-bridge.ps1' } } };
  const document = { version: 6, configurePresets: [other, owned], buildPresets: [{ name: 'user-build', configurePreset: 'user-preset' }], testPresets: [{ name: 'user-test', configurePreset: 'user-preset' }], vendor: { 'example/test/1': { untouched: true } } };
  fs.writeFileSync(presetPath, JSON.stringify(document));
  passed(ps(directory, "Write-Json (Join-Path $fixture 'validated.json') (Get-PresetDocument (Join-Path $fixture 'presets.json') 'obs-bridge-official')"));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'validated.json'))), document);
  assert.equal(fs.readFileSync(presetPath, 'utf8'), JSON.stringify(document));
}));

test('archive traversal is rejected before extraction', windows, () => fixture(directory => {
  failed(ps(directory, "function tar.exe { if ($args[0] -ne '-tf') { throw 'EXTRACTION MUST NOT RUN' }; '../outside.txt'; $global:LASTEXITCODE=0 }; Expand-VerifiedArchive 'mock.tar.gz' $fixture"), /Unsafe archive entry/);
}));

function officialSetupScript(directory) {
  const scripts = path.join(directory, 'scripts');
  fs.mkdirSync(scripts);
  for (const file of ['setup-obs-official.ps1', 'obs-bridge-setup-common.ps1', 'acquire-obs-official-assets.ps1', 'obs-official-inputs.json', 'obs-bridge-setup-inputs.json']) {
    fs.copyFileSync(path.join(root, 'scripts', file), path.join(scripts, file));
  }
  return path.join(scripts, 'setup-obs-official.ps1');
}

for (const version of ['24.22.1', '26.12.1']) {
  test(`Node ${version} reaches the official unowned-directory guard before acquisition`, windows, () => fixture(directory => {
    const setup = officialSetupScript(directory);
    const inputs = path.join(directory, 'obs-official-30.2.3-inputs');
    fs.mkdirSync(inputs);
    fs.writeFileSync(path.join(inputs, 'user-file'), 'preserve me');
    const result = ps(directory, `
      . ${quote(setup)};
      function node.exe { '{"version":"${version}","arch":"x64","platform":"win32","execPath":"C:\\\\node\\\\node.exe"}'; $global:LASTEXITCODE=0 };
      function Get-ObsPinnedTools { throw 'TOOLS MUST NOT RUN' };
      function git.exe { throw 'CHECKOUT MUST NOT RUN' };
      function curl.exe { throw 'NETWORK MUST NOT RUN' };
      Invoke-ObsOfficialSetup -InputsDirectory ${quote(inputs)} -BinaryDirectory (Join-Path $fixture 'build-official-30.2.3-ninja')`);
    failed(result, /Refusing unowned official inputs/);
    assert.deepEqual(fs.readdirSync(inputs), ['user-file']);
    assert.equal(fs.readFileSync(path.join(inputs, 'user-file'), 'utf8'), 'preserve me');
    assert.ok(!fs.existsSync(path.join(directory, 'build-official-30.2.3-ninja')));
  }));
}

for (const version of ['24.13.0', '25.0.0', '27.0.0']) {
  test(`Node ${version} is rejected before acquisition`, windows, () => fixture(directory => {
    const setup = officialSetupScript(directory);
    const result = ps(directory, `
      . ${quote(setup)};
      function node.exe { '{"version":"${version}","arch":"x64","platform":"win32","execPath":"C:\\\\node\\\\node.exe"}'; $global:LASTEXITCODE=0 };
      function Get-ObsPinnedTools { throw 'TOOLS MUST NOT RUN' };
      function git.exe { throw 'CHECKOUT MUST NOT RUN' };
      function curl.exe { throw 'NETWORK MUST NOT RUN' };
      Invoke-ObsOfficialSetup`);
    failed(result, /Use supported x64 Node 24\/26/);
    assert.deepEqual(fs.readdirSync(directory), ['scripts']);
  }));
}

test('interrupted official source staging preserves both partial checkout and staging', windows, () => fixture(directory => {
  const setup = officialSetupScript(directory);
  const inputs = path.join(directory, 'obs-official-30.2.3-inputs');
  fs.mkdirSync(inputs);
  for (const name of ['obs-source', 'obs-source.stage']) {
    fs.mkdirSync(path.join(inputs, name));
    fs.writeFileSync(path.join(inputs, name, 'user-file'), 'preserve');
  }
  const result = ps(directory, `
    . ${quote(setup)};
    Write-Json ${quote(path.join(inputs, 'setup-owner.json'))} @{owner='setup-obs-official.ps1';schemaVersion=1;manifestSha256=(Get-ObsManifestHash (Join-Path $fixture 'scripts\\obs-official-inputs.json'));commonManifestSha256=(Get-ObsManifestHash (Join-Path $fixture 'scripts\\obs-bridge-setup-inputs.json'))};
    function node.exe { '{"version":"24.22.1","arch":"x64","platform":"win32","execPath":"C:\\\\node24\\\\node.exe"}'; $global:LASTEXITCODE=0 };
    function Get-ObsPinnedTools { throw 'TOOLS MUST NOT RUN' };
    function git.exe { throw 'CHECKOUT MUST NOT RUN' };
    function curl.exe { throw 'NETWORK MUST NOT RUN' };
    Invoke-ObsOfficialSetup -InputsDirectory ${quote(inputs)} -BinaryDirectory (Join-Path $fixture 'build-official-30.2.3-ninja')`);
  failed(result, /Incomplete official input preserved for inspection/);
  for (const name of ['obs-source', 'obs-source.stage']) assert.equal(fs.readFileSync(path.join(inputs, name, 'user-file'), 'utf8'), 'preserve');
  assert.ok(!fs.existsSync(path.join(directory, 'build-official-30.2.3-ninja')));
}));

test('user-owned/incompatible presets are refused without modifying user files', windows, () => fixture(directory => {
  const presetPath = path.join(directory, 'presets.json');
  for (const document of [{ version: 2 }, { version: 3, configurePresets: [{ name: 'obs-bridge-official' }] }, { version: 3, configurePresets: {} }]) {
    const original = JSON.stringify(document);
    fs.writeFileSync(presetPath, original);
    failed(ps(directory, "Get-PresetDocument (Join-Path $fixture 'presets.json') 'obs-bridge-official'"), /Incompatible|user-owned/);
    assert.equal(fs.readFileSync(presetPath, 'utf8'), original);
  }
}));
