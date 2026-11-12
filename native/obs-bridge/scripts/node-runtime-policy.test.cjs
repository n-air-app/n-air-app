'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { supportsNodeVersion, describeNodePolicy } = require('./node-runtime-policy.cjs');

test('Node policy accepts supported releases at and above the minimum', () => {
  for (const version of ['24.14.0', '24.14.1', '24.22.1', '26.0.0']) {
    assert.equal(supportsNodeVersion(version), true, version);
  }
  for (const version of ['24.13.99', '23.99.99', '25.0.0', '27.0.0',
    '26.0.0-rc.1', '26.0.0+build', 'v26.0.0', '26.0', '', undefined, null]) {
    assert.equal(supportsNodeVersion(version), false, String(version));
  }
  assert.equal(describeNodePolicy(), 'Node.js 24 (>=24.14.0) or 26');
});

test('both validation and display derive majors and the patch boundary from the manifest', () => {
  const module = { exports: {} };
  const policy = { minimumVersion: '28.2.3', supportedMajors: [28, 30] };
  const filename = path.join(__dirname, 'node-runtime-policy.cjs');
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    require(name) {
      assert.equal(name, './obs-bridge-setup-inputs.json');
      return { node: policy };
    },
  }, { filename });
  for (const version of ['28.2.3', '28.2.4', '28.3.0', '30.0.0']) {
    assert.equal(module.exports.supportsNodeVersion(version), true, version);
  }
  for (const version of ['28.2.2', '28.1.99', '26.0.0', '29.0.0']) {
    assert.equal(module.exports.supportsNodeVersion(version), false, version);
  }
  assert.equal(module.exports.describeNodePolicy(), 'Node.js 28 (>=28.2.3) or 30');
  assert.equal(describeNodePolicy(policy), 'Node.js 28 (>=28.2.3) or 30');
});
