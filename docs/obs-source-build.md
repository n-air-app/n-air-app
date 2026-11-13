# 本家 OBS ソースビルド経路の再導入ガイド

## この資料の位置付け

本家 OBS をソースから構築して N Air の bridge に接続する方法を、将来の開発用に残す参考資料です。
**現行で実行できる手順ではありません。** source-built upstream のスクリプト・CMake 構成・供給元対応は削除済みです。
`native:setup:upstream` も存在しません。この資料の追加によって実行経路を復元するものではありません。

現行の対応構成と受入状態は次のとおりです。

- 起動・テスト・配布は公式 prebuilt OBS 30.2.3 の bridge 専用。OSN／crash-handler 依存は manifest／lockfile から撤去し、旧 `postinstall` と additional の2ファイルは削除済み。型・enum はアプリ側で所有する。
- start／channel／dev は検証済み bridge launcher、test は公式 E2E stage に接続済み。前提資産は `native:setup` → `native:compile` → `compile` で準備し、`pnpm start` で公式 stage を起動する。
- 起動の検証のみは `pnpm start --check-only`、stage 更新は `pnpm start --refresh-stage`、隔離は `pnpm start --profile-path path`。`--build-directory path` は公式選択と一致させ、`--node-directory path` は対応する Windows x64 Node のディレクトリを指定する。`--windows-native` は互換用 no-op。旧 PowerShell 起動スクリプトと `native:start` は廃止済み。
- `pnpm install --frozen-lockfile` は Electron の `default_app.asar` の `EBUSY` で停止。ローカルの OSN／crash-handler ディレクトリはないが、クリーンインストール成功と撤去後の native 再ビルド／CTest／E2E／新配布物の受入は未確認。
- 既存 provenance 不整合と入力・build は保全し、receipt 書換えで回避しない。現行の厳密検証済み公式パッケージの配布許可は、開発用や再導入する構成には適用しない。
- 現行の手順：[OBS bridge の公式 prebuilt 構成と配布資産](obs-bridge-packaging.md)。
- 旧 OSN の再導入は別の [OSN 復元ガイド](obs-osn-restore.md)。本資料の source supplier 復元とは異なる。

公式経路でも SDK 用に OBS ソースを取得しますが、これは libobs/runtime 全体のソースビルド経路ではありません。
`upstream-adapter`、`NAIR_OBS_UPSTREAM`、`OBS_UPSTREAM_DEPS_DIR` などの残存名も、ソース構築 supplier が使えることを意味しません。

## 旧実装を参照する場所

