const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normalizePe } = require('../native/obs-bridge/official/obs-bridge-official');
const { copyBridgePackage } = require('../native/obs-bridge/scripts/obs-bridge-package');
const { hasEmbeddedSignature, SIGN_EXTS } = require('./sign-with-cache');

const extensions = new Set(['.exe', ...SIGN_EXTS]);
// These binaries are checked directly against the unchanged official marker at runtime.
const provenanceFiles = new Set([
  'runtime/bin/64bit/obs.dll',
  'runtime/bin/64bit/obs-ffmpeg-mux.exe',
  'runtime/bin/64bit/Qt6Core.dll',
  'runtime/bin/64bit/Qt6Gui.dll',
  'runtime/bin/64bit/Qt6Widgets.dll',
  'runtime/bin/64bit/platforms/qwindows.dll',
  'runtime/obs-plugins/64bit/obs-vst.dll',
].map(file => file.toLowerCase()));

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function inspectSignature(file) {
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return JSON.parse(execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference = 'Stop'
    $signature = Get-AuthenticodeSignature -LiteralPath $env:NAIR_SIGN_INSPECT_FILE
    @{
      status = $signature.Status.ToString()
      thumbprint = $signature.SignerCertificate.Thumbprint
      timestamped = $null -ne $signature.TimeStamperCertificate
    } | ConvertTo-Json -Compress
  `], { encoding: 'utf8', windowsHide: true, env: { ...process.env, NAIR_SIGN_INSPECT_FILE: file } }));
}

async function signBridgePackage(plan, temporary, { signFile, thumbprint, inspect = inspectSignature }) {
  if (!/^[a-f0-9]{40}$/i.test(thumbprint ?? '')) throw new Error('Bridge signing: certificate thumbprint unavailable');
  const directory = copyBridgePackage(plan, temporary);
  const replacements = new Map();
  for (const asset of plan.assets) {
    if (!extensions.has(path.extname(asset.path).toLowerCase())) continue;
    const from = path.join(directory, asset.path);
    const { status } = inspect(from);
    const embedded = hasEmbeddedSignature(from);
    if (status === 'Valid' && embedded) continue;
    if (status !== 'NotSigned' || embedded) {
      throw new Error(`Bridge signing: unexpected existing signature status (${status}): ${asset.path}`);
    }
    if (provenanceFiles.has(asset.path.replaceAll('\\', '/').toLowerCase())) {
      throw new Error(`Bridge signing: official provenance requires a signed, unmodified file: ${asset.path}`);
    }
    const original = normalizePe(fs.readFileSync(from));
    if (!await signFile(from)) throw new Error(`Bridge signing: signing did not run: ${asset.path}`);
    const result = inspect(from);
    if (result.status !== 'Valid' || result.thumbprint?.toUpperCase() !== thumbprint.toUpperCase()
      || !result.timestamped || !hasEmbeddedSignature(from)) {
      throw new Error(`Bridge signing: expected a valid timestamped release signature: ${asset.path}`);
    }
    const signed = fs.readFileSync(from);
    const padded = Buffer.concat([original, Buffer.alloc((8 - original.length % 8) % 8)]);
    if (!normalizePe(signed).equals(padded)) {
      throw new Error(`Bridge signing: executable bytes changed outside Authenticode: ${asset.path}`);
    }
    replacements.set(asset.path, hash(signed));
  }
  const assets = plan.assets.map(asset => ({ ...asset, from: path.join(directory, asset.path),
    sha256: replacements.get(asset.path) ?? asset.sha256 }));
  const manifest = { ...plan.manifest, files: assets.map(({ path: file, sha256 }) => ({ path: file, sha256 })) };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  return { assets, manifest, manifestBytes, manifestSha256: hash(manifestBytes) };
}

module.exports = { signBridgePackage };
