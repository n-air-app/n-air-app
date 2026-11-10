import type { Fader, Volmeter } from './audio-facade';
import type {
  IFader, IFilter, IFilterFactory, IGlobal, IInput, IInputFactory, IProperties, IProperty,
  IScene, ISceneFactory, ISceneItem, ITransition, ITransitionFactory, IVideo, IVideoFactory, IVolmeter,
} from './compatibility-contract';
import type { GlobalFacade } from './global-facade';
import type { Scene, SceneFactoryFacade, SceneItem } from './scene-facade';
import type { FilterFactoryFacade, FilterSource, InputFactoryFacade, InputSource } from './source-facade';
import type { SourceProperties, SourceProperty } from './source-properties';
import type { Transition, TransitionFactoryFacade } from './transition-facade';
import type { VideoContext, VideoFactoryFacade } from './video-facade';

type Fits<Actual, Contract> = Actual extends Contract ? true : false;

test('bridge wrappers and factories satisfy the app-owned structural boundary', () => {
  // These checks are compiled by Jest/ts-jest and vue-tsc. Type-only imports do
  // not construct a backend or turn private facade fields into app dependencies.
  const compatible: [
    Fits<InputSource, IInput>, Fits<FilterSource, IFilter>, Fits<Scene, IScene>,
    Fits<SceneItem, ISceneItem>, Fits<Transition, ITransition>, Fits<VideoContext, IVideo>,
    Fits<Fader, IFader>, Fits<Volmeter, IVolmeter>, Fits<GlobalFacade, IGlobal>,
    Fits<SourceProperties, IProperties>, Fits<SourceProperty, IProperty>,
    Fits<InputFactoryFacade, IInputFactory>, Fits<FilterFactoryFacade, IFilterFactory>,
    Fits<SceneFactoryFacade, ISceneFactory>, Fits<TransitionFactoryFacade, ITransitionFactory>,
    Fits<VideoFactoryFacade, IVideoFactory>,
  ] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];
  expect(compatible.every(Boolean)).toBe(true);
});

test('missing sources, properties and scene items remain explicit in the contract', () => {
  const missing: [
    Fits<null, ReturnType<IInputFactory['create']>>,
    Fits<null, ReturnType<IFilterFactory['create']>>,
    Fits<null, ReturnType<ISceneFactory['create']>>,
    Fits<null, ReturnType<ITransitionFactory['create']>>,
    Fits<null, ReturnType<IScene['add']>>,
    Fits<undefined, ReturnType<IProperties['first']>>,
    Fits<undefined, ReturnType<IProperty['next']>>,
    Fits<undefined, ReturnType<IInput['findFilter']>>,
    Fits<undefined, ReturnType<ITransition['getActiveSource']>>,
  ] = [true, true, true, true, true, true, true, true, true];
  expect(missing.every(Boolean)).toBe(true);
});
