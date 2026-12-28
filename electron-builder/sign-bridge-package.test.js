const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyBridgePackage } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { signBridgePackage } = require('./sign-bridge-package');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const thumbprint = 'a'.repeat(40);
const runtime = path.join('runtime', 'bin', '64bit');
const obs = path.join(runtime, 'obs.dll');
const addon = 'obs_bridge.node';

// A structural PE fixture. Windows trust verification is injected in these tests.
function executable() {
  const bytes = Buffer.alloc(515);
  bytes.write('MZ');
  bytes.writeUInt32LE(64, 60);
  bytes.write('PE\0\0', 64);
  bytes.writeUInt16LE(0x8664, 68);
  bytes.writeUInt16LE(1, 70);
  bytes.writeUInt16LE(240, 84);
  bytes.writeUInt16LE(0x20b, 88);
  bytes.writeUInt32LE(368, 88 + 60);
  bytes.writeUInt32LE(16, 88 + 108);
  bytes.writeUInt32LE(16, 328 + 16);
  bytes.writeUInt32LE(368, 328 + 20);
  return bytes;
}

function signed(original) {
  const bytes = Buffer.alloc(528);
  original.copy(bytes);
  bytes.writeUInt32LE(520, 88 + 144);
  bytes.writeUInt32LE(8, 88 + 148);
  bytes.writeUInt32LE(8, 520);
  bytes.writeUInt16LE(0x200, 524);
  bytes.writeUInt16LE(2, 526);
  return bytes;
}

let temporary;
let plan;
let signFile;
let inspect;
let staged;

beforeEach(() => {
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'nair-bridge-test-'));
  staged = path.join(temporary, 'staged');
  const files = ['nair_windows.node', addon, path.join(runtime, 'obs_backend.exe'), obs,
    path.join(runtime, 'official-runtime-provenance.json')];
  const assets = files.map((file, i) => {
    const bytes = i === 4 ? Buffer.from('{}') : i === 3 ? signed(executable()) : executable();
    const from = path.join(temporary, `${i}.input`);
    fs.writeFileSync(from, bytes);
    return { path: file, from, sha256: hash(bytes) };
  });
  const manifest = { version: 1, supplier: 'official', backend: 'bridge', runtimeDirectory: 'runtime/bin/64bit',
    licenseReview: { releaseReady: true }, files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  plan = { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
  inspect = jest.fn(file => fs.statSync(file).size === 528 ? { status: 'Valid', thumbprint, timestamped: true } : { status: 'NotSigned' });
  signFile = jest.fn(async file => {
    fs.writeFileSync(file, signed(fs.readFileSync(file)));
    return true;
  });
});

afterEach(() => fs.rmSync(temporary, { recursive: true, force: true }));

test('signs only the distribution copies, preserving already signed binaries and provenance', async () => {
  const result = await signBridgePackage(plan, staged, { signFile, inspect, thumbprint });
  expect(signFile.mock.calls.map(([file]) => path.basename(file))).toEqual(['nair_windows.node', addon, 'obs_backend.exe']);
  expect(result.manifestSha256).not.toBe(plan.manifestSha256);
  expect(result.manifest.files.find(file => file.path === obs)).toEqual(plan.manifest.files.find(file => file.path === obs));
  for (const asset of plan.assets) expect(hash(fs.readFileSync(asset.from))).toBe(asset.sha256);
  const directory = copyBridgePackage(result, path.join(temporary, 'output'));
  expect(hash(fs.readFileSync(path.join(directory, 'package-manifest.json')))).toBe(result.manifestSha256);
  expect(fs.readFileSync(path.join(directory, addon))).toEqual(signed(executable()));
});

test.each([
  ['invalid signature', 'HashMismatch', false],
  ['unrecognized signature status', undefined, false],
  ['unsigned provenance file', 'NotSigned', true],
])('fails closed for %s', async (_, status, unsigned) => {
  const file = plan.assets.find(asset => asset.path === obs);
  if (unsigned) {
    fs.writeFileSync(file.from, executable());
    file.sha256 = hash(executable());
    plan.manifest.files.find(asset => asset.path === obs).sha256 = file.sha256;
    plan.manifestBytes = Buffer.from(JSON.stringify(plan.manifest));
    plan.manifestSha256 = hash(plan.manifestBytes);
  }
  await expect(signBridgePackage(plan, staged, { signFile, thumbprint,
    inspect: file => path.basename(file) === 'obs.dll' ? { status } : inspect(file),
  })).rejects.toThrow(unsigned ? /official provenance/ : /unexpected existing signature status/);
});

