import { createAudioFacade } from './audio-facade';
import { BridgeSession } from './bridge-session';
import { createCompatibilityHelpers } from './compatibility-helpers';
import { compatibilityValues } from './compatibility-values';
import { createDisplayFacade } from './display-facade';
import { createGlobalFacade } from './global-facade';
import { createLifecycleFacade } from './lifecycle-facade';
import { createLoudnessFacade } from './loudness-facade';
import { createOutputFacade } from './output-facade';
import { createPerformanceFacade } from './performance-facade';
import { createSceneFacade } from './scene-facade';
import { createSettingsFacade } from './settings-facade';
import { createSourceFacade, SourceCallbacksFacade } from './source-facade';
import { createSubstreamFacade } from './substream-facade';
import { createTransitionFacade } from './transition-facade';
import { createVideoFacade } from './video-facade';

function bindNodeObs<T extends object>(facade: T): Pick<T, Extract<keyof T, `OBS_${string}`>> {
  const methods: Record<string, unknown> = {};
  // Spreading a class instance loses prototype methods and their receiver.
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(facade))) {
    if (!name.startsWith('OBS_')) continue;
    const method = (facade as Record<string, unknown>)[name];
    if (typeof method === 'function') methods[name] = method.bind(facade);
  }
  return methods as Pick<T, Extract<keyof T, `OBS_${string}`>>;
}

/** Creates the implemented OSN surface without changing the application's backend selection. */
export function createCompatibilityFacade(session: BridgeSession, runtimeDirectory?: string) {
  const lifecycle = createLifecycleFacade(session, runtimeDirectory);
  const audio = createAudioFacade(session);
  const display = createDisplayFacade(session);
  const settings = createSettingsFacade(session);
  const sourceCallbacks = new SourceCallbacksFacade(session);
  const source = createSourceFacade(session);
  return {
    ...source,
    ...compatibilityValues,
    ...createCompatibilityHelpers(source),
    ...createSceneFacade(session),
    ...createTransitionFacade(session),
    ...createVideoFacade(session),
    ...createGlobalFacade(session),
    Fader: audio.Fader,
    FaderFactory: audio.FaderFactory,
    Volmeter: audio.Volmeter,
    VolmeterFactory: audio.VolmeterFactory,
    ERenderingMode: display.ERenderingMode,
    EVideoCodes: lifecycle.EVideoCodes,
    NodeObs: {
      ...lifecycle.NodeObs,
      ...bindNodeObs(settings.NodeObs),
      ...bindNodeObs(display.NodeObs),
      ...createOutputFacade(session),
      ...createPerformanceFacade(session),
      ...createLoudnessFacade(session),
      ...createSubstreamFacade(session),
      RegisterSourceCallback: sourceCallbacks.RegisterSourceCallback.bind(sourceCallbacks),
      RemoveSourceCallback: sourceCallbacks.RemoveSourceCallback.bind(sourceCallbacks),
      RegisterVolmeterCallback: audio.NodeObs.RegisterVolmeterCallback.bind(audio.NodeObs),
      RemoveVolmeterCallback: audio.NodeObs.RemoveVolmeterCallback.bind(audio.NodeObs),
    },
  };
}
