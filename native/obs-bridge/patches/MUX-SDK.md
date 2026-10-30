# 固定 Windows mux SDK の明示 opt-in 構築

通常ビルド・配布 SDK・OSN runtime は変更しない。`OBS_ENABLE_MUX_SDK` の既定値は `OFF`。
`ON` の bridge 構築だけが、固定 source の検証・patch 適用・libobs/image-source ビルド・**別 directory** への runtime 生成を行う。
手動の `obs.dll` 交換は不要。旧 `video-sdk-source` の実験 patch は使用しない。

## 固定入力

`mux-sdk-inputs.json` が tag `30.2.4sl41`、commit
`a14a0c90dd99ddc25d3079362bc18f2282560518`、pipe 原典/修正版、baseline DLL の SHA256 を保持する。
修正版 DLL の reference hash は既存 MSVC 14.44 / x64 / RelWithDebInfo で得た値であり、
別 compiler/linker のバイト一致は要求しない。生成物の実 hash は provenance に記録する。

必要物:

- Windows x64、Git、Windows PowerShell、CMake >=3.24、Ninja、MSVC/Windows SDK。
- 固定 SDK の `include` と `lib`（bridge 用 `obs.lib`）。従来モードのみ `w32-pthreads.lib` も必要。
  core source モードは `w32-pthreads.lib` / DLL を固定 source から生成し、既存品へのリンクを行わない。
- 対応 runtime 一式（DLL、helper、plugins、data）。baseline `obs.dll` SHA256:
  `06A86CF702E2A9EE9D3DF2536DCE254EE0732EF9E6D772675EA64AEB4EF772E0`。
- matching deps の headers/import libraries（FFmpeg 61/59/8/5、Jansson、zlib、uthash）。
  この環境では `C:\work\n-air-obs\build\video-deps`。これは依存物 directory のみであり、旧 source/build を使わない。

専用 source をリポジトリルートから取得する（公開 Git endpoint へ認証情報・ローカルコードを送信しない）:

```powershell
git clone --branch 30.2.4sl41 --single-branch https://github.com/streamlabs/obs-studio.git .local\nair-obs\mux-sdk-source
git -C .local\nair-obs\mux-sdk-source checkout --detach a14a0c90dd99ddc25d3079362bc18f2282560518
```

既存 directory は上書き/clean/reset しない。`prepare-mux-sdk.ps1` は HEAD/tag、変更一覧
（ignored/untracked も対象）、pipe 内容、wrapper 内容、必要入力・baseline hash を確認する。
許容変更は mux pipe patch、transition clear ownership patch、slideshow private transition ownership patch と
`libobs-only.cmake` の root wrapper のみ。slideshow destroy は private transition の所有参照を
public source/scene presence 判定によらず release し、保持画像も通常の所有連鎖で破棄する。
`obs_transition_clear` は保持する child の型・登録有無によらず非 null の所有参照を release し、
active child の解除だけを active flag で制御する。nested transition の参照漏れを防ぐ。
3 source の原典/修正版 hash を固定し、全 patch の正逆適用検査を済ませてから書き込む。
従来 mux-only checkout もこの検査後に ownership patch を追加でき、`-CheckOnly` は変更しない。
wrapper 更新時は固定入力に記録した前版 SHA256 の完全一致も受け入れて現版へ更新する。
前版の部分編集や未知 wrapper は拒否する。
CMake の生成する `cmake/.CMakeBuildNumber` だけは許容する。
再実行は冪等、未知の patch は拒否する。Git 改行設定による CRLF は正規化して内容照合する。

