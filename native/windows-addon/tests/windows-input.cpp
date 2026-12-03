#include "windows-input.hpp"
#include <windows.h>
#include <iostream>
#include <stdexcept>

using namespace nair_windows;
void Expect(bool condition, const char *description) {
  if (!condition) throw std::runtime_error(description);
}
int main() {
  try {
    Expect(VirtualKey("KeyA") == 'A' && VirtualKey("Digit9") == '9', "DOM letters/digits");
    Expect(VirtualKey("Numpad9") == VK_NUMPAD9 && VirtualKey("F24") == VK_F24, "numpad/functions");
    Expect(VirtualKey("OSLeft") == VK_LWIN && VirtualKey("OSRight") == VK_RWIN, "old OS aliases");
    Expect(VirtualKey("MediaPlayPause") == VK_MEDIA_PLAY_PAUSE, "media keys");
    Expect(VirtualKey("LeftMouseButton") == VK_LBUTTON
      && VirtualKey("RightMouseButton") == VK_RBUTTON
      && VirtualKey("MiddleMouseButton") == VK_MBUTTON
      && VirtualKey("X1MouseButton") == VK_XBUTTON1
      && VirtualKey("X2MouseButton") == VK_XBUTTON2, "saved mouse aliases");
    Expect(VirtualKey("unknown") == 0 && VirtualKey("F0") == 0 && VirtualKey("Keya") == 0, "unknown key");
    Snapshot input{};
    BindingState down{'A', Ctrl, Event::Down};
    BindingState up{'A', Ctrl, Event::Up};
    auto step = [&](bool expected_down, bool expected_up) {
      Expect(down.Update(input) == expected_down, "keydown edge");
      Expect(up.Update(input) == expected_up, "keyup edge");
    };
    step(false, false);
    input[VK_RCONTROL] = true;
    step(false, false);
    input['A'] = true;
    step(true, false);
    step(false, false);
    input[VK_LSHIFT] = true;
    step(false, false); // Extra modifiers after activation do not release the binding.
    input[VK_RCONTROL] = false;
    step(false, true); // Required modifier release precedes the primary key release.
    input['A'] = false;
    step(false, false);
    input[VK_RCONTROL] = true;
    input['A'] = true;
    step(false, false); // Extra modifier at activation rejects the chord.
    input[VK_LSHIFT] = false;
    step(false, false); // Releasing the extra modifier cannot synthesize a key press.
    input['A'] = false;
    step(false, false);
    input[VK_RCONTROL] = false;
    input[VK_LCONTROL] = true;
    input['A'] = true;
    step(true, false);
    input['A'] = false;
    step(false, true);
    input['A'] = true;
    down.Reset(); up.Reset();
    step(false, false); // Held keys on restart are not new presses.
    input['A'] = false;
    step(false, false);
    input['A'] = true;
    step(true, false);
    BindingState f24_down{VK_F24, 0, Event::Down};
    BindingState f24_up{VK_F24, 0, Event::Up};
    Snapshot f24{};
    Expect(!f24_down.Update(f24) && !f24_up.Update(f24), "F24 idle baseline");
    f24[VK_F24] = true;
    Expect(f24_down.Update(f24) && !f24_up.Update(f24), "independent F24 down/up activation");
    Expect(!f24_down.Update(f24) && !f24_up.Update(f24), "F24 repeat suppression");
    f24[VK_F24] = false;
    Expect(!f24_down.Update(f24) && f24_up.Update(f24), "independent F24 key release");
    BindingState modifier{VK_LSHIFT, 0, Event::Down};
    Snapshot only_modifier{};
    Expect(!modifier.Update(only_modifier), "modifier baseline");
    only_modifier[VK_LSHIFT] = true;
    Expect(modifier.Update(only_modifier), "standalone left modifier");
    only_modifier[VK_RMENU] = true;
    Expect(Modifiers(only_modifier) == (Shift | Alt), "right alt aggregate");
    std::cout << "windows-input contracts passed\n";
    return 0;
  } catch (const std::exception &error) {
    std::cerr << error.what() << '\n';
    return 1;
  }
}
