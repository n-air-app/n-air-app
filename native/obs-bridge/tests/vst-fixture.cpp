// SPDX-License-Identifier: GPL-2.0-or-later
// Owned test effect. ABI declarations are included from the verified OBS source
// (VeSTige/LMMS, Javier Serrano Polo, GPL-2.0-or-later), not a guessed layout.
#include <windows.h>
#include <aeffectx.h>
#include <atomic>
#include <cmath>
#include <cstring>

namespace
{
  std::atomic<long> opened{0}, closed{0}, processed{0}, nonzero{0}, failed{0};
  std::atomic<long> activated{0}, deactivated{0};
  struct Effect
  {
    AEffect abi{};
    float gain = 0.25f;
    DWORD owner = GetCurrentThreadId();
  };
  Effect *State(AEffect *effect) { return static_cast<Effect *>(effect->ptr1); }
  void Set(AEffect *effect, int, float value) { State(effect)->gain = value; }
  float Get(AEffect *effect, int) { return State(effect)->gain; }
  void Process(AEffect *effect, float **input, float **output, int frames)
  {
    const auto gain = State(effect)->gain;
    for (int channel = 0; channel < 2; ++channel)
      for (int frame = 0; frame < frames; ++frame)
      {
        if (std::fabs(input[channel][frame]) > 0.001f)
          ++nonzero;
        output[channel][frame] = input[channel][frame] * gain;
      }
    ++processed;
  }
  intptr_t Dispatch(AEffect *effect, int opcode, int, intptr_t value, void *ptr, float)
  {
    auto *state = State(effect);
    if (GetCurrentThreadId() != state->owner)
      ++failed;
    switch (opcode)
    {
    case effOpen:
      ++opened;
      return 1;
    case effClose:
      ++closed;
      delete state;
      return 1;
    case effMainsChanged:
      if (value)
        ++activated;
      else
        ++deactivated;
      return 1;
    case effGetEffectName:
      std::strcpy(static_cast<char *>(ptr), "N Air owned gain fixture");
      return 1;
    case effGetVendorString:
      std::strcpy(static_cast<char *>(ptr), "N Air tests");
      return 1;
    default:
      return 0;
    }
  }
}
extern "C" __declspec(dllexport) AEffect *VSTPluginMain(audioMasterCallback host)
{
  if (!host || host(nullptr, audioMasterVersion, 0, 0, nullptr, 0) != 2400)
    return nullptr;
  auto *effect = new Effect;
  auto &abi = effect->abi;
  abi.magic = kEffectMagic;
  abi.dispatcher = Dispatch;
  abi.setParameter = Set;
  abi.getParameter = Get;
  abi.numPrograms = 1;
  abi.numParams = 1; // stock parameter serialization assumes at least one
  abi.numInputs = abi.numOutputs = 2;
  abi.flags = effFlagsCanReplacing;
  abi.ptr1 = effect;
  abi.uniqueID = 0x4e414952;
  abi.version = 1;
  abi.processReplacing = Process;
  return &abi;
}
extern "C" __declspec(dllexport) long VstFixtureCounter(int counter)
{
  switch (counter)
  {
  case 0:
    return opened.load();
  case 1:
    return closed.load();
  case 2:
    return processed.load();
  case 3:
    return nonzero.load();
  case 5:
    return activated.load();
  case 6:
    return deactivated.load();
  default:
    return failed.load();
  }
}