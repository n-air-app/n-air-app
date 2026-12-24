import { BridgeError, BridgeSession, BridgeValue } from './bridge-session';

export const settingsCategories = [
  'General', 'Stream', 'StreamSecond', 'Output', 'Audio', 'Video', 'Hotkeys', 'Advanced',
] as const;

export interface SettingsParameter {
  name: string;
  type: string;
  description: string;
  subType: string;
  currentValue: string | number | boolean;
  values: Record<string, string | number>[];
  visible: boolean;
  enabled: boolean;
  masked: boolean;
  minVal?: number;
  maxVal?: number;
  stepVal?: number;
}
export interface SettingsSubCategory {
  nameSubCategory: string;
  parameters: SettingsParameter[];
}
export interface SettingsReply {
  data?: SettingsSubCategory[];
  type?: number;
}
export interface SettingsDevice { description: string; id: string }

function record(value: BridgeValue): value is { [key: string]: BridgeValue } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function scalar(value: BridgeValue): boolean {
  return ['string', 'number', 'boolean'].includes(typeof value);
}
function parameter(value: BridgeValue): boolean {
  return record(value)
    && ['name', 'type', 'description', 'subType'].every(key => typeof value[key] === 'string')
    && ['visible', 'enabled', 'masked'].every(key => typeof value[key] === 'boolean')
    && scalar(value.currentValue)
    && ['minVal', 'maxVal', 'stepVal'].every(key => !(key in value) || typeof value[key] === 'number')
    && Array.isArray(value.values) && value.values.every(option => record(option)
      && Object.keys(option).length === 1 && Object.values(option).every(item => typeof item === 'string' || typeof item === 'number'));
}
function invalid(session: BridgeSession): never {
  session.close();
  throw new BridgeError('invalid_reply', 'Backend returned invalid OBS settings');
}
function currentValue(value: SettingsParameter): string | number | boolean {
  const type = String(value.type);
  const subType = String(value.subType);
  if (['OBS_PROPERTY_EDIT_TEXT', 'OBS_PROPERTY_PATH', 'OBS_PROPERTY_TEXT', 'OBS_INPUT_RESOLUTION_LIST'].includes(type)
    || (type === 'OBS_PROPERTY_LIST' && subType === 'OBS_COMBO_FORMAT_STRING')) return String(value.currentValue);
  if (type === 'OBS_PROPERTY_BOOL') return Boolean(value.currentValue);
  const number = Number(value.currentValue);
  if (type === 'OBS_PROPERTY_UINT' || type === 'OBS_PROPERTY_BITMASK') return number >>> 0;
  if (type === 'OBS_PROPERTY_INT' || (type === 'OBS_PROPERTY_LIST' && subType === 'OBS_COMBO_FORMAT_INT')) {
    return Number.isFinite(number) ? Math.trunc(number) : 0;
  }
  if (type === 'OBS_PROPERTY_DOUBLE' || (type === 'OBS_PROPERTY_LIST' && subType === 'OBS_COMBO_FORMAT_FLOAT')) return number;
  throw new BridgeError('unsupported_property', `Unsupported OBS settings type: ${type}/${subType}`);
}

export class SettingsFacade {
  constructor(private readonly session: BridgeSession) {}

  OBS_settings_getListCategories(): string[] {
    // This list is client-side in fixed OSN, including the empty Hotkeys category.
    return [...settingsCategories];
  }

  OBS_settings_getSettings(category: string): SettingsReply | [] {
    const name = String(category);
    if (!settingsCategories.some(item => item === name)) return [];
    const value = this.session.request('settings.get', [name]);
    if (!record(value)) return invalid(this.session);
    if (name === 'Hotkeys' && Object.keys(value).length === 0) return {};
    if (!Array.isArray(value.data) || ![0, 1].includes(value.type as number)
      || !value.data.every(group => record(group) && typeof group.nameSubCategory === 'string'
        && Array.isArray(group.parameters) && group.parameters.every(parameter))) return invalid(this.session);
    return value as unknown as SettingsReply;
  }

  OBS_settings_saveSettings(category: string, data: SettingsSubCategory[]): void {
    // OSN's serializer only transfers these four parameter fields, not UI metadata.
    const groups = data.map(group => ({
      nameSubCategory: String(group.nameSubCategory),
      parameters: group.parameters.map(item => ({
        name: String(item.name), type: String(item.type), subType: String(item.subType),
        currentValue: currentValue(item),
      })),
    }));
    if (this.session.request('settings.save', [String(category), groups]) !== null) invalid(this.session);
  }

  OBS_settings_getVideoDevices(): SettingsDevice[] {
    const value = this.session.request('settings.videoDevices');
    if (!Array.isArray(value) || !value.every(device => record(device)
      && typeof device.description === 'string' && typeof device.id === 'string')) return invalid(this.session);
    return value as unknown as SettingsDevice[];
  }
}

export function createSettingsFacade(session: BridgeSession): { NodeObs: SettingsFacade } {
  return { NodeObs: new SettingsFacade(session) };
}
