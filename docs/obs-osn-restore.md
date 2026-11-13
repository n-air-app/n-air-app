# OSN 復元ガイド（歴史的参照・現行手順ではない）

## 目的と現行の境界

OSN（`obs-studio-node`）を将来再導入する場合に、同時に設計・復元・検証する接続点をまとめます。
現在の製品ローダー・main・配布処理は公式 prebuilt OBS 30.2.3 の bridge 専用です。
`NAIR_OBS_BACKEND=osn` や不明な値は拒否し、runtime 不足時にも OSN へフォールバックしません。
**OSN の依存追加や再インストールだけでは復元できません。** 本資料は実行可能な切替手順ではありません。

作業ツリーの `package.json`／`pnpm-lock.yaml` から OSN／crash-handler 依存を撤去し、
旧 `postinstall` と additional の2ファイルは削除済みです。型・enum はアプリ側で所有し、
start／channel／dev は bridge launcher、test は公式 E2E stage に接続済みです。現行手順は
[公式 bridge の準備・起動・配布](obs-bridge-packaging.md) を使用してください。
`pnpm install --frozen-lockfile` は Electron の `default_app.asar` の `EBUSY` で停止しました。
ローカルの OSN／crash-handler ディレクトリはありませんが、クリーンインストール成功と
撤去後の native 再ビルド／CTest／E2E／新配布物の受入は未確認です。
既存 provenance 不整合と入力・build を保全し、receipt の書換えで回避しません。
現行の厳密検証済み公式パッケージは配布可能です。開発用 runtime の配布禁止と来歴検証は維持します。

## 参照する Git 履歴

