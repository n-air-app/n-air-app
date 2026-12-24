'use strict';

const { node: policy } = require('./obs-bridge-setup-inputs.json');

function supportsNodeVersion(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return false;
  const parts = version.split('.').map(Number);
  if (!parts.every(Number.isSafeInteger) || !policy.supportedMajors.includes(parts[0])) return false;
  const minimum = policy.minimumVersion.split('.').map(Number);
  for (let index = 0; index < minimum.length; index++) {
    if (parts[index] !== minimum[index]) return parts[index] > minimum[index];
  }
  return true;
}

function describeNodePolicy(nodePolicy = policy) {
  const minimumMajor = Number(nodePolicy.minimumVersion.split('.')[0]);
  return 'Node.js ' + nodePolicy.supportedMajors.map(major => major === minimumMajor
    ? `${major} (>=${nodePolicy.minimumVersion})` : String(major)).join(' or ');
}

module.exports = { supportsNodeVersion, describeNodePolicy };
