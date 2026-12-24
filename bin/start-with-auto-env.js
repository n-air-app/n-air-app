const process = require('node:process');
const { version } = require('../package.json');
const { getVersionContext } = require('./release/scripts/patchNote');
const { startBridge } = require('./start-bridge');

const { channel } = getVersionContext(`v${version}`);

process.exitCode = startBridge(process.argv.slice(2), process.env, channel);