基準は [67f8b57d9cab1afcfee1a0c129230273f1c4f3f6](https://github.com/n-air-app/n-air-app/commit/67f8b57d9cab1afcfee1a0c129230273f1c4f3f6)
（2026-11-09、`開発: OBS bridgeの旧経路を削除して公式構成に整理`）です。
この commit は旧 bridge supplier を整理した一方、未指定／`osn` の旧 OSN 起動を保持していました。
今回の作業ツリーの OSN 撤去とは異なる状態です。履歴は仕様比較に使い、現在の安全性・互換性の証拠にはしません。

対象ファイルは Git の `show <commit>:<path>` や commit 指定の diff で比較します。
未コミットの作業ツリー全体を reset／checkout したり、commit 全体を機械的に revert したりしないでください。
source-built upstream の再導入は [別ガイド](obs-source-build.md) と別の基準 commit
`67e7e90900a4a6673ca3751a671275eeb8d78fe4` に基づく作業であり、OSN 復元とは独立です。

## 協調して復元する接続点

| 領域            | 履歴の参照先                                                                                                 | 再導入時に決めること                                                                                                                                                      |
| --------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 依存・lockfile  | `package.json`、`pnpm-lock.yaml`、必要に応じて `bin/package.json`／`bin/pnpm-lock.yaml`                      | OSN 0.25.56 と crash-handler 1.2.23 は当時の固定配布物。取得可能性、hash、ライセンス、脆弱性、現 Electron での互換性を再検証し、pnpm で manifest と lockfile を整合させる |
| 追加資産        | `additional/additional.json`、`additional/main.mjs`、旧 `postinstall`                                        | OSN の `obs-plugins/64bit` に oneMKL、RTVC、substream を配置していた。VVFX は下位ディレクトリ。取得・配置・所有権を OSN 専用に再設計する                                  |
| 宣言と enum     | `obs-api/obs-api.d.ts`、`app/obs/compatibility-values.ts`、各 facade／consumer／test                         | 当時の `obs-studio-node/module` 宣言と現在の app-owned contract の差分を調査する。型の import を戻すだけで runtime 一致を仮定しない                                       |
| 製品ローダー    | `app/obs/product-loader.ts`、`obs-api/index.js`                                                              | 当時は `loadLegacy` callback が未指定／`osn` で `window['require']('obs-studio-node')` を呼んだ。新しい明示選択設計とエラー境界が必要                                     |
| 初期化・終了    | `app/app.ts`、`app/services/app/app.ts`、OBS IPC health／shutdown 関連                                       | OSN の `IPC.host`／disconnect、`NodeObs.SetWorkingDirectory`、API 初期化・shutdown を復元する。bridge の main owner／child RPC と別ライフサイクルにする                   |
| 起動・開発      | `bin/start-with-auto-env.js`、`package.json`、開発サーバー起動処理                                           | 当時の start は stable／unstable の直接 Electron 起動を選択。現在の `bin/start-bridge.js` と stage lease を壊さず、start／channel／dev の明示 OSN 用接続を設計する        |
| E2E             | `bin/test-e2e.js`、`bin/e2e-environment.js`、`test/helpers`、CI                                              | 当時の OSN 用 backend 選択・環境を比較する。現在の runner は bridge のみ。OSN 用資産配置・隔離環境・検証を別に定義し、通常 test の接続も揃える                            |
| crash・ログ     | `main.js`、`main-process/bridge-crash.js`、`app/app.ts`                                                      | 旧 handler の load／init、renderer の register／unregister、終了処理、ログ／dump の所在を一体で検討する。既存の renderer 監視を無条件に巻き戻さない                       |
| 配布・main 接続 | `electron-builder/stable.config.js` と派生構成、`native/obs-bridge/scripts/obs-bridge-package.js`、`main.js` | OSN／crash-handler の現除外、bridge 必須 metadata、runtime/plugin パス、asar 外配置、afterPack と検証を OSN 用に明示設計する                                              |
| release・guard  | `bin/release/mini-release.js`、package helper／CLI、各 launcher とテスト                                     | 現在の official-only 判定と公開 gate を調べる。選択肢追加は backend ごとの独立検証として行い、単に guard を削除しない                                                     |

### 型と runtime の整合

現在の `app/obs/compatibility-contract.ts` はアプリの同期境界であり、native addon の宣言ではありません。
`compatibility-values.ts` と `obs-api` から公開する enum、factory、source／filter／scene／video／audio の
戻り値・nullability・イベント・参照所有権を OSN 実装と比較します。
font selector、property manager、source filter、deinterlace menu、scene node、facade の import／mock、
宣言・module.js を読む互換性テストも対象です。単なるコメントの OSN 言及と実依存は区別します。
bridge の private handle/session や異なる backend の factory／enum／オブジェクトを混用しないでください。
メイン・子ウィンドウで一貫した backend を選択し、backend の二重起動や別 backend への暗黙再試行を禁止します。

### 資産と provenance の分離

旧 additional downloader は URL の MD5 を cache 名に使い、コピーを size／mtime で判断していました。
これは資産内容の SHA256 検証や現在の provenance と同等ではなく、そのまま安全な取得手順として復活させません。
復元時には archive／各ファイルの hash、ライセンス、配置 inventory、所有権、失敗時の処理を定義します。

現行 RTVC は `native/obs-bridge/scripts/acquire-obs-official-assets.cjs` と固定入力 manifest による独立取得です。
Spout helper は固定 SDK、locale は固定 plugin source 由来です。OSN 再導入を理由に
公式 bridge の資産を OSN の node_modules から取得したり、OSN を公式 receipt で承認したりしないでください。
公式 runtime の `runtime/bin/64bit` と OSN の旧 plugin 配置は別 inventory として扱います。
外部 NDI runtime の扱いも backend ごとに再確認します。
必須の自前 key／color addon `nair_windows.node` と WPF／JS の font・file metadata 実装は、
OSN 復元だけを理由に巻き戻す必要はありません。旧 `color-picker`／`node-libuiohook` を fallback として復活させません。
両依存は `package.json`／`pnpm-lock.yaml` から撤去済みです。`pnpm install` は lockfile を
更新しましたが、Electron の `default_app.asar` の `EBUSY` で停止しており、実際の依存
インストール完了は未確認です。manifest／lockfile の撤去は実装済みですが、必須構成の
native 再ビルド／CTest／E2E／新配布物の受入を証明しません。

## 作業の進め方と受入条件

1. 専用 branch／worktree で検討し、元の dirty tree を保持する。worktree は依存を共有しないので
   `CLAUDE.md` に従いルートと bin の依存を直ちに準備する。bin の独立 lockfile 更新には
   `--ignore-workspace` を使用し、両 manifest の pnpm version を揃える。
2. backend の未指定値・明示選択・エラー動作を仕様化する。公式 bridge を既定として維持するのか、
   別の変更として既定値を変更するのかを分離する。OSN 復元と自動 fallback は同義ではない。
3. 上表の型・起動・初期化・資産・配布・guard を一貫して実装し、OSN 不在・不正な backend 値・
   壊れた資産・選択違い・終了失敗・子ウィンドウ経路も検証する。公式経路の検証を弱めない。
4. 保存データを保全し、隔離 profile で実機検証する。移行済み Cookie DB の downgrade は対応しない。
   入力・build 全体と inventory/hash を保全し、recipe／verifier 変更後は fresh setup する。
   所有権 receipt の書換えや runtime bytes の修繕で検証を迂回しない。
5. 現 Electron での addon load に加え、main／child、source・filter・scene 復元、preview、音声、
   配信・録画・Replay、停止・再開、shutdown、crash handling、長時間運用を検証する。
   対象 backend の unit／E2E と公式 bridge の native／E2E 回帰は別々に記録する。
6. 新しい配布物の inventory で backend・DLL・plugin・notices と asar 内外を確認し、
   インストール／起動／更新を人間が検証する。旧 `dist` や過去の PASS を新構成の受入に流用しない。
7. backend ごとのライセンス・対応ソース・再配布物をレビューする。
   `licenseReview.releaseReady: false` と公開・社内配布／release gate は受入まで維持する。
   local package の生成や依存インストールの成功は公開承認ではない。

backend dump・raw log・Cookie backup は認証情報を含み得ます。外部へ upload／共有せず、
調査後または再ログイン後に不要になったものを削除してください。UAC のある installer 検証は人間が実行します。
