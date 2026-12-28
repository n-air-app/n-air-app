#pragma once

#include <array>
#include <cstddef>
#include <string>

namespace nair_windows {
enum Modifier : unsigned { Alt = 1,
                           Ctrl = 2,
                           Shift = 4,
                           Meta = 8 };
enum class Event { Down,
                   Up };
using Snapshot = std::array<bool, 256>;

int VirtualKey(const std::string &code);
unsigned ModifierForKey(int key);
unsigned Modifiers(const Snapshot &input);

struct BindingState {
  int key;
  unsigned modifiers;
  Event event;
  bool initialized = false;
  bool was_down = false;
  bool latched = false;

  bool Update(const Snapshot &input) {
    const bool down = input[static_cast<size_t>(key)];
    if (!initialized) {
      initialized = true;
      was_down = down;
      return false;
    }
    const unsigned own = ModifierForKey(key);
    const unsigned actual = Modifiers(input);
    const bool starts = down && !was_down && (actual & ~own) == (modifiers & ~own);
    const bool ends = latched && (!down || (actual & modifiers) != modifiers);
    was_down = down;
    if (ends)
      latched = false;
    if (starts)
      latched = true;
    return event == Event::Down ? starts : ends;
  }

  void Reset() {
    initialized = was_down = latched = false;
  }
};
} // namespace nair_windows
