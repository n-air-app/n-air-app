#pragma once

#include "event-queue.hpp"
#include <cstdlib>

namespace bridge_backend {
[[noreturn]] inline void TerminateEventFailure(EventQueue::Failure failure) noexcept {
  const auto code = failure == EventQueue::Failure::Overflow ? 70u : 71u;
  // Child-only hard failure: no pipe writes, libobs teardown, DLL detach or queue joins.
  TerminateProcess(GetCurrentProcess(), code);
  std::_Exit(static_cast<int>(code));
}
}