test.each([
  ['wrong signer', { thumbprint: 'b'.repeat(40) }],
  ['no timestamp', { timestamped: false }],
])('rejects new signature with %s', async (_, override) => {
  await expect(signBridgePackage(plan, staged, { signFile, thumbprint, inspect: file => ({ ...inspect(file), ...override }) }))
    .rejects.toThrow(/expected a valid timestamped release signature/);
});

test('rejects a signer that reports success without replacing the file', async () => {
  await expect(signBridgePackage(plan, staged, { signFile: async () => true, inspect, thumbprint }))
    .rejects.toThrow(/expected a valid timestamped release signature/);
});

test('rejects changes to PE sections even when the signer is trusted', async () => {
  await expect(signBridgePackage(plan, staged, { inspect, thumbprint, signFile: async file => {
    const bytes = signed(fs.readFileSync(file));
    bytes[375] ^= 1;
    fs.writeFileSync(file, bytes);
    return true;
  } })).rejects.toThrow(/changed outside Authenticode/);
});

test.each([true, false])('signed local packaging checks the ASAR metadata (match=%s)', async matches => {
  const previous = process.env.CERTIFICATE_SUBJECT_NAME;
  const previousBuild = process.env.NAIR_OBS_BRIDGE_BUILD;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
  let signingDirectory;
  let dispose;
  try {
    process.env.CERTIFICATE_SUBJECT_NAME = 'Test';
    delete process.env.NAIR_OBS_BRIDGE_BUILD;
    jest.doMock('../native/obs-bridge/scripts/obs-bridge-prebuilt.cjs', () => ({ preparePrebuiltPackage: () => plan }));
    jest.doMock('./sign-bridge-package', () => ({ signBridgePackage: (input, directory, options) => {
      signingDirectory = directory;
      return signBridgePackage(input, directory, { ...options, inspect });
    } }));
    const extractFile = jest.fn();
    jest.doMock('@electron/asar', () => ({ extractFile }));
    let config;
    jest.isolateModules(() => { config = require('./local.config'); });
    expect(config.publish).toBeUndefined();
    // Builder copies the user configuration before running beforePack.
    const effective = { extraMetadata: { ...config.extraMetadata } };
    const packager = {
      config: effective,
      platformSpecificBuildOptions: config.win,
      signingManager: { value: { cscInfo: { value: { thumbprint } } } },
      info: { disposeOnBuildFinish: fn => { dispose = fn; } },
      signIf: signFile,
    };
    const context = { packager, arch: 1, electronPlatformName: 'win32', appOutDir: path.join(temporary, 'unpacked') };
    await config.beforePack(context);
    expect(typeof signingDirectory).toBe('string');
    expect(fs.existsSync(signingDirectory)).toBe(true);
    const digest = effective.extraMetadata.nairObsBridge.manifestSha256;
    expect(digest).not.toBe(plan.manifestSha256);
    const metadata = matches ? effective.extraMetadata : config.extraMetadata;
    extractFile.mockReturnValue(Buffer.from(JSON.stringify(metadata)));
    const directory = path.join(context.appOutDir, 'resources', 'obs-bridge');
    if (matches) {
      await config.afterPack(context);
      expect(hash(fs.readFileSync(path.join(directory, 'package-manifest.json')))).toBe(digest);
    } else {
      await expect(config.afterPack(context)).rejects.toThrow(/app.asar references a different package manifest/);
      expect(fs.existsSync(directory)).toBe(false);
    }
    expect(fs.existsSync(signingDirectory)).toBe(false);
  } finally {
    await dispose?.();
    Object.defineProperty(process, 'platform', platform);
    if (previous === undefined) delete process.env.CERTIFICATE_SUBJECT_NAME;
    else process.env.CERTIFICATE_SUBJECT_NAME = previous;
    if (previousBuild === undefined) delete process.env.NAIR_OBS_BRIDGE_BUILD;
    else process.env.NAIR_OBS_BRIDGE_BUILD = previousBuild;
    jest.dontMock('../native/obs-bridge/scripts/obs-bridge-prebuilt.cjs');
    jest.dontMock('./sign-bridge-package');
    jest.dontMock('@electron/asar');
  }
});
