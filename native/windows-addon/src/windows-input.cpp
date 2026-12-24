#include "windows-input.hpp"
#include <windows.h>
#include <unordered_map>

namespace nair_windows {
int VirtualKey(const std::string &code) {
  if (code.size() == 4 && code.compare(0, 3, "Key") == 0 && code[3] >= 'A' && code[3] <= 'Z')
    return code[3];
  if (code.size() == 6 && code.compare(0, 5, "Digit") == 0 && code[5] >= '0' && code[5] <= '9')
    return code[5];
  if (code.size() == 7 && code.compare(0, 6, "Numpad") == 0 && code[6] >= '0' && code[6] <= '9')
    return VK_NUMPAD0 + code[6] - '0';
  for (int i = 1; i <= 24; ++i)
    if (code == "F" + std::to_string(i))
      return VK_F1 + i - 1;
  static const std::unordered_map<std::string, int> keys = {
      {"Escape", VK_ESCAPE},
      {"Tab", VK_TAB},
      {"CapsLock", VK_CAPITAL},
      {"Space", VK_SPACE},
      {"Enter", VK_RETURN},
      {"NumpadEnter", VK_RETURN},
      {"Backspace", VK_BACK},
      {"Delete", VK_DELETE},
      {"Insert", VK_INSERT},
      {"Home", VK_HOME},
      {"End", VK_END},
      {"PageUp", VK_PRIOR},
      {"PageDown", VK_NEXT},
      {"ArrowLeft", VK_LEFT},
      {"ArrowRight", VK_RIGHT},
      {"ArrowUp", VK_UP},
      {"ArrowDown", VK_DOWN},
      {"ShiftLeft", VK_LSHIFT},
      {"ShiftRight", VK_RSHIFT},
      {"ControlLeft", VK_LCONTROL},
      {"ControlRight", VK_RCONTROL},
      {"AltLeft", VK_LMENU},
      {"AltRight", VK_RMENU},
      {"MetaLeft", VK_LWIN},
      {"MetaRight", VK_RWIN},
      {"OSLeft", VK_LWIN},
      {"OSRight", VK_RWIN},
      {"ContextMenu", VK_APPS},
      {"PrintScreen", VK_SNAPSHOT},
      {"ScrollLock", VK_SCROLL},
      {"Pause", VK_PAUSE},
      {"NumLock", VK_NUMLOCK},
      {"NumpadMultiply", VK_MULTIPLY},
      {"NumpadAdd", VK_ADD},
      {"NumpadSubtract", VK_SUBTRACT},
      {"NumpadDecimal", VK_DECIMAL},
      {"NumpadDivide", VK_DIVIDE},
      {"NumpadComma", VK_SEPARATOR},
      {"NumpadEqual", VK_OEM_NEC_EQUAL},
      {"Semicolon", VK_OEM_1},
      {"Equal", VK_OEM_PLUS},
      {"Comma", VK_OEM_COMMA},
      {"Minus", VK_OEM_MINUS},
      {"Period", VK_OEM_PERIOD},
      {"Slash", VK_OEM_2},
      {"Backquote", VK_OEM_3},
      {"BracketLeft", VK_OEM_4},
      {"Backslash", VK_OEM_5},
      {"BracketRight", VK_OEM_6},
      {"Quote", VK_OEM_7},
      {"IntlBackslash", VK_OEM_102},
      {"IntlYen", VK_OEM_5},
      {"IntlRo", VK_OEM_102},
      {"KanaMode", VK_KANA},
      {"Convert", VK_CONVERT},
      {"NonConvert", VK_NONCONVERT},
      {"Lang1", VK_HANGUL},
      {"Lang2", VK_HANJA},
      {"AudioVolumeMute", VK_VOLUME_MUTE},
      {"AudioVolumeDown", VK_VOLUME_DOWN},
      {"AudioVolumeUp", VK_VOLUME_UP},
      {"VolumeMute", VK_VOLUME_MUTE},
      {"VolumeDown", VK_VOLUME_DOWN},
      {"VolumeUp", VK_VOLUME_UP},
      {"MediaTrackNext", VK_MEDIA_NEXT_TRACK},
      {"MediaTrackPrevious", VK_MEDIA_PREV_TRACK},
      {"MediaStop", VK_MEDIA_STOP},
      {"MediaPlayPause", VK_MEDIA_PLAY_PAUSE},
      {"LaunchMail", VK_LAUNCH_MAIL},
      {"LaunchMediaPlayer", VK_LAUNCH_MEDIA_SELECT},
      {"LaunchApp1", VK_LAUNCH_APP1},
      {"LaunchApp2", VK_LAUNCH_APP2},
      {"BrowserBack", VK_BROWSER_BACK},
      {"BrowserForward", VK_BROWSER_FORWARD},
      {"BrowserRefresh", VK_BROWSER_REFRESH},
      {"BrowserStop", VK_BROWSER_STOP},
      {"BrowserSearch", VK_BROWSER_SEARCH},
      {"BrowserFavorites", VK_BROWSER_FAVORITES},
      {"BrowserHome", VK_BROWSER_HOME},
      {"LeftMouseButton", VK_LBUTTON},
      {"RightMouseButton", VK_RBUTTON},
      {"MiddleMouseButton", VK_MBUTTON},
      {"X1MouseButton", VK_XBUTTON1},
      {"X2MouseButton", VK_XBUTTON2},
      {"MouseLeft", VK_LBUTTON},
      {"MouseRight", VK_RBUTTON},
      {"MouseMiddle", VK_MBUTTON},
      {"MouseX1", VK_XBUTTON1},
      {"MouseX2", VK_XBUTTON2},
  };
  const auto found = keys.find(code);
  return found == keys.end() ? 0 : found->second;
}

unsigned ModifierForKey(int key) {
  switch (key) {
  case VK_LMENU:
  case VK_RMENU:
    return Alt;
  case VK_LCONTROL:
  case VK_RCONTROL:
    return Ctrl;
  case VK_LSHIFT:
  case VK_RSHIFT:
    return Shift;
  case VK_LWIN:
  case VK_RWIN:
    return Meta;
  default:
    return 0;
  }
}

unsigned Modifiers(const Snapshot &input) {
  return ((input[VK_LMENU] || input[VK_RMENU]) ? Alt : 0u) | ((input[VK_LCONTROL] || input[VK_RCONTROL]) ? Ctrl : 0u) | ((input[VK_LSHIFT] || input[VK_RSHIFT]) ? Shift : 0u) | ((input[VK_LWIN] || input[VK_RWIN]) ? Meta : 0u);
}
} // namespace nair_windows
