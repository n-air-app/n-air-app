import { execFileSync } from 'node:child_process';
import { win32 } from 'node:path';
import { TextDecoder } from 'node:util';

export interface IFontDescriptor {
  path: string;
  postscriptName: string;
  family: string;
  style: string;
  weight: number;
  width: number;
  italic: boolean;
  oblique: boolean;
  monospace: boolean;
}

// Embedded so packaged builds do not depend on an external .ps1 file. The
// payload is base64 UTF-8: Windows PowerShell's redirected code page cannot
// corrupt localized font names, even when Electron's locale differs.
const ENUMERATE_FONTS = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName PresentationCore
function LocalizedName($names) {
  foreach ($key in @([Globalization.CultureInfo]::CurrentCulture, [Globalization.CultureInfo]::GetCultureInfo('en-US'))) {
    if ($names.ContainsKey($key)) { return $names[$key] }
  }
  return @($names.Values)[0]
}
$items = [Collections.Generic.List[object]]::new()
foreach ($family in [System.Windows.Media.Fonts]::SystemFontFamilies) {
  foreach ($face in $family.GetTypefaces()) {
    $glyph = $null
    if (-not $face.TryGetGlyphTypeface([ref]$glyph)) { continue }
    if ($glyph.StyleSimulations -ne [System.Windows.Media.StyleSimulations]::None) { continue }
    $items.Add([pscustomobject]@{
      path = $glyph.FontUri.LocalPath
      postscriptName = ''
      family = (LocalizedName $glyph.Win32FamilyNames)
      style = (LocalizedName $glyph.Win32FaceNames)
      weight = $face.Weight.ToOpenTypeWeight()
      width = $face.Stretch.ToOpenTypeStretch()
      italic = ($face.Style -eq [System.Windows.FontStyles]::Italic)
      oblique = ($face.Style -eq [System.Windows.FontStyles]::Oblique)
      monospace = $false
    })
  }
}
$json = ConvertTo-Json -InputObject $items.ToArray() -Depth 3 -Compress
[Console]::Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
`;

let cachedFonts: IFontDescriptor[] | undefined;

function isFontDescriptor(value: unknown): value is IFontDescriptor {
  if (!value || typeof value !== 'object') return false;
  const font = value as IFontDescriptor;
  return typeof font.path === 'string' && win32.isAbsolute(font.path)
    && typeof font.postscriptName === 'string'
    && typeof font.family === 'string' && !!font.family
    && typeof font.style === 'string' && !!font.style
    && Number.isInteger(font.weight) && font.weight >= 1 && font.weight <= 1000
    && Number.isInteger(font.width) && font.width >= 1 && font.width <= 9
    && typeof font.italic === 'boolean' && typeof font.oblique === 'boolean'
    && typeof font.monospace === 'boolean';
}

/** Enumerate real installed Windows faces, including per-user fonts.
 * WPF does not expose PostScript names or fixed-pitch flags; those unused
 * compatibility fields are empty/false. Failures are not cached or hidden.
 */
export function getAvailableFontsSync(): IFontDescriptor[] {
  if (cachedFonts) return cachedFonts.map(font => ({ ...font }));
  if (process.platform !== 'win32') throw new Error('System font enumeration requires Windows');
  const root = process.env.SystemRoot;
  if (!root || !win32.isAbsolute(root)) throw new Error('SystemRoot must be an absolute Windows path');
  const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    const output = execFileSync(executable, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(ENUMERATE_FONTS, 'utf16le').toString('base64'),
    ], {
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      shell: false,
    }).replace(/^\uFEFF/, '').trim();
    if (!output || output.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(output)) {
      throw new Error('Invalid font enumeration payload');
    }
    const fonts: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true })
      .decode(Buffer.from(output, 'base64')));
    if (!Array.isArray(fonts) || !fonts.length || !fonts.every(isFontDescriptor)) {
      throw new Error('Invalid font descriptors');
    }
    // WPF can expose the same Win32 face through more than one typographic family.
    const unique = new Map<string, IFontDescriptor>();
    for (const font of fonts) {
      const key = JSON.stringify([font.path.toLowerCase(), font.family, font.style,
        font.weight, font.width, font.italic, font.oblique]);
      unique.set(key, font);
    }
    cachedFonts = [...unique.values()];
    return cachedFonts.map(font => ({ ...font }));
  } catch (cause) {
    throw new Error('Failed to enumerate installed Windows fonts using WPF', { cause });
  }
}

export default { getAvailableFontsSync };
