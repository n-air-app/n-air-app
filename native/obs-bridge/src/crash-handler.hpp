#pragma once

#include <cstdarg>

namespace bridge_crash {
// Reads the parent's existing absolute local drive directory before worker threads start.
// MiniDumpNormal may contain credentials; retention and user consent belong to the parent.
void Install() noexcept;
[[noreturn]] void LibobsFatal(const char* format, va_list args, void* param) noexcept;
}
