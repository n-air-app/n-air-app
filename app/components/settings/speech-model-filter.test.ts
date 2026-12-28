import { filterSpeechModels } from './speech-model-filter';

const kanaria = { name: 'kanaria-v1.0:q4_k' };
const haas = { name: 'haas-ja-v1.5:q4_k' };
const haasV1 = { name: 'haas-ja-v1.0:q4_k' };
const parakeet = { name: 'parakeet-tdt_ctc-0.6b-ja-dialogue:q4_k' };
const reazon = { name: 'reazonspeech-v2:q4_k' };
const qwen = { name: 'qwen3-asr-1.7b:q4_k' };
const kanariaQ8 = { name: 'kanaria-v1.0:q8_0' };
const catalog = [reazon, kanariaQ8, parakeet, qwen, haasV1, haas, kanaria];

test('おすすめは固定の順番で並び、選択中のおすすめを重複させない', () => {
  expect(filterSpeechModels(catalog, false, qwen.name)).toEqual(
    [kanaria, haas, parakeet, reazon, qwen].map((model) => ({ model, retainedSelection: false })),
  );
});

test('すべては量子化違いも含めてカタログ順で表示する', () => {
  expect(filterSpeechModels(catalog, true, qwen.name)).toEqual(
    catalog.map((model) => ({ model, retainedSelection: false })),
  );
});

test('旧版の Haas JA を選択中なら新版のおすすめと一緒に表示する', () => {
  expect(filterSpeechModels([haasV1, haas], false, haasV1.name)).toEqual([
    { model: haas, retainedSelection: false },
    { model: haasV1, retainedSelection: true },
  ]);
});

test('おすすめ以外の選択中モデルを保持し、カタログにない項目は追加しない', () => {
  expect(filterSpeechModels([kanaria, kanariaQ8], false, kanariaQ8.name)).toEqual([
    { model: kanaria, retainedSelection: false },
    { model: kanariaQ8, retainedSelection: true },
  ]);
  expect(filterSpeechModels([], false, qwen.name)).toEqual([]);
});
