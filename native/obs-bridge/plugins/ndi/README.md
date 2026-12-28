# NDI plugin

The plugin uses DistroAV/DistroAV OBS-NDI 4.14.1, revision
`120d4214039d28f8a2e013a74cc7064106b0a6b7`, under GPL-2.0-or-later.
Upstream copyright headers, license, locales and NDI API declarations
are preserved in `source/`. NDI Runtime binaries are not included.

N Air builds the receiver, output, video/audio filters and alpha filter without
Qt, OBS Studio frontend, updater or tools-menu configuration. The module entry
point is an app-owned adapter. It loads the external runtime using the directory
specified by `NDI_RUNTIME_DIR_V5` and `NDIlib_v5_load`; failure is logged and
prevents NDI registration. It never changes the process DLL search directory.
Discovery includes local sources, preserving CUSTOMCAST discovery behavior.

Saved IDs and receiver/output/filter settings remain unchanged. Receiver names
use UTF-8 `std::string`; tally remains disabled as in the previous N Air plugin.
The upstream keep-connected default retains the previous always-receive behavior.
The existing receiver atomic stop, synchronized settings snapshots, checked
thread creation, C++ allocation and output array deletion fixes are incorporated
directly. No generated source patches or Streamlabs checkout are build inputs.

Historical input/build trees and receipts are retained. Current source inventories
are bound into strict provenance, so old receipts cannot be reused as acceptance
of the new implementation. Development tests are not strict package acceptance.

Acceptance: lifecycle tests and a local actual NDI Runtime sender verify 32x32
video pixels and stereo PCM samples. Real external sender/CUSTOMCAST interoperability,
output/filter transmission and long-duration operation remain unverified.