CMake の前に確認だけ行う場合（変数は自分の入力 directory に設定）:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\prepare-mux-sdk.ps1 -SourceDir .local\nair-obs\mux-sdk-source -DepsDir $deps -SdkDir $sdk -RuntimeDir $baseline -CheckOnly
```

`-CheckOnly` を省略すると clean source に patch と wrapper を配置する。ビルドはしない。
旧手動検証 fixture に限り、reference 修正版 DLL
`3E83122AEE6E9D0C8C06D3022C17CCCC2E0FB8109A8E6518A3061B1D0E4FCD34` と
上記 baseline hash の `obs.original.dll` の組を入力として許容する。
新規 setup は未変更の baseline を使う。

## CMake Tools 構成と構築

VS Code の CMake source は `native\obs-bridge`。Node SDK/JSON SDK/MSVC/Ninja の既存 bridge 設定に加え、
ignored `CMakeUserPresets.json` の選択 preset に次の `cacheVariables` を設定する。
機器固有パスを Git 管理しない。

```json
{
  "OBS_ENABLE_MUX_SDK": "ON",
  "OBS_SDK_ROOT": "C:\\path\\to\\fixed-sdk",
  "OBS_MUX_SOURCE_DIR": "C:\\work\\n-air-app\\.local\\nair-obs\\mux-sdk-source",
  "OBS_MUX_DEPS_DIR": "C:\\work\\n-air-obs\\build\\video-deps",
  "OBS_MUX_BASE_RUNTIME_DIR": "C:\\path\\to\\baseline-runtime",
  "OBS_MUX_RUNTIME_DIR": "C:\\work\\n-air-app\\native\\obs-bridge\\build\\mux-runtime"
}
```

`OBS_MUX_RUNTIME_DIR` は既定 `${CMAKE_BINARY_DIR}/mux-runtime`。
`OBS_RUNTIME_DIR` の cache 入力は元のまま保持し、opt-in 構成内の effective runtime のみ生成先へ切り替える。
`OBS_MUX_BASE_RUNTIME_DIR` は生成先と別に指定する（親/子 directory 関係も拒否）。
構成時に source を検証/準備し、build 時にも再検証・準備する。
configure 済み build に後から固定 patch が増えた場合も、compile 前に適用する。

1. CMake Tools で configure。`ListBuildTargets_CMakeTools` で対象列挙。
2. `Build_CMakeTools({buildTargets:["obs_mux_sdk"]})` で libobs/image-source + runtime を構築。
   bridge 全体は `obs_backend` 構築にも依存関係があり、自動実行される。
3. `Build_CMakeTools({buildTargets:["obs_backend","obs_bridge","mux-pipe-baseline","mux-pipe-patched"]})`。
4. `ListTests_CMakeTools` 後、`RunCtest_CMakeTools` で `mux-sdk-setup` と4件の `mux-pipe-*`、
   次に `outputs-libobs` 等を実行。

terminal の cmake build/CTest は使わない。bridge は既存の header/obs import library と ABI を維持する。
従来モード（既定）は libobs/image-source を再構築し、install step は baseline 全体を生成先へコピーして
`obs.dll` と `image-source.dll` を置換する。baseline と他 plugin/helper のビルド/置換は行わない。

### RTVC 同梱資産の opt-in deploy

CMake preset の `OBS_MUX_RTVC_BASELINE_PACKAGE` にローカルの
`C:\work\n-air-app\node_modules\obs-studio-node` を設定すると、`obs_mux_sdk` の通常 install が
RTVC 入力を copy 前に検証し、core provenance 生成後に専用 deploy を自動実行する。
既定は空で既存動作を変えない。再生成後の手動再適用は不要。
手動の通常 deploy でも `-RtvcBaselinePackage` で同じ経路を使える。
`BuiltRtvc` は設けない：今回の入力は source-built DLL ではなく固定 baseline の prebuilt 一式である。

```powershell
pwsh -NoProfile -File native\obs-bridge\patches\deploy-mux-runtime.ps1 -BaseRuntime $baseline -BuiltObs $builtObs -OutputDir $generatedRuntime -BuiltImageSource $builtPlugin -RtvcBaselinePackage node_modules\obs-studio-node
# source-built core の場合はさらに -BuildCoreFromSource -BuiltPthreads $builtPthreads
# 既に生成済み runtime への限定追加
pwsh -NoProfile -File native\obs-bridge\patches\deploy-mux-rtvc.ps1 -BaselinePackage node_modules\obs-studio-node -OutputDir $generatedRuntime
```

稼働中の app/backend は先に正常終了する。専用 script は既存 destination の hash と exclusive open を
確認する。`-CheckInputsOnly` は新規生成先にも使え、入力検証だけで何も書かない。
`rtvc-inputs.json` は baseline package `@streamlabs/obs-studio-node@0.25.56`、plugin 1.0.5、
VVFX 2.0.1 と oneMKL 18 DLL の size/SHA256/公開 release 来歴を固定する（URL から取得しない）。
plugin/VVFX は `obs-plugins\64bit` 配下、oneMKL は生成 runtime root に配置し子process PATH で解決する。
`rtvc-provenance.json` は core binary、入力 manifest、専用 deploy script の hash と全 asset を記録する。
既存 mux/image-source provenance は変更しない。新規配布の license/再配布可否は別途確認が必要。

PowerShell 7 と Node 24 で focused acceptance を実施できる。
`OBS_BRIDGE_RUNTIME`（絶対パス）、`OBS_BRIDGE_ADDON`、`OBS_BRIDGE_BACKEND` を設定し、
`node --test --test-concurrency=1 native\obs-bridge\tests\rtvc-runtime.test.cjs native\obs-bridge\tests\rtvc-recording.test.cjs` を実行する。
既定では実マイク試験を skip、`RTVC_MICROPHONE_TEST=1` で明示許可する。
`RTVC_POWERSHELL` は guard 試験の PowerShell executable override（既定 `pwsh.exe`）。
実マイク試験は device 0 を使い監視音声を無効にし、専用未追跡 build directory 内だけで録画する。
録画は primary_voice 101 / pitch_shift 100 の RTVC を唯一の音声出力として AAC 保存し、
ffprobe duration/codec と ffmpeg PCM decode の有限・非zero peak/RMS を確認する。録音は試験後に削除する。
これで変換設定済み音声の録画経路は確認できるが、主観的音質や原音との差異の定量評価は含まない。
システム Common Files の VVFX override がある環境は固定同梱 engine の試験対象外。

### Slideshow plugin の限定構築・deploy

`ListBuildTargets_CMakeTools` 後に `Build_CMakeTools({buildTargets:["obs_mux_image_source_build"]})`
で準備済み固定 source の `image-source` のみを構築する。この target は runtime を変更しない。
ビルド直後、`record-mux-image-source.ps1` が commit、適用済み patch、source/wrapper hash を確認し、
DLL 隣の `.provenance.json` に binary/patch/source/wrapper hash を記録する。
他の plugin、browser、helper は再構築しない。

生成 runtime を使うアプリ/backend を正常終了してから
`Build_CMakeTools({buildTargets:["obs_mux_image_source_deploy"]})` で構成中の生成 runtime へ配置する。
別生成 runtime への限定配置は次の script を使う（baseline へは配置しない）。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\deploy-mux-image-source.ps1 -BuiltImageSource $builtPlugin -OutputDir $generatedRuntime
```

