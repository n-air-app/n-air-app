# 固定 Windows mux SDK の明示 opt-in 構築

通常ビルド・配布 SDK・OSN runtime は変更しない。`OBS_ENABLE_MUX_SDK` の既定値は `OFF`。
`ON` の bridge 構築だけが、固定 source の検証・mux patch 適用・libobs ビルド・**別 directory** への runtime 生成を行う。
手動の `obs.dll` 交換は不要。旧 `video-sdk-source` の実験 patch は使用しない。

## 固定入力

`mux-sdk-inputs.json` が tag `30.2.4sl41`、commit
`a14a0c90dd99ddc25d3079362bc18f2282560518`、pipe 原典/修正版、baseline DLL の SHA256 を保持する。
修正版 DLL の reference hash は既存 MSVC 14.44 / x64 / RelWithDebInfo で得た値であり、
別 compiler/linker のバイト一致は要求しない。生成物の実 hash は provenance に記録する。

必要物:

- Windows x64、Git、Windows PowerShell、CMake >=3.24、Ninja、MSVC/Windows SDK。
- 固定 SDK の `include` と `lib`（`obs.lib`、`w32-pthreads.lib`）。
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
許容変更は mux patch と `libobs-only.cmake` の root wrapper のみ。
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
構成時に source を検証/準備し、build 時にも再検証する。

1. CMake Tools で configure。`ListBuildTargets_CMakeTools` で対象列挙。
2. `Build_CMakeTools({buildTargets:["obs_mux_sdk"]})` で libobs + runtime のみ構築。
   bridge 全体は `obs_backend` 構築にも依存関係があり、自動実行される。
3. `Build_CMakeTools({buildTargets:["obs_backend","obs_bridge","mux-pipe-baseline","mux-pipe-patched"]})`。
4. `ListTests_CMakeTools` 後、`RunCtest_CMakeTools` で `mux-sdk-setup` と4件の `mux-pipe-*`、
   次に `outputs-libobs` 等を実行。

terminal の cmake build/CTest は使わない。SDK は既存の header/import library と ABI を維持し、
変更 binary は `libobs/obs.dll` のみ。install step は baseline 全体を生成先へコピーし、その DLL だけを
構築物で置換する。baseline と他 plugin/helper のビルド/置換は行わない。
実行中の **生成 runtime** を使う bridge/helper も停止してから再構築すること。
コピー失敗時は build 失敗となる。生成先は検証専用 directory を使い、配布先やprofileと共用しない。

生成先の `mux-sdk-provenance.json` に tag/commit、baseline/build DLL、patch/wrapper/helper の hash を保存する。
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

新規PCでの公開 source/deps/SDK 全取得・空 SDK build のフル再構築、アプリの生成 runtime 起動は
この手順追加時には未検証。deps/SDK 自体のダウンロードは本 opt-in の対象外で、既存固定入力を明示指定する。
全 build ツールを再取得して同一 DLL hash が出るという保証ではない。
ライセンス/対応ソースの提供要件は元 OBS/依存物の告知を保持し、配布前に別途確認する。
