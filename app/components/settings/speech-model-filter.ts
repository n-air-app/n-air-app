const recommendedSpeechModels = [
  'kanaria-v1.0:q4_k',
  'haas-ja-v1.0:q4_k',
  'parakeet-tdt_ctc-0.6b-ja-dialogue:q4_k',
  'reazonspeech-v2:q4_k',
  'qwen3-asr-1.7b:q4_k',
];

export function filterSpeechModels<T extends { name: string }>(
  models: T[],
  showAll: boolean,
  selectedName: string,
): { model: T; retainedSelection: boolean }[] {
  if (showAll) return models.map((model) => ({ model, retainedSelection: false }));

  const byName = new Map(models.map((model) => [model.name, model]));
  const recommended = recommendedSpeechModels.flatMap((name) => {
    const model = byName.get(name);
    return model ? [{ model, retainedSelection: false }] : [];
  });
  const selected = byName.get(selectedName);
  if (selected && !recommendedSpeechModels.includes(selectedName)) {
    recommended.push({ model: selected, retainedSelection: true });
  }
  return recommended;
}
