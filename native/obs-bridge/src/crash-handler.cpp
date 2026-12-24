#include "crash-handler.hpp"
#include <windows.h>
#include <dbghelp.h>
#include <cstdio>
#include <cstdlib>
#include <cwchar>

namespace bridge_crash {
namespace {
constexpr DWORD libobsFatalCode = 0xE04E4149;
constexpr DWORD pathCapacity = 32768;
wchar_t dumpPath[pathCapacity]{};
size_t directoryLength = 0;
volatile LONG handling = 0;

void Diagnostic(const char *operation, DWORD error) noexcept {
  char message[256]{};
  const int length = std::snprintf(message, sizeof(message),
                                   "OBS bridge crash dump: %s (Windows error %lu)\n", operation, error);
  if (length > 0 && length < static_cast<int>(sizeof(message))) {
    DWORD written = 0;
    WriteFile(GetStdHandle(STD_ERROR_HANDLE), message, static_cast<DWORD>(length), &written, nullptr);
  }
}

void Save(EXCEPTION_POINTERS *exception) noexcept {
  if (!directoryLength)
    return;
  SYSTEMTIME now{};
  GetSystemTime(&now);
  const int length = std::swprintf(dumpPath + directoryLength, pathCapacity - directoryLength,
                                   L"obs-bridge-%04u%02u%02uT%02u%02u%02u-%lu-%llu.mdmp",
                                   now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond,
                                   GetCurrentProcessId(), GetTickCount64());
  if (length <= 0) {
    Diagnostic("cannot form filename", ERROR_BUFFER_OVERFLOW);
    return;
  }
  HANDLE file = CreateFileW(dumpPath, GENERIC_WRITE, 0, nullptr, CREATE_NEW,
                            FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    Diagnostic("cannot create file", GetLastError());
    return;
  }
  MINIDUMP_EXCEPTION_INFORMATION information{};
  information.ThreadId = GetCurrentThreadId();
  information.ExceptionPointers = exception;
  information.ClientPointers = FALSE;
  // No full-memory dump or custom streams; nothing is sent to another process/service.
  const BOOL saved = MiniDumpWriteDump(GetCurrentProcess(), GetCurrentProcessId(), file,
                                       MiniDumpNormal, &information, nullptr, nullptr);
  const DWORD error = saved ? ERROR_SUCCESS : GetLastError();
  const BOOL flushed = saved ? FlushFileBuffers(file) : FALSE;
  const DWORD flushError = saved && !flushed ? GetLastError() : ERROR_SUCCESS;
  CloseHandle(file);
  if (!saved || !flushed) {
    Diagnostic(!saved ? "MiniDumpWriteDump failed" : "cannot flush file", !saved ? error : flushError);
    if (!DeleteFileW(dumpPath))
      Diagnostic("cannot remove incomplete file", GetLastError());
  }
}

LONG WINAPI Unhandled(EXCEPTION_POINTERS *exception) noexcept {
  const DWORD code = exception && exception->ExceptionRecord ? exception->ExceptionRecord->ExceptionCode : libobsFatalCode;
  if (InterlockedCompareExchange(&handling, 1, 0) == 0) {
    __try {
      Save(exception);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
      Diagnostic("exception while writing minidump", GetExceptionCode());
    }
  }
  // Do not chain to libobs's default handler (which exits with success), or launch WER UI.
  TerminateProcess(GetCurrentProcess(), code);
  return EXCEPTION_EXECUTE_HANDLER;
}
}

void Install() noexcept {
  SetErrorMode(GetErrorMode() | SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
  const DWORD length = GetEnvironmentVariableW(L"NAIR_OBS_BRIDGE_CRASH_DIR", dumpPath, pathCapacity);
  if (length) {
    if (length >= pathCapacity - 128) {
      Diagnostic("directory is too long", ERROR_BUFFER_OVERFLOW);
    } else {
      const bool driveAbsolute = length >= 3 &&
                                 ((dumpPath[0] >= L'A' && dumpPath[0] <= L'Z') || (dumpPath[0] >= L'a' && dumpPath[0] <= L'z')) &&
                                 dumpPath[1] == L':' && (dumpPath[2] == L'\\' || dumpPath[2] == L'/');
      if (!driveAbsolute) {
        Diagnostic("directory must be an absolute local drive path", ERROR_BAD_PATHNAME);
      } else {
        const wchar_t drive[] = {dumpPath[0], L':', L'\\', L'\0'};
        if (GetDriveTypeW(drive) == DRIVE_REMOTE) {
          Diagnostic("network destinations are not allowed", ERROR_BAD_PATHNAME);
          SetUnhandledExceptionFilter(Unhandled);
          return;
        }
        const DWORD attributes = GetFileAttributesW(dumpPath);
        if (attributes == INVALID_FILE_ATTRIBUTES) {
          Diagnostic("cannot access directory", GetLastError());
        } else if (!(attributes & FILE_ATTRIBUTE_DIRECTORY)) {
          Diagnostic("destination is not a directory", ERROR_DIRECTORY);
        } else {
          directoryLength = length;
          if (dumpPath[length - 1] != L'\\' && dumpPath[length - 1] != L'/')
            dumpPath[directoryLength++] = L'\\';
        }
      }
    }
  } else if (GetLastError() != ERROR_ENVVAR_NOT_FOUND && GetLastError() != ERROR_SUCCESS) {
    Diagnostic("cannot read directory environment", GetLastError());
  }
  SetUnhandledExceptionFilter(Unhandled);
}

[[noreturn]] void LibobsFatal(const char *, va_list, void *) noexcept {
  Diagnostic("libobs fatal error", ERROR_UNHANDLED_EXCEPTION);
  // A libobs bcrash is fatal even if some plugin replaced the top-level SEH filter.
  __try {
    RaiseException(libobsFatalCode, EXCEPTION_NONCONTINUABLE, 0, nullptr);
  } __except (Unhandled(GetExceptionInformation())) {
  }
  TerminateProcess(GetCurrentProcess(), libobsFatalCode);
  std::abort();
}
}
