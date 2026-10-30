# OBS bridge の opt-in 配布資産

通常の `package:*` は従来の obs-studio-node を使用します。bridge へ暗黙に切り替えません。
`NAIR_OBS_BACKEND=bridge` を明示した electron-builder の構成だけが、既存の build 済み資産を検証してコピーします。
この処理は SDK / 依存物の取得・インストール・CMake / native build を行いません。
アドオンは通信専用 N-API、libobs は別プロセス `obs_backend.exe` です。

## 入力と検証

既定の入力（環境変数で絶対パスに変更可能）:

- `NAIR_OBS_BRIDGE_BUILD`: `native\obs-bridge\build` (`obs_bridge.node`, `obs_backend.exe`)
- `NAIR_OBS_BRIDGE_RUNTIME`: 上記の `mux-runtime` (DLL / helper / plugin / data / resources 全体)
- `NAIR_OBS_BRIDGE_SDK_SOURCE`: `.local\nair-obs\mux-sdk-source` (既に取得済みの原典)
- `NAIR_OBS_BRIDGE_DEPS`: 取得済み obs-deps 展開先。未指定なら `build\mux-sdk\CMakeCache.txt` の
  `FFMPEG_avcodec_INCLUDE_DIR` の親を使用します。今回の build は `C:\work\n-air-obs\build\video-deps` を参照。
  cache がない場合は未取得として manifest に記録します。指定先が欠落・空なら失敗します。
  ローカル build が明示的に参照する外部 directory 以外を探索せず、取得はしません。

固定原典は <https://github.com/streamlabs/obs-studio> の tag `30.2.4sl41`、
commit `a14a0c90dd99ddc25d3079362bc18f2282560518` です。
HEAD と tag を照合し、ライセンス原典は同 commit の Git blob と一致する必要があります。
`mux-sdk-provenance.json` の tag / commit / baseline hash / build DLL / mux helper / patch / wrapper hash を検証します。
異なる compiler で生成した DLL は reference hash との一致を要求せず、provenance との一致を要求します。
`OBS_MUX_BUILD_CORE_FROM_SOURCE=ON` は明示 opt-in で libobs+w32-pthreads のみを source 構築します。
その生成物を配布する場合は `NAIR_OBS_BRIDGE_RUNTIME` に `build\mux-core-runtime` を明示します。
provenance の `coreBuildMode` / `w32PthreadsSha256` が存在する場合、既知モードと pthread DLL hashも必須検証します。
依存物の自動探索もモードに応じて `mux-core-sdk\CMakeCache.txt` を選びます（明示deps指定が優先）。
既存 default、baseline、plugins/browser/graphics/helper は再構築しておらず、全 SDK の再現構築とは主張しません。
core 項目を持たない provenance も検証できますが、現 wrapper と transition clear ownership patch の
`transitionPatchSha256` は必須です。旧 mux-only runtime は CMakeTools の選択モードの
`obs_mux_sdk` target で再構築・再deployしてから配布してください。
transition の保持 child を登録一覧の存在判定によらず release する固定 patch は、
pipe patch と別 artifact として `licenses\build-inputs` に保存し、双方の hash を照合します。
addon / backend を含む全コピー対象の SHA256 を manifest に記録し、コピー直前・コピー後・製品 main 起動時に検証します。
ファイルの追加・欠落・改変、未知 backend、symlink を拒否します。失敗時 OSN へ fallback しません。

## asar 外の配置と main 接続

`resources\obs-bridge` に addon、`runtime` 全体、`licenses`、`package-manifest.json` を配置します。
backend は `runtime\obs_backend.exe` として配置します。固定 libobs は録画 / Replay 用の
`obs-ffmpeg-mux.exe` を backend 実行ファイルと同じ directory から探すため、両者を同じ場所に保持します。
既存 OSN node_modules / assets / LICENSE の構成は変更しません。PDB や既存 resources も削除しません。
コピーは electron-builder の共通 `afterPack` から実行し、すべての派生構成に適用します。
`extraMetadata.nairObsBackend=bridge` と `nairObsBridge={directory:'obs-bridge',manifestSha256:...}` を app package.json に保存します。

main は window 作成前に次を呼びます（main 接続はこの module の呼び出し側の責務）:

```js
require('./bin/obs-bridge-package').configurePackagedBridgeEnvironment(
  process.resourcesPath, require('./package.json'), process.env,
);
```

package manifest の SHA256 を package metadata と照合し、全資産の hash を照合してから
`NAIR_OBS_BACKEND=bridge` / `NAIR_OBS_BRIDGE_ADDON` / `NAIR_OBS_BRIDGE_BACKEND` /
`NAIR_OBS_BRIDGE_RUNTIME` を絶対パスで設定します。子 window は main の環境を継承します。
OSN package は環境を変更しません。インストール先の任意絶対パスを metadata に埋め込みません。
SHA256 はコピー整合性の検証であり、署名や信頼できる出所の代わりではありません。
addon / backend には既存の署名済み build attestation が無いため、本処理だけで build 元ソースとの一致を証明しません。

