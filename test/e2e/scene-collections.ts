import { ISourcesServiceApi } from '../../app/services/sources/sources-api';
import { getApiClient } from '../helpers/api-client';
import { sceneExisting } from '../helpers/modules/scenes';
import { test, useWebdriver } from '../helpers/webdriver';

const fs = require('fs');
const path = require('path');

function copyFile(src: string, dest: string) {
  return new Promise<void>((resolve, reject) => {
    const read = fs.createReadStream(src);
    const write = fs.createWriteStream(dest);

    read.on('error', (e: any) => reject(e));
    write.on('error', (e: any) => reject(e));
    write.on('finish', () => resolve());

    read.pipe(write);
  });
}

useWebdriver({
  beforeAppStartCb: async (t) => {
    const dataDir = path.resolve(__dirname, '..', '..', '..', 'test', 'data');

    fs.mkdirSync(path.join(t.context.cacheDir, 'nair-client'));
    const sceneCollectionsPath = path.join(t.context.cacheDir, 'nair-client', 'SceneCollections');
    fs.mkdirSync(sceneCollectionsPath);

    await copyFile(
      path.join(dataDir, 'scene-collection.json'),
      path.join(sceneCollectionsPath, '4e467470-923c-43a3-90d2-2be39c8c34ee.json'),
    );

    await copyFile(
      path.join(dataDir, 'scene-collection-manifest.json'),
      path.join(sceneCollectionsPath, 'manifest.json'),
    );
  },
});

/**
 * This test ensures a reasonable level of backwards compatibility
 * with old scene collection formats.  This current snapshot of
 * a valid scene collection schema was taken on 5/22/18.
 */
test('Loading an old scene collection', async (t) => {
  // Make sure we loaded the scenes
  t.true(await sceneExisting('Stream Starting Soon'));
  t.true(await sceneExisting('Live Screen'));
  t.true(await sceneExisting('Intermission'));
  t.true(await sceneExisting('Be Right Back'));
  t.true(await sceneExisting('Stream Ending Soon'));

  const client = await getApiClient();
  const sources = client.getResource<ISourcesServiceApi>('SourcesService').getSources();
  t.is(sources.filter((source) => source.type === 'text_gdiplus').length, 7);

  const dialogLog = path.join(t.context.cacheDir, 'message-boxes.jsonl');
  const dialogs = fs.existsSync(dialogLog)
    ? fs.readFileSync(dialogLog, 'utf8').trim().split('\n').filter(Boolean).map((line: string) => JSON.parse(line))
    : [];
  const loadErrors = dialogs.filter((dialog: { type: string }) => ['warning', 'error'].includes(dialog.type));
  t.true(loadErrors.length === 0, `Unexpected loading dialogs: ${JSON.stringify(loadErrors)}`);
});
