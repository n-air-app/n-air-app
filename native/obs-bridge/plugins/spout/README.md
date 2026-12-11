# Spout input plugin

The repository-owned input plugin is based on
Off-World-Live/obs-spout2-plugin v1.8, revision
`3eb5e3d1e39363f40389f3697dc5605c7059f971` (GPL v2).
Copyright headers and the upstream license are preserved in `source/`.

Only `win-spout.cpp`, `win-spout-source.cpp`, `win-spout.h` and the upstream
locales are imported. N Air does not use the OBS Studio frontend, Qt tools
menu, Spout output or output filter. The module registers only `spout_capture`.
The saved ID and settings remain unchanged; initial dimensions are zero,
the polling default is 500 ms and the default composite mode is 3.
Destruction is queued on the OBS graphics thread. A change to the shared handle
reopens the texture even if the sender name, dimensions and format are unchanged.
After a texture-open failure, automatic retries use the configured polling interval
or 250 ms, whichever is longer.

Spout2 is not vendored. Setup acquires the independent fixed SDK from
`inputs.json` into `spout-sdk`, with a clean checkout and acquisition receipt.
Helpers and the import library come from that SDK, not the installed app.
Historical `spout-source` checkouts and receipts are not rewritten or used.
The build origin binds both the repository source inventory and SDK inventory.
Modified recipes invalidate old strict provenance; a development rebuild does
not establish strict packaging acceptance.

Acceptance: the actual SDK sender and plugin receiver pass synthetic alpha/opaque,
same-name shared-handle replacement, initial texture-open failure and recovery,
and disconnect/reconnect pixel tests. An explicitly authorized camera-to-shared-texture
test compared 120 downscaled frames (RGB tolerance 2), checked nonblack content and
temporal changes, and retained no images. Run `plugins_media_test.exe <runtime>
spout-camera <authorized-device-id>` only with fresh capture consent; it is not a
normal CTest. External sender applications, multiple GPUs and long runs remain unverified.