## オフライン資産試験（installer / UAC 不要）

Node.js 24 と既存 pnpm / node_modules を使用し、repository root から実行します。

```powershell
pnpm --dir bin run package:bridge:verify
pnpm --dir bin run package:bridge:stage -- .local\nair-obs\packaging-evidence\resources
pnpm exec jest --config jest.bin-config.js --runInBand bin\obs-bridge-package.test.js
pnpm exec eslint bin\obs-bridge-package.js bin\obs-bridge-package-cli.js bin\obs-bridge-package.test.js electron-builder\stable.config.js
```

stage はまだ存在しない `resources\obs-bridge` へコピーし、manifest / 全資産検証と環境設定まで実行します。
既存 directory は上書きしません。これは electron-builder と同じコピー関数の資産受入試験であり、
Electron / installer の全 build、製品 UI 起動、配信動作、署名・配布受入の成功を意味しません。
通常の local package を作る場合だけ `NAIR_OBS_BACKEND=bridge` を設定して既存 `package:local` を使用します。
既存 `package:*` は bin 依存 install を含むので、取得禁止環境の試験では実行しません。

## ライセンス / 権利表示と未受入

N Air 本体は repository `LICENSE` の GPL-3.0、OBS 原典は SDK `COPYING` の GPL-2.0-or-later です。
SDK source 内で見つかったすべての LICENSE / COPYING / NOTICE / COPYRIGHT、AUTHORS、COMMITMENT を
元の階層で `licenses\sdk` へ保存し、N Air LICENSE、変更 patch と wrapper、固定入力、本文も保存します。
今回の原典には blake2、json11、libcaption、media-playback、w32-pthreads、libnsgif、simde、
DeckLink SDK、Syphon、RNNoise、librtmp、QSV の license / clarification が含まれます。
原典全体の保存なので使用していない platform の表示も意図的に残します。

既存 obs-studio-node 0.25.56 package と mux runtime は resources の画像 / PSD を持ちますが、
独立した license / notice ファイルは見つかりませんでした。SDK `dependencies\*.dll.txt` は
UTF-16 の DLL import 一覧であり、license 本文ではありません。これを許諾根拠として扱いません。
全 runtime をコピーして埋め込み通知を保持し、binary と resource の一覧を manifest に残します。

### 取得済み原典から補完した inventory（2026-10-30）

- SDK 原典の license ファイル18件に加え、PATENTS / TRADEMARK / CREDITS / AUTHORS 類、
  許諾文を持つ C/C++ header/source（Khronos `khrplatform.h`、Microsoft `half.h`、Twitch happy-eyeballs、
  RNNoise 内 kiss_fft 等）、`buildspec.json`、`.gitmodules`、旧 DLL import 一覧を保存します。
  全234ファイルを固定 commit の Git blob と照合し `licenses\sdk` に保持します。
  import 一覧は旧 avcodec-58 等を指すため現 runtime の依存証明には使えません。
- 取得済み obs-deps `share\obs-deps\VERSION` は **2024-09-11**。
  SDK buildspec が指定する **2024-09-10v4** とは異なる表記です。archive の同一性は未証明です。
  `licenses` 全87ファイル（README / MAINTAINERS / PATENTS / TRADEMARK / CREDITS 含む）を
  `licenses\dependencies` に階層保持します。使用していない build tools/platform の告知も除外しません。
- FFmpeg、x264、curl、librist、SRT、datachannel、zlib の **15 binary** は runtime と deps/bin の
  SHA256 がすべて一致しました。対応表を manifest の `licenseReview.dependencies.binaries` に保持します。
  この照合は notice の upstream 真正性・完全性や静的リンクされた依存の網羅性を証明しません。
- obs-deps の version と版数/埋込み許諾を持つ9 headers を保存します。現ローカル headers は
  FFmpeg `n7.0`、curl `8.7.0-DEV`、x264 ABI `164`、SRT `1.5.2`、librist API `4.2.0`、
  libdatachannel `0.21.0`、zlib `1.3.1`、FreeType `2.13.2`。
  header の版数は binary の実装版数の証明ではありません。
- 補完された主な告知: FFmpeg GPLv2、x264、curl、librist、SRT、zlib、libdatachannel と
  libjuice/libsrtp/usrsctp/plog/nlohmann-json、aom と libwebm/libyuv/fastfeat/vector/x86inc、
  svt-av1 と cpuinfo/safestringlib、libvpx と libwebm/libyuv/x86inc、LAME/mpglib、
  libogg/libtheora/libvorbis/opus、mbedtls、FreeType、libpng、AMF、NV codec headers、VPL、
  Detours、WIL、asio、jansson、RNNoise、speexdsp、zstd 等。

### 公開阻止要因（告知補完後も未受入）

