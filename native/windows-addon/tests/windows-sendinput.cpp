#include <windows.h>
#include <chrono>
#include <iostream>
#include <thread>

int main() {
  INPUT input{};
  input.type = INPUT_KEYBOARD;
  input.ki.wVk = VK_F24;
  if (SendInput(1, &input, sizeof(input)) != 1)
    return 1;
  std::this_thread::sleep_for(std::chrono::milliseconds(120));
  input.ki.dwFlags = KEYEVENTF_KEYUP;
  if (SendInput(1, &input, sizeof(input)) != 1)
    return 2;
  std::cout << "synthetic-f24-complete\n";
  return 0;
}
