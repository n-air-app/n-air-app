# ネイティブ依存の管理・更新

ネイティブ依存を更新するときは、この一覧から対象の定義元を確認してください。
バージョン・取得元・コミット・サイズ・SHA256 は各 manifest を正本とし、
実装やこの文書へ同じ値を転記しません。pnpm 管理の依存は、ルートまたは
`bin/package.json` と対応する lockfile で管理します。

## 定義元

| 対象                                                           | 正本                                                                                                                                       | 更新する情報                                                                                                                |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| OBS・OBS SDK・prebuilt dependencies・Qt SDK・Windows toolchain | [obs-official-inputs.json](obs-bridge/official/obs-official-inputs.json)                                                                    | source tag/commit、runtime archive、SDK archive、inventory hash、除外 module、FFmpeg DLL 名、VS/MSVC/Windows SDK/CMake 条件 |
| ビルド用 Node SDK・対応する実行 Node・nlohmann/json            | [obs-bridge-setup-inputs.json](obs-bridge/scripts/obs-bridge-setup-inputs.json)                                                            | Node の対応範囲・SDK version、JSON header の URL/サイズ/hash                                                                |
| NDI plugin                                                     | [inputs.json](obs-bridge/plugins/ndi/inputs.json)                                                                                          | source repository/revision、gitlink、module 名、コンパイル単位                                                              |
| motion-transition plugin                                       | [inputs.json](obs-bridge/plugins/motion/inputs.json)                                                                                       | source repository/revision、gitlink、module 名、コンパイル単位                                                              |
| NDI・motion の共有親 revision                                   | [stock-parent-inputs.json](obs-bridge/plugins/common/stock-parent-inputs.json)                                                            | baseline parent repository/revision                                                                                         |
| NDI・motion の build target/module                              | 各 [inputs.json](obs-bridge/plugins/ndi/inputs.json)、[motion inputs.json](obs-bridge/plugins/motion/inputs.json)                           | 各 plugin の manifest が target/module を所有。`build.cmake` は同じ plugin directory 内で build を定義                      |
| プラグイン provider の統合                                      | [deploy-registry.json](obs-bridge/plugins/deploy-registry.json)                                                                            | plugin 名と provider module の参照                                                                                            |
| Spout plugin・Spout SDK・helper・locale・license               | [inputs.json](obs-bridge/plugins/spout/inputs.json)                                                                                        | source commit、SDK path、配置先、各資産のサイズ/hash                                                                        |
| RTVC plugin/runtime・oneMKL                                    | [inputs.json](obs-bridge/plugins/rtvc/inputs.json)                                                                                         | 各 version、取得元、archive と配置ファイルの pin                                                                            |
| provider・URL 配布 DLL                                          | [deploy-registry.json](obs-bridge/plugins/deploy-registry.json)                                                                            | provider、HTTPS URL、byte 数、SHA256、OBS plugin 配置先                                                                     |
| プレビュー資産・license                                        | [obs-upstream-preview-inputs.json](obs-bridge/official/obs-upstream-preview-inputs.json)                                                    | source revision、取得元、サイズ/hash                                                                                        |
| アプリ所有の NDI/motion 修正                                   | [safety.patch.json](obs-bridge/plugins/ndi/safety.patch.json)、[stock.patch.json](obs-bridge/plugins/motion/stock.patch.json)              | 適用前の source と修正 recipe                                                                                               |

OBS の既定入力・ビルド先名、バージョン判定、toolchain 表示は
`obs-bridge/official/obs-official-config.cjs` が OBS manifest から導出します。
renderer と CMake も同じ manifest を参照します。履歴保存用の旧パスは更新対象ではありません。
起動・native compile の Node 対応判定と setup の案内文は
`obs-bridge/scripts/node-runtime-policy.cjs` が共通 manifest から導出します。

### 別の役割を持つ設定

- 通常の開発・CI 用 Node の既定値は `../.node-version`、package manager の条件は
  `../package.json` の `engines`。ネイティブ SDK の version や Electron 内蔵 Node と同一視しません。
  Node の対応範囲を変更するときは、共通 manifest と `engines` の整合も確認してください。
- Electron・ChromeDriver は `../package.json` で管理し、同じ version に揃えます。
- Qt manifest の日付版は SDK archive の識別子であり、Qt の ABI major ではありません。
- DLL 名・Qt6 link 契約・N-API の version は ABI 条件です。ライブラリの version から推測せず、
  OBS 更新時は `obs-bridge/official/`、`obs-bridge/plugins/**/*.cmake`、
  `obs-bridge/CMakeLists.txt`、
  `obs-bridge/official/obs-bridge-official.js`、`../app/obs/runtime-owner.ts` の資産・ABI 契約を確認します。
- 外部 NDI Runtime は取得・同梱しません。`obs-bridge/scripts/obs-bridge-package.js` にある
  インストール先探索と環境変数 override は、NDI plugin の source pin とは別の互換性方針です。

## 更新手順

1. 上表から対象 manifest を選び、source revision、配布 archive、SDK、license、
   個別配置ファイルの情報を一組として更新します。version 文字列だけの変更で対応済みとはしません。
2. ABI・配置構成が変わる場合は、取得/deploy 処理、CMake、アプリの runtime 契約も更新します。
   Spout・NDI・motion・RTVC は OBS と別管理ですが、新しい OBS SDK との互換性確認が必要です。
3. 新しい設定ヘルパーや recipe を追加した場合は、`obs-bridge/scripts/obs-bridge-setup-common.cjs`
   の recipe 一覧、CMake の依存、`../electron-builder/stable.config.js` の明示的な同梱対象も更新します。
4. 既存の入力・ビルド・receipt を保存したまま、新しい世代を準備します。
   manifest/recipe の変更で strict provenance が不一致になっても、旧 receipt を書き換えて通しません。
   `native:clear` は自動前提ではなく、明示的な削除操作です。
5. 実際の依存更新では `../CLAUDE.md` の手順に従い、setup → native compile と、
   native test・アプリ起動・E2E・パッケージの受入確認を区別して実施します。
   setup/compile にテストを組み込まず、開発ビルド成功を配布受入成功とは扱いません。
6. strict packaging は開発 runtime と別に準備します。厳密検証済みの公式配布 manifest は
   `licenseReview.releaseReady: true` とし、開発用 manifest は false のまま配布を禁止します。

設定の集約だけを行う変更では、固定 manifest の bytes と取得済み生成物を変更しません。
詳細な生成物・配布方針は [OBS bridge packaging](../docs/obs-bridge-packaging.md) を参照してください。