| 配布対象 / ローカル証拠 | 不足 / 必要な受入 |
| --- | --- |
| `ffmpeg.exe`/`ffprobe.exe`, avcodec-61 / avdevice-61 / avfilter-10 / avformat-61 / avutil-59 / swscale-8 / swresample-5 | `ffmpeg -version` は n7.0、MSVC 19.41.34120、`--enable-gpl --enable-version3 --enable-shared --disable-static`。`ffmpeg -L` は GPLv3-or-later。deps には GPLv2 と MAINTAINERS だけで GPLv3本文が欠落（本体 GPLv3 は別途保持）。FFmpeg固有の完全な告知・変更履歴・対応ソース・再現可能な build scripts を提供すること。 |
| FFmpeg 有効 codec/transport | configure は libaom、libsvtav1、libtheora、libmp3lame、libx264、libopus、libvorbis、libvpx、librist、libsrt、zlib を有効化。runtime に独立 DLL のない codec も静的組込みを含め exact revision/config と対応ソースが未取得。PATENTS保持は特許許諾確認を意味しない。 |
| `libx264-164.dll` | PE version `0.164.3106 eaa68fa`。COPYING/AUTHORS は保持済み。対応 commit の完全なソースと build/config、GPL条件履行が不足。 |
| `libcurl.dll`, `librist.dll`, `srt.dll`, `zlib.dll`, `datachannel.dll` | 原典告知を保持済みだが exact source revision/build・TLS/crypto 等の静的推移依存が未確認。libdatachannel の MPL 条件、SRT の追加条件、mbedtls等の組込み有無もレビューが必要。 |
| `text-freetype2.dll` 等 | FreeType LICENSE.TXT が参照する `FTL.TXT`、BDF/PCF README 等は deps 内にない。GPLv2 は保持するが選択条件/静的依存/ソース不足。plugin と deps の対応は binary hash で証明していない。 |
| `libcef.dll`, `chrome_elf.dll`, `libEGL.dll`, `libGLESv2.dll`, `obs-browser.dll`/page.exe | PE は CEF `103.0.0-5060-shared-textures.2594+gc69ad37` / Chromium `103.0.5060.134`、ANGLE `2.1.18629`, commit `53e1711046b8`。CEF/Chromium/ANGLE の完全な第三者 notice と対応 source/build は取得済み SDK/deps/runtime にない。 |
| `openvr_api.dll`, `win-openvr.dll` | PE OpenVR `2.12.14`。Valve OpenVR の原典告知/対応source、plugin条件が不足。 |
| `Spout.dll`, `SpoutDX.dll`, `SpoutLibrary.dll`, `win-spout.dll` | runtime に存在するが exact version、Spout SDK と plugin の告知/対応source が不足。 |
| `obs-ndi.dll`, `decklink.dll`, `coreaudio-encoder.dll`, `vlc-video.dll`, `obs-vst.dll`/win-streamlabs-vst.exe | NDI SDK、DeckLink、CoreAudio、VLC、VST の再配布/第三者SDK条件・実際のリンク版数/ソースを未確認。DeckLink原典表示だけでは他SDKを満たさない。SDK buildspec の VLC 3.0.8 は現binary版数の証明ではない。 |
| `mediasoup-connector.dll`, `obs-webrtc.dll` | buildspec は libmediasoupclient 3.4.3 / WebRTC m120（OpenSSL 1.1.1c / gRPC v1.47.0 も指定）。各 exact binary 対応の complete notices、BoringSSL等推移依存、対応source が不足。指定があるだけでは現binaryに含まれると断定しない。 |
| `obs-qsv11.dll`, obs-amf-test.exe / obs-nvenc-test.exe / obs-qsv-test.exe | QSV/AMF/NV/VPL告知は保持するが各実binary対応の版数/ソース/SDK条件が不足。 |
| SDK submodules / plugins | `git submodule status` は11項目が未初期化（`-`）: mediasoup-connector, motion-effect, obs-browser, obs-ndi, obs-openvr, ftl-sdk, obs-websocket, sl-vst, slobs-virtual-cam, libdshowcapture, win-spout。`.gitmodules` と固定SDK gitlinkだけでは対応source提供にならない。 |
| resources | 現runtimeは `roboto.png`, `overflow-day-mode.png`, `overflow-night-mode.png`。元OSNのPSD等も含め作者・原典・再配布/変更条件が不明。Robotoフォントの告知も現runtimeにはない。 |
| bridge addon/backend, 修正版 libobs, 全plugins | 通信専用N-APIと別exeでもライセンス履行を免除しない。SDK原典はローカルにあるが完全ソースをpackageしておらず、patch/wrapperのみでは不十分。submodules、依存source、toolchain/build設定、配布版に対応したsource提供方法と真正性の受入が必要。 |
| 製品配布 | signed / installed package、空環境再構築、startup / sources / recording / streaming / shutdown は未受入。 |

`licenses\dependency-headers` は完全な対応ソースではありません。
告知が見つかったことと許諾条件が満たされたことを分離し、manifest は
`completeSources=false` と `releaseReady=false` を維持します。

manifest の `licenseReview.releaseReady=false` は未受入を明示します。bridge opt-in 構成では
`publish` と更新 channel の公開を無効化し、ローカル検証用に限定します。
この module は法的な配布許可を認定しません。原典だけでは依存ライセンスの完全性を保証できないため、
上記を解消してレビューするまで public release してはいけません。
