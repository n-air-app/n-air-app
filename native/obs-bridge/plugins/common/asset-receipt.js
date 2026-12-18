// Exclusive receipt authoring for current Node acquisition/deployment recipes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { validateRtvcInputs } = require('../rtvc/verify.cjs');

const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function main(args) {
  const [command, inputsPath, ...rest] = args;
  const counts = { 'validate-pins': 0, 'create-input-receipt': 1,
    'create-node-rtvc-deploy-receipt': 3, 'create-node-spout-deploy-receipt': 3 };
  if (!Object.hasOwn(counts, command) || !inputsPath || rest.length !== counts[command]
    || rest.some(value => !value)) throw new Error('Invalid asset receipt arguments');
  const pins = JSON.parse(fs.readFileSync(inputsPath, 'utf8').replace(/^\uFEFF/, ''));
  const spout = command.endsWith('spout-deploy-receipt');
  if (spout) require('../../official/obs-bridge-official').validateSpoutInputs(pins);
  else validateRtvcInputs(pins);
  if (command === 'validate-pins') return;
  const input = command === 'create-input-receipt';
  const [deployScript, obsSha256, output] = input ? [null, null, rest[0]] : rest;
  if (!input && !/^[a-f0-9]{64}$/.test(obsSha256)) throw new Error('Invalid OBS hash');
  const receipt = { schema: input ? 1 : pins.schema, inputIdentity: pins.inputIdentity,
    releaseReady: false, inputsSha256: hash(inputsPath), files: pins.files };
  if (!input) {
    receipt.builtObsSha256 = obsSha256;
    receipt.deployScriptSha256 = hash(deployScript);
    const common = require('../../scripts/obs-bridge-setup-common.cjs');
    const recipe = common.recipe(spout ? 'spout' : 'rtvc');
    if (require('node:path').resolve(deployScript) !== require('node:path').join(common.root, recipe.generator)) throw new Error('Invalid Node deploy generator');
    receipt.generation = 'node-v1';
    receipt.generatorRecipe = recipe;
    if (!spout) {
      receipt.pluginVersion = pins.pluginVersion;
      receipt.runtimeVersion = pins.runtimeVersion;
    }
  }
  fs.writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}

module.exports = { main };
if (require.main === module) main(process.argv.slice(2));