deploy は mux runtime と build receipt の hash を検証し、既存 plugin が固定 baseline または記録済み
修正版である場合だけ許容する。使用中 DLL は exclusive open で拒否する。
`imageSourceSha256`、`baselineImageSourceSha256`、`slideshowPatchSha256`、`slideshowSourceSha256`、
`imageSourceWrapperSha256` を runtime provenance に追加し、core の既存 `wrapperSha256` は維持する。
通常 core deploy は baseline 全体を再コピーするため、`obs_mux_sdk` は install 前に plugin build/receipt、
install 後に plugin deploy を自動実行する。手動 core deploy 時はその後に plugin deploy が必要。
`deploy-mux-runtime.ps1 -BuiltImageSource $builtPlugin` でも同じ検証・限定配置を最後に実行できる。

受入は old `slideshow` に合成赤/緑画像を設定し、短い録画の H264/320x180/audio・全 decode と
両画像/中間 fade 画素を確認する。destroy 後の `Double destroy` / remaining sources warning が
ないことも確認する。mk2 の所有規則・公開 API は変更しない。

### libobs + w32-pthreads の source 構築（追加 opt-in）

`OBS_ENABLE_MUX_SDK=ON` に加え `OBS_MUX_BUILD_CORE_FROM_SOURCE=ON` を明示する。
`OBS_ENABLE_MUX_SDK=OFF` と組み合わせると構成を拒否する。既定値は `OFF`。
独立した `${CMAKE_BINARY_DIR}/mux-core-sdk` に libobs と `deps/w32-pthreads` の legacy CMake targetを構築し、
`${CMAKE_BINARY_DIR}/mux-core-runtime` に `obs.dll` と `w32-pthreads.dll` を配置する。
生成先は `OBS_MUX_CORE_RUNTIME_DIR` で指定できる。既存 `mux-sdk` / `mux-runtime` を上書きしない。
準備単体の同モード指定は `-BuildCoreFromSource`。既存 pthread import library/DLL は不要。
bridge 用の固定 OBS headers/obs.lib と FFmpeg/Jansson/zlib などの既存 deps は引き続き必要。
image-source 以外の plugins、browser、graphics DLL、mux helper は baseline の既存品を保持し、全 SDK のsource再構築を意味しない。
実行中の **生成 runtime** を使う bridge/helper も停止してから再構築すること。
コピー失敗時は build 失敗となる。生成先は検証専用 directory を使い、配布先やprofileと共用しない。

生成先の `mux-sdk-provenance.json` に tag/commit、baseline/build DLL、patch/wrapper/helper の hash を保存する。
新規生成分には `coreBuildMode`（`source-libobs-w32-pthreads` / `libobs-imported-w32-pthreads`）と
実配置 `w32PthreadsSha256` も記録し、配布検証でモードと DLL hash を確認する。
これらの core 項目が一方でも存在すれば両方の検証を必須にする。
transition ownership patch の `transitionPatchSha256` は配布検証の必須項目であり、
未記録の旧 runtime は再構築・再 deploy する。pipe patch の hash は別項目のまま保持し、
両 patch artifact を配布 notices に保存する。
CMake の native tests は生成 runtime を参照する。N Air の opt-in 起動時にもこの生成先を
`NAIR_OBS_RUNTIME` に設定し、既存 backend/exe の選択手順を使う。
通常経路へ戻す際は `OBS_ENABLE_MUX_SDK=OFF` で再構成する。