削除前の参照点は N Air の commit
[`67e7e90900a4a6673ca3751a671275eeb8d78fe4`](https://github.com/n-air-app/n-air-app/commit/67e7e90900a4a6673ca3751a671275eeb8d78fe4)
です。以下はその commit 内のファイル名であり、現行 checkout のファイルへのリンクではありません。
ローカル Git 履歴でも、この commit とパスを指定して原本を参照できます。

| 歴史的なファイル                                                                                                                                          | 役割                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [scripts/obs-upstream-inputs.json](https://github.com/n-air-app/n-air-app/blob/67e7e90900a4a6673ca3751a671275eeb8d78fe4/scripts/obs-upstream-inputs.json) | OBS、依存 archive、toolchain の固定入力  |
| [scripts/setup-obs-upstream.ps1](https://github.com/n-air-app/n-air-app/blob/67e7e90900a4a6673ca3751a671275eeb8d78fe4/scripts/setup-obs-upstream.ps1)     | 入力の取得・検証とローカル preset の生成 |
| [native/obs-bridge/upstream/](https://github.com/n-air-app/n-air-app/tree/67e7e90900a4a6673ca3751a671275eeb8d78fe4/native/obs-bridge/upstream)            | 構築・配置・検証・回帰テスト             |

特に `upstream-runtime.cmake`、`prepare-upstream-build.ps1`、`headless-runtime.cmake`、
`ninja-compat.cmake`、`prune-upstream-runtime.ps1`、`install-preview-resources.ps1`、
`verify-upstream-runtime.ps1` を併せて確認してください。
同 commit の `CMakeLists.txt`、setup/selection/compile/start/test、package helper、runtime owner も接続仕様の参照対象です。
旧 RTVC 配置は `patches/deploy-mux-rtvc.ps1` の `-Upstream` 分岐を使用していました。
名前に mux を含みますが、Streamlabs mux supplier 全体を復元する必要はありません。

**整理変更全体の revert や旧ファイルの丸ごと復元は推奨しません。** 現行の共有 helper と安全性修正を活かし、必要な source supplier だけを別途設計します。

## 旧構成の固定入力

ここに示す値は旧構成の再検討用であり、現在推奨する最新バージョンではありません。
配布元の可用性・脆弱性・ライセンス・新 toolchain との互換性は再導入時に確認します。

| 項目                              | 旧固定値                                                                   |
| --------------------------------- | -------------------------------------------------------------------------- |
| OBS repository                    | `https://github.com/obsproject/obs-studio.git`                             |
| OBS tag / commit                  | `30.2.3` / `144599fbff18e348652ccadfc3ca08794a03d970`                      |
| obs-browser gitlink               | `c710222ec9d7ef9aa5d7099e9019d636e2c89f00`（上記 OBS commit の submodule） |
| obs-deps / Qt archive release     | `2024-05-08`                                                               |
| CEF                               | `5060`、archive revision `3`                                               |
| Node SDK / JSON header            | `24.22.1` / nlohmann JSON `3.10.3`（共通 setup manifest）                  |
| Visual Studio                     | VS 2026 18.x に別途インストールした v143 toolset                           |
| MSVC                              | `14.44.35207`、Hostx64/x64 と Hostx64/x86                                  |
| Windows SDK                       | `10.0.26100.0`                                                             |
| CMake / generator / configuration | `>= 4.1.0` / Ninja / `RelWithDebInfo`                                      |

旧 manifest の `generator` フィールドは `Visual Studio 18 2026` でしたが、実際の生成 preset と OBS subbuild は **Ninja** です。
旧 verifier は固定 MSVC/SDK を要求し、未検証の新しい toolset への fallback を許可していませんでした。
OBS source は固定 commit と recursive submodules を確認し、生成物や変更を含む取得元 tree を拒否していました。

依存 archive の固定値は以下です。deps/Qt の配布元は
`https://github.com/obsproject/obs-deps/releases/download/2024-05-08/`、
CEF は `https://cdn-fastly.obsproject.com/downloads/` です。

| archive                               |     bytes | SHA-256                                                            |
| ------------------------------------- | --------: | ------------------------------------------------------------------ |
| `windows-deps-2024-05-08-x64.zip`     |  56639247 | `773c87a0d173125ef2768aaca6f6de64a7d6053213cc9f7d3970a301152042d8` |
| `windows-deps-2024-05-08-x86.zip`     |  28138562 | `8f4bc6b37acbabe5434e7ebce3bbc8a213d6c265cd7b4e708cd17ca4aa334130` |
| `windows-deps-qt6-2024-05-08-x64.zip` | 226039144 | `8f459af5115ce081ae24b108712327e113893f250e14a902b1bd188b43873ed1` |
| `cef_binary_5060_windows_x64_v3.zip`  | 223806707 | `7480e9ed5688e09919db67237d130eef9a4c24df32ba2a7b8a5587de45ff8e69` |

## 旧構築フロー

以下は削除済み構成の説明であり、そのまま現在実行する手順ではありません。

1. setup が固定 source/submodules・依存 archive・toolchain を取得/検証する。setup 自体は configure/build しない。
2. 入力 `.local/obs-upstream-30.2.3-inputs` と build `native/obs-bridge/build-upstream-30.2.3-ninja` を分離し、`obs-bridge-upstream` preset を生成する。setup 成功後だけ selection を更新する。
3. bridge の configure が build-local `obs-source` を準備する。取得元 source を直接改変せず、派生 source と recipe の ownership を管理する。
4. `obs_upstream_runtime` ExternalProject が `obs-build` で OBS を configure/build する。x86 helper は別 toolchain を使用する。
5. `upstream-runtime` に OBS の `Runtime` と `Unspecified` の両 component を install する。Windows の DLL は `Unspecified` にも含まれるため、`Runtime` だけでは不足する。
6. 不要物の prune、preview 画像・ライセンスの配置、runtime 検証、固定 RTVC 資産の配置を行う。runtime DLL の配置先は `upstream-runtime/bin/64bit`。
7. その build の libobs import library/runtime に bridge を接続し、検証済み stage を作って起動・テスト・配布に使用する。

主要な OBS 設定は `ENABLE_CORE_MODULES=ON`、`ENABLE_BROWSER=ON`、
`ENABLE_UI=OFF`、`ENABLE_BROWSER_PANELS=OFF`、`ENABLE_SCRIPTING=OFF`、
`ENABLE_AJA=OFF`、`ENABLE_DECKLINK=OFF`、`ENABLE_WEBSOCKET=OFF`、`ENABLE_VST=OFF` でした。
`headless-runtime.cmake` を project include として使い、OBS version `30.2.3`、build number `1` を指定していました。
仮想カメラ GUID は `A3FCE0F5-3493-419F-958A-ABA1250EC20B` です。
これらの機能制限を現在の要件に合うか再評価し、単にすべて ON にして済ませないでください。

## 公式 prebuilt との差と未解決事項

- ソース経路は libobs/plugins/helper を自前で生成します。公式配布物と同じ OBS tag でも、バイナリ・機能・依存構成・受け入れ結果が同じとは限りません。
- 旧構成には Qt SDK がありましたが、VST は明示的に OFF でした。「Qt 入力がないため不可」ではありません。VST を再導入する場合、現在の Qt host の QApplication 所有スレッド、イベントポンプ、editor 破棄、DeferredDelete、shutdown 順序も接続・検証する必要があります。
- `obs.dll` だけでは動きません。`data/libobs`、plugin data/locales、browser/CEF helper と PAK/ICU/snapshot/locales、encoder/mux/x86 helper、必要な Qt platform plugin を含む実配置を検証します。`ffmpeg.exe` などテスト・機能に必要な付属物も明示します。
- preview inputs は固定した OSN source 由来の画像とライセンスです。browser/OSN バイナリを無検証で流用する許可ではありません。
- Spout/NDI/Motion/RTVC は追加資産です。現在の公式経路での pin・安全性 patch・license 方針を再利用する場合も、source-built libobs との ABI・実動作を別に検証します。外部 NDI runtime の扱いも引き継ぎます。
- [検証計画の履歴](nair-obs-validation-plan.md)には初期の OBS 33.0.1 検証も含まれます。ここで示す最終参照構成 30.2.3 と区別し、過去の PASS や公式 runtime の PASS を再導入版の受け入れ証拠にしないでください。

## 将来の再導入手順と接続点

まず独立した開発ブランチで、目的（本家変更の検証、更新追従など）・対象 OBS revision・必要機能を決めます。
worktree を使う場合は `CLAUDE.md` に従って、その worktree の依存関係を準備します。
新しい入力/build namespace を使い、保存済みの公式入力・build・バックアップ・receipt を上書きしないでください。
以下の接続を実装した後に、初めて新経路の実行手順を文書化します。

| 現行の接続点                                                           | 必要な対応                                                                                                    |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `native/obs-bridge/scripts/obs-bridge-setup-common.cjs` と setup entry | 共通取得処理を利用する独立した source supplier。取得/検証だけの setup と、成功時のみの selection 更新         |
| `native/obs-bridge/scripts/obs-bridge-selection.cjs`                   | supplier/version/preset/build path の明示的検証。古い selection をそのまま信頼しない                          |
| `native/obs-bridge/CMakeLists.txt` と presets                          | official-only/旧 flag 拒否を見直した独立分岐、source ExternalProject、libobs/Qt/plugin 接続                   |
| compile/test scripts と `bin/start-bridge.js`                          | supplier 別 ownership/toolchain 検証。selected build と一致する操作、verify-only 起動、失敗時の fallback 禁止 |
| `native/obs-bridge/scripts/obs-bridge-package.js` と E2E environment   | source 専用 provenance/layout/notices と同一検証に基づく staging・配布・E2E                                   |
| `app/obs/runtime-owner.ts`                                             | 現在拒否する upstream runtime に対する独立した検証。official marker に偽装しない                              |
| unit/CTest/E2E fixtures                                                | 取得・selection・stage・起動・配布・tamper 拒否の source supplier 用回帰テスト                                |

公式 prebuilt の既定動作は維持し、source supplier は明示的 opt-in にします。
OSN を復元することや OSN を既定に戻すことは、source supplier 再導入の前提ではありません。
削除ファイルだけの復元では、現在の official-only selection/package/runtime owner の検証を通りません。
旧経路へ暗黙に fallback させたり、検証を外して接続する設計にはしないでください。

### Provenance と配布の条件

- OBS commit/submodules、依存 archive の bytes/hash、toolchain、recipe/patch、取得元と派生 source の inventory を記録・検証する。
- build 成果物と staged runtime の完全 inventory/hash を照合し、別 build/supplier の DLL・plugin・helper 混入を拒否する。
- 旧 `upstream-runtime-provenance.json` の成果物 hash はその build の証拠であり、どの環境でも再現する固定バイナリ hash ではない。
- recipe/verifier が変わったら古い owner を無効として扱う。receipt の書き換えや runtime byte の修復で検証を迂回しない。
- staging の原子的置換、lease、失敗時の保存、package/E2E/起動で共通の検証を維持する。
- 依存・追加プラグイン・画像・Qt/CEF 等の notices と再配布可否を再確認する。受け入れとライセンス確認が完了するまで `licenseReview.releaseReady: false` を維持する。

### 再導入版で必要な確認

- unit：setup 失敗時の selection 保存、missing/obsolete/mismatched selection、改変・欠損・混入、stage lease と失敗時保持。
- native：transport/protocol、source/filter/scene、browser/画像/media の実フレーム・音声、encoder/録画/配信、preview/RTVC、Qt/VST と追加 plugin。
- 実機：画面・window・camera・mic/loopback、hardware encoder、実 VST editor、Spout/NDI の受信・再接続、Motion の描画。
- 配布物：実際の packaged Electron から asset inventory と runtime を検証し、開発環境の DLL/path に頼らず起動・終了できること。
- 回帰：公式 prebuilt の起動・テスト・配布と安全性検証が変わらないこと。OSN も別途再導入する場合だけその経路を追加検証する。性能と長時間運用は別途比較する。

ネイティブの個別 build/test は VS Code CMake Tools を使用できます。
再導入後に pnpm scripts を整備する場合も、setup・build・test・start の責務を分離します。
この参考資料の追加時点では、新たなソース構築・native test・配布受け入れは実施していません。
