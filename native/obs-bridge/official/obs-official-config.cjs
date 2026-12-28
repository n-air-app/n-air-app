'use strict';

// Pure configuration only: the existing manifest remains the authority.
const pins = require('./obs-official-inputs.json');
const version = pins.source.tag;
const inputsBasename = `obs-official-node-${version}-inputs`;
const buildBasename = `build-official-${version}-ninja`;

module.exports = {
  pins,
  version,
  inputsBasename,
  buildBasename,
  defaultInputsDirectory: `.local/${inputsBasename}`,
  defaultBuildDirectory: `.local/obs-official-node-build/${buildBasename}`,
  toolchainLabel: `MSVC-${pins.toolchain.msvcVersion}/WindowsSDK-${pins.toolchain.windowsSdkVersion}`,
};