## 検証記録 (2026-10-30)

- `prepare-mux-sdk.ps1 ... -CheckOnly`: 既存 mux-only source/SDK/deps/runtime 入力の一致成功。
- ローカル clean clone に `-CheckOnly` →適用→再適用: 全成功、原典の clean apply と冪等性確認。
- `Build_CMakeTools({buildTargets:["obs_mux_sdk","mux-pipe-baseline","mux-pipe-patched"]})`: 成功。
  libobs は既存専用 build を再検証し差分なし。install step が別 runtime を自動生成。
  生成 `obs.dll` は reference hash と一致、元 runtime の hash 不変。
- `RunCtest_CMakeTools` の pipe 4件: 全成功（stall 約35秒）。
- `mux-sdk-setup`: clean apply/check-only無変更/再適用、未知変更拒否、baseline不一致拒否、
  baseline上書き拒否、再deploy、DLL/helper/provenance一致を自動検証。

追加 core 検証: CMakeTools の `obs_mux_sdk` で新規 `mux-core-sdk` に libobs+w32-pthreads を構築成功。
core の `mux-sdk-setup` と pipe 4件が成功。既存 pthread import library/DLL を除いた準備fixtureも成功。
従来モードへ戻して `obs_mux_sdk` の再deploy、`mux-sdk-setup` が成功。
`pnpm exec jest --silent --config .\jest.bin-config.js --runInBand bin\obs-bridge-package.test.js`:
22 tests 成功。対象 JS/CJS 3 files の `pnpm exec eslint` も成功。
core runtime の実 package準備/hash照合も成功（既存 deps自動探索を含む）。
生成 obs SHA256: `70cbc2943676c52f97568bcb9dd21962137684a50c5828422b32e17dd440abd1`、
pthread SHA256: `00b3dc2d9b74455d8964f6c9d9f3dc6e451bb28072d3716e193397fc79acf6f2`。
既存 baseline は reference修正版 `3e83122a...` と原典DLLの組のまま保持。

追加 ownership 修正の検証:

- CMakeTools `obs_mux_sdk`: 従来/core 両方で transition source の差分 compile、deploy 成功。
- CMakeTools `source-libobs`: nested transition clear の子参照 invalid 化を含め従来 8.61 秒/core 8.42 秒で成功。
- CMakeTools `mux-sdk-setup`: mux-only からの移行、check-only 無変更、未知 transition 編集拒否、冪等 deploy を含め
  従来 16.78 秒/core 18.02 秒で成功。
- 従来 obs SHA256: `a5968e1b6fdf49b5eb044767283a5debe9cf2a4c897bbe0eb107e1738d36e874`。
  core obs SHA256: `cde7e6116c95d91b03e15989700fdb3b53fba77b420ed2dd3e0a9ec11aea5adf`。
  pthread hash と baseline は上記のまま不変。
- 両実 runtime の offline package copy/hash/environment 検証成功。
  `.local\nair-obs\transition-ownership-evidence` に生成資産を保持。
- preset/settings は元の bytes に復元、cache は mux ON/core OFF、最終従来再deploy 成功。
  core CTest の最初の実行は別担当の編集中 EventQueue に対する自動事前 build で失敗。
  一時的に CMakeTools の build-before-run を無効化し、既存 backend で受入成功後、設定を復元した。
  EventQueue の変更 build は別担当が検証する。
- clean checkout 適用も追加した最終 `node --test native\obs-bridge\tests\mux-sdk-setup.test.cjs` は
  従来/core 両モード成功（17.0 秒/19.1 秒）。PowerShell 7 経由の実行では Windows PowerShell の
  `PSModulePath` を明示した。初回は継承 module path により `Get-FileHash` が解決できず失敗した。
- `pnpm exec jest --silent --config .\jest.bin-config.js --runInBand bin\obs-bridge-package.test.js`:
  24 tests 成功（ownership provenance 欠落/改変拒否を含む）。対象 JS/CJS の eslint、diff check 成功。

新規PCでの公開 source/deps/SDK 全取得・空 SDK build のフル再構築、アプリの生成 runtime 起動は
この手順追加時には未検証。deps/SDK 自体のダウンロードは本 opt-in の対象外で、既存固定入力を明示指定する。
全 build ツールを再取得して同一 DLL hash が出るという保証ではない。
ライセンス/対応ソースの提供要件は元 OBS/依存物の告知を保持し、配布前に別途確認する。
