#include <windows.h>
#include <delayimp.h>
#include <cstring>

// Electron exposes Node-API from its executable, not a separate node.exe.
static FARPROC WINAPI ResolveNode(unsigned notification, PDelayLoadInfo info) {
  if (notification == dliNotePreLoadLibrary && _stricmp(info->szDll, "node.exe") == 0) {
    return reinterpret_cast<FARPROC>(GetModuleHandleW(nullptr));
  }
  return nullptr;
}
extern "C" const PfnDliHook __pfnDliNotifyHook2 = ResolveNode;
