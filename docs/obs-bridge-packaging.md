# OBS bridge の公式 prebuilt 構成と配布資産

この文書は構成・資産検証・配布条件の正本です。日常の操作は
[開発手順](development.md#ビルド起動検証の手順)、未検証事項は
[検証計画](nair-obs-validation-plan.md#現在の受入残件とテストの限界) を参照してください。
日付付き受入・調査節は当時の証跡です。古い供給元・パス・配布可否を現行手順として使わないでください。

## 最新の限定受入（2026-11-18）

`n-air_development` マージ後、root/bin の frozen-lockfile install、型検査、
app 全142 suite／2229件、bin 全10 suite／461件＋統合17件、native 全41件が成功しました。
`pnpm test` は E2E/API 58件成功・1件skip・1件todo、失敗0でした。
custom streaming test も接続情報不足で実配信せず戻っているため、外部配信の受入ではありません。
source-facade のfixtureは元のモジュール位置でmanifestを解決するよう修正し、
N Voice／stage復旧fixtureは子processのcloseまで待ってcleanupするよう修正しています。

新しい入力先でoffline setup／strict buildを実施し、1881資産と `releaseReady: true` を検証。
マージ後の `compile:production` と unsigned NSIS生成が成功しました。
出力先は `.local/package-verified-20261118`（既存 `dist` は変更しません）。
同梱bridgeのhash検証と、unpacked配布exeの隔離起動、main／child window、24ソース種別、
driver強制終了前のmain正常終了を確認しました。隔離profile／生ログは削除済みです。
installerのインストール／UAC、実配信、hosted CI、既定Node 24、長時間・全機能受入は未確認です。

設定保存は全suiteと単独5回の再実行で成功しましたが、以前のWindows error 1175の原因は
未確定です。setup／development runtime初回コピーのrename EPERMも記録を維持します。
後者は完成したstageを検査後にrenameして再開できました。receiptの変更はしていません。
以下の過去の未確認・EBUSY記録は当時の状態であり、この限定受入とは区別してください。

## 現行の対応構成

通常の起動・テスト・配布は公式 bridge 専用です。作業ツリーの `package.json`／`pnpm-lock.yaml` から
`obs-studio-node`／`crash-handler` 依存を撤去し、旧 `postinstall` と
`additional/additional.json`／`additional/main.mjs` は削除済みです。型・enum はアプリ側で所有します。
start／stable／unstable／dev は `bin/start-bridge.js`、test／`native:test:e2e` は
`bin/test-e2e.js` の検証済み公式 stage に接続済みです。前提資産は
`native:setup` → `native:compile` → `compile` で準備し、`pnpm start` で同じ公式 stage を起動します。
`NAIR_OBS_BACKEND=osn` は拒否され、再インストールだけでは起動できません。
bridge の供給元は公式 prebuilt OBS 30.2.3 のみです。
Streamlabs portable／mux／full SDK と source-built upstream は削除済みです。
ソース経路を将来再導入するための参考資料は [本家 OBS ソースビルド経路の再導入ガイド](obs-source-build.md) にあります（現行で実行できる手順ではありません）。
旧 OSN の型・実行・資産を一体として再導入する歴史的参照は [OSN 復元ガイド](obs-osn-restore.md) にあります。
`native:setup` は公式入力を準備・選択する唯一の入口です。
ローカルビルドを使う場合、選択なし／旧 `current`・`streamlabs`・`upstream` 選択は setup 成功が必要です。
compile/start/test/E2E/配布に旧 supplier や OSN への暗黙の fallback はありません。

キー監視とデスクトップ採色は自前の `nair_windows.node` を全起動モードで必須とし、main／renderer は
この addon だけを使用します。通常 stage・配布・E2E の manifest に addon を含め、hash 検証済み
配置先の絶対パスを `NAIR_WINDOWS_ADDON` に設定します。継承値・旧パッケージ・build 直下へ戻りません。
`--windows-native` は互換用 no-op です。
`color-picker`／`node-libuiohook` は `package.json`／`pnpm-lock.yaml` から撤去済みです。
旧 `crash-handler` は撤去済みです。2026-11-18 の root/bin frozen-lockfile install は成功しています。
以前の `default_app.asar` の `EBUSY` は履歴であり、新規PCのクリーン導入は未確認です。

厳密検証済みの公式配布 manifest は `licenseReview.releaseReady: true` とし、公開・社内配布設定と
release script を利用できます。開発用 runtime は配布不可で、来歴・全資産の検証は維持します。
**撤去の実装済み状態、限定受入、クリーン導入・全機能受入は区別します。**
native全41件、E2E/API、新ローカル配布物の限定受入は冒頭の2026-11-18の結果を参照してください。
配布用の既存 provenance 不整合は保持し、配布の再準備時は入力・build 全体を保全して fresh setup します。
receipt の書換えや runtime バイトの修復で検証を迂回しないでください。
過去のopt-inや旧構成の成功を、現行構成の検証結果へ流用しません。
第三者VST editorの実動作は未検証です。既存 `dist` と冒頭の新ローカル配布物は別の成果物です。

## 実行時の構成と互換層

```text
Electron main（配布環境設定・renderer監視・ダンプ保存先準備）
  ├─ main renderer / アプリサービス / obs/api
  │    └─ app-owned facade / BridgeSession
  │         └─ obs_bridge.node（同期要求・イベント・切断）
  │              └─ obs_backend.exe（別プロセス）
  │                   └─ 公式 libobs / stock plugins / N Air plugins / Qt VST host
  └─ child renderer ── reference/service RPC ── main rendererの所有オブジェクト

nair_windows.node：Electron側のホットキー・デスクトップ採色（OBSとは独立）
```

主windowがbackendを所有します。child windowが独立したlibobsを起動する構成ではありません。
`obs_bridge.node` は通信専用で、Electronにlibobsをロードしません。
別プロセス境界はクラッシュ隔離と所有プロセスの終了制御のために維持します。
`CompatibilityHost`、facade、アプリ所有の型・enumは、既存サービスの同期API・保存ID・
参照寿命・通知をbridgeへ接続する現役の層です。OSNという名前だけを根拠に削除しません。
出力の停止通知は libobs の停止コードを使用します。成功コードのときはプラグインに残った
過去のエラーを通知せず、実際の出力エラーでは認証情報を含み得る詳細をアプリに渡しません。

backend切断時はsessionを閉じ、handleと予約callbackを失効し、後続操作をエラーにします。
自動backend再起動、シーン復元、操作再送、録画・配信再開は実装していません。
Electronへのクラッシュ波及を防ぐことと、ユーザーへの通知からアプリ終了までの受入は別です。
後者の製品UI経路は未検証です。hard failureでは録画finalizeも保証しません。
詳細は [イベント配送故障](obs-bridge-event-failure.md) と
[クラッシュ監視](#bridge-のクラッシュ監視とローカルダンプ) を参照してください。

## 開発用 setup・compile

`native:setup` は取得と構成準備、`native:compile` はビルドと開発用配置を行います。
どちらもテストは実行しません。準備済みの Node 入力は固定 manifest・保存済み入力／build owner・
toolchain の整合で再利用し、スクリプト変更だけで clear や再取得を要求しません。

compile は `<build>/development-runtime` を初回だけ `official-runtime` からコピーし、
以後はビルドした Spout／NDI／motion DLLと、リポジトリ管理のlocale・ソース・licenseの変更分を配置します。
開発構成（`OBS_BRIDGE_DEVELOPMENT=ON`、既定）は全外部入力の走査や strict provenance 更新を行いません。
元の `official-runtime` と receipt は保持します。
開発 stage の manifest は `development: true` と `licenseReview.releaseReady: false` を持ち、
stage 更新は変更資産だけをコピーし、起動時に配置済み資産を hash 検証します。
配布用 API はこの manifest を拒否します。

共用 ZIP を使わずローカルのビルド成果物を直接パッケージにする場合（CI など）は、`OBS_BRIDGE_DEVELOPMENT=OFF` の構成で厳密な検証・runtime 記録を行います。
現在の recipe と一致しない取得物は配布検証で拒否されます。開発ビルドの成功は配布受入ではありません。
strict構成はsetupで生成したpresetをCMake Toolsでconfigure/buildし、キャッシュ変数を
`OBS_BRIDGE_DEVELOPMENT=OFF` にします。配布前には `compile:production` も別途必要です。
直接パッケージにする場合は、そのビルドディレクトリを `NAIR_OBS_BRIDGE_BUILD` に指定します。通常の `native:compile` の成果物は、下記の `native:upload` 経由でパッケージに使えます。
同じbuild先を再び開発用に使うと構成が変わります。既に生成した配布物の検証とbuild先の状態を混同しないでください。

### ビルド済み ZIP の取得と共有

通常の開発起動とローカル・公開・社内パッケージは、同じ配布検証済み ZIP を使用できます。`native:upload` は通常の `native:compile` のバイナリを再利用するので、ZIP を作るための strict ビルドは不要です。取得・アップロード手順は[OBS Bridge のビルド済み ZIP ガイド](obs-bridge-prebuilt.md)を参照してください。

## N Air 配置時の不要資産除外

公式 archive／inputs／build runtime は完全 inventory と provenance の検証を維持し、削除・receipt の
書換えはしません。`native/obs-bridge/scripts/obs-bridge-package.js` は検証成功後の配置一覧だけから次を除外します。
この一覧は開発 stage・E2E stage・electron-builder の配布で共通です。

- `bin/64bit/obs64.exe`（OBS Studio 本体。N Air は `obs_backend.exe` を起動）
- `bin/`・`data/`・`obs-plugins/` 配下の `*.pdb`（デバッグシンボル。解析用原本は inputs/build に保持）
- `data/obs-studio/{images,locale,themes}/` と `data/obs-studio/locale.ini`（OBS 本体専用 UI）

配置する subset から package manifest を生成し、配置先の全 hash・欠落・余分なファイルの検査は
維持します。ライセンス・authors・告知は除外しません。Qt と VST、frontend API（browser の依存）、
browser subprocess、GPU probe、capture helpers、mux、FFmpeg DLL/CLI、plugin data は残します。
スクリプト用 DLL など依存関係が未確認の資産は、この削減では除外しません。
既存 stage／`dist` から手動削除せず、通常の stage 更新／再包装で反映します。
この除外の unit 回帰検証と、除外後の実機起動・録画・VST・新配布物の受入は区別します。

## 公式 VST 2.x と Qt ホスト（限定ネイティブ受入済み）

公式 ZIP の `obs-vst.dll` を除外せず、公式構成の backend に実際の
`QApplication` を追加します。固定 OBS buildspec に一致する
`windows-deps-qt6-2024-05-08-x64.zip`（Qt 6.6.3）の SDK を、公式入力の
独立した `qt6` component として取得・全 inventory／archive origin 検証します。
SDK は headers/import libraries のみ使用し、実行する Core／Gui／Widgets と
`platforms/qwindows.dll` は公式 OBS ZIP の原本を保持します。
Core／Gui／Widgets は署名だけの差を許す全 PE 比較で SDK との対応を検証し、
Qt license inventory を `licenses/qt6` に追加します。
VST DLL／locale／Qt DLL／platform DLL のサイズと SHA256 は公式 provenance と
起動検証の必須項目です。`vstHost` は必要なホスト構成を示す印であり、
ネイティブビルドの成功や第三者 VST の互換性を証明しません。

RPC と plugin 更新は QApplication の所有スレッドで実行し、匿名 pipe の
アイドル／部分 header／部分 body 待機中にも Qt イベントを処理します。
終了は OBS destruction task を待ち、Qt の close/deleteLater を処理してから
OBS module／audio を破棄します。Qt ホストを持たない旧source-built upstreamの
bridge構成は削除済みです。旧 OSN の実行分岐は現行の対応経路ではありません。

**編集画面の独自制限はありません。** 開く／閉じるボタンと自動表示設定は
stock plugin のプロパティに従い、環境変数による opt-in は不要です。
保存済みの自動表示 true も作成・更新時に拒否しません。
stock plugin の resize callback は呼び出し元スレッドで QWidget を触るため、
任意の第三者 plugin の editor/thread 安全性は保証しません。

Streamlabs `sl-vst` の v3 chunks（`chunk_data_v3` など）は stock の
`chunk_data`／`chunk_hash` と同じ形式とみなしません。自動変換・上書きはせず、
旧値を保持します。stock が旧状態を復元できる保証はありません。
第三者 DLL は配布せず、利用者が選択した互換 VST 2.x を読み込みます。

追加 CTest は `vst-official-runtime`（実 backend の filter.create、空パス、
自動表示設定の作成・更新、開く RPC、旧値保持、選択解除／終了）、`vst-official-dsp`（実 module と
自作 VST の quarter-gain PCM・open/process/close・所有スレッド）、
`qt-official-protocol`（実 Qt timer／DeferredDelete と部分フレーム）です。
fixture は固定原典の GPL VeSTige ABI を include するテスト専用 DLL であり、
production runtime/package へコピーしません。インストール済み外部 VST を
テストで選択しません。2026-11-06 に親セッションの CMake Tools で公式 build が
成功し、上記3件と既存 NDI／motion／missing／Spout／RTVC、audio／source／layout／
transport／crash の focused CTest が合計13件合格しました。
DSP fixture の初回クラッシュは、欠けていた destroy callback と実 D3D11 初期化を
テスト側で修正し、quarter-gain samples、close 回数、所有スレッドの counters を
確認しました。これは自作 ABI fixture と限定された Qt protocol の受入であり、
第三者 VST、編集画面、任意スレッドからの resize、全終了経路の互換性を保証しません。

今回の pin／verifier 変更で旧 setup owner と compiled origin は無効になります。
**setup 前に `.local/obs-official-30.2.3-inputs` と
`native/obs-bridge/build-official-30.2.3-ninja` の全ツリーを inventory／hash 付きで
保全し、元の所有パスを空けてから新規準備してください。** 旧 receipt の書換えや
runtime の自動修復は禁止です。既存の whole-build backups も残します。
今回の新規準備と上記 build／CTest に先立つ input／build／旧 dist inventory は
`.local/official-preservation-pre-vst-20261106-180518-695` に保全されています。
以前のパッケージ受入は VST 対応版の受入ではありません。VST 対応版を再生成する際は、
runtime-owner の変更を含む `pnpm run compile:production` を先に実行し、実 ASAR の
helper／manifest 全 hash／VST・Qt・qwindows 同梱／fixture 除外を改めて検証します。
パッケージに対する Node 受入は `vst-runtime.test.cjs` と NDI／motion／missing／Spout
のみを隔離プロファイルで実行し、自作 fixture は build の絶対パスから読み込みます
（配布しません）。native build／CTest の再実行や install は必要ありません。
第三者 VST の互換性は未検証です。公式配布 manifest の配布許可は、この実動作受入を証明しません。

### VST 対応版のローカル実パッケージ受入（2026-11-06）

runtime-owner の変更を含む `pnpm run compile:production` が成功後、公式 build の
絶対パスと `NAIR_OBS_BACKEND=bridge` を指定して
`pnpm run package:local --config.npmRebuild=false` で署名なし配布物を再生成しました。
環境変数は保存／復元し、DEPS／RUNTIME／SDK_SOURCE／署名 subject の継承値は
パッケージ処理中だけ除外しました。対象 dist exe の起動中プロセスがないことを
確認し、kill／native build／CTest／install／UAC は実行していません。

- 実 Electron 44.7.2（Node 24.21.0）の Node モードで ASAR 内 helper と metadata を
  ロードし、manifest SHA256、全2164資産の hash と完全 inventory、公式 supplier、
  runtime/backend の実パス、外部 NDI 6 Runtime の既定選択を検証しました。
- `obs-vst.dll`／locale、Qt Core／Gui／Widgets、`platforms/qwindows.dll` と Qt licenses
  の同梱を確認しました。テスト fixture と `Processing.NDI.Lib.x64.dll` は
  `win-unpacked` の全ファイルにも含まれません。
- 実パッケージの addon/backend/runtime に対する Node tests は VST／NDI／motion／
  missing／Spout の全5件合格、失敗・skip は0件でした。VST は自作 fixture の絶対
  build パスだけを選択し、当時の editor の既定拒否、旧 v3 値保持、save、選択解除、
  loaded effect を残した backend 終了を確認しました。fixture は配布しません。
- 一時プロファイルのみを使い、第三者 VST、実 sender、streaming／capture は
  選択・実行していません。NDI／motion／Spout の検証範囲は下記の旧受入と同じです。

これは第三者 plugin/editor の互換性、実映像・アニメーション、インストール後起動の
受入ではありません。2026-11-09 に編集画面の独自制限を撤去しました。
上記パッケージ受入は撤去前の結果です。旧 v3 状態は移行せず保持し、
`licenseReview.releaseReady: false` を維持します。

制限撤去後の backend ビルドは成功しました。関連ユニットテスト158件も合格しています。
撤去後の CTest 再実行は configure 時の `derived source owner mismatch` により
開始前に停止しています。所有者 receipt を書き換えて回避していません。
撤去後の実 editor 動作と配布物は未検証で、`dist` は撤去前の版のままです。

## NDI / motion plugins（公式 SDK 独立ビルド）

### Motion のリポジトリ内管理（2026-11-18）

Motion は [本家 CatxFish/motion-effect](https://github.com/CatxFish/motion-effect) の
固定 revision を基に、transition と必要な補間 helper、locale、license のみを
[plugins/motion/source/](../native/obs-bridge/plugins/motion/source/) に取り込みます。
出典・取り込み範囲・互換変更は [Motion README](../native/obs-bridge/plugins/motion/README.md)、
固定 revision は [inputs.json](../native/obs-bridge/plugins/motion/inputs.json) が正本です。
保存 ID `motion_transition`、Bezier 設定・既定値、生成時の設定反映を維持し、
公式 OBS SDK の公開 API でリポジトリ内ソースを直接ビルドします。
motion-filter と filter 用 hotkey/helper は取り込みません。
Motion は Streamlabs 親 gitlink に依存せず、外部 checkout・置換パッチ・派生ソースを生成しません。
Spout・NDI の移行については次節を参照してください。

Motion 本体・locale・license の inventory を plugin provenance に含め、配布物にも
コンパイル対象ソースと license を保持します。旧 Motion checkout・派生ソース・receipt は
保存してビルド対象から外します。既存 strict runtime は変更後の recipe/source と不一致に
なるため、配布検証を通すための receipt 書換えは行いません。
新しい strict runtime/package の受入と開発ビルドの受入は区別します。

今回の開発受入では `pnpm run native:compile` が成功し、
`pnpm run native:test --test-regex=motion` の2 CTest と
`pnpm run native:test --test-regex=outputs-transition-libobs` が合格しました。
Motion は25回の lifecycle と保存設定付き生成、合成色の共有ソースの実描画を検証します。
実描画は開始・終了位置、矩形幅、40フレーム以上の中間位置、保存済み Bezier 値の
非線形補間を録画画素で確認します。デスクトップ・カメラ・マイクは取得しません。
開発 CTest は CMake が明示した開発モードで strict provenance の1 subtest を skip し、
strict/package での provenance 検証は従来どおり必須です。
既存シーンを使ったアプリ操作、長時間運用、新しい strict package は未検証です。

### Spout / NDI のリポジトリ内管理と開発受入

Spout 入力は Off-World-Live、NDI は DistroAV の固定 upstream ソースを取り込みます。
出典・取り込み範囲・互換変更は [Spout README](../native/obs-bridge/plugins/spout/README.md) と
[NDI README](../native/obs-bridge/plugins/ndi/README.md)、pin は各 `inputs.json` が正本です。
Motion を含む3本体は Streamlabs 親 checkout/gitlink をビルド入力にしません。
旧親 manifest の必須読込、取得・gitlink 検証、provenance と配布 notices の参照も撤去しました。
plugin origin は schema 3 とし、各 provider の source inventory と recipe を検証します。
旧 provenance は現在の origin と一致しないため strict 検証では拒否されます。
既存入力・checkout・receipt の内容を書き換えて移行することはありません。
プレビュー PNG 3点と OSN/Roboto license はリポジトリ内
[preview-resources](../native/obs-bridge/official/preview-resources/) に保持します。
setup は固定サイズ/hash を検証してローカルコピーし、外部 URL から取得しません。
manifest の URL は出典記録として残し、既存キャッシュと component receipt は変更しません。
Spout2 SDK は独立した `spout-sdk` checkout/receipt で取得し、NDI Runtime は外部のままです。
NDI は Qt/frontend を使わない入口に置き換え、安全性修正を直接ソースへ保持します。
保存 ID・設定互換を維持し、旧 checkout・派生ソース・receipt は書き換えません。
開発 build では DLL とリポジトリ内 locale/source/license の変更を配置します。
初期 runtime にあった不要ファイルの除去や、新しい strict 配布物の受入とは区別します。

実行済みの検証:

- `pnpm run native:compile`、`pnpm run compile`: 成功。
- `pnpm run native:test --test-regex=plugins-official`: 5/5 合格。
  Spout は透明/不透明描画・切断・再接続、NDI は映像と stereo PCM の実受信を確認。
- `pnpm run native:test --test-regex=motion`: 2/2 合格。
- `pnpm run native:test --test-regex=outputs-transition-libobs`: 1/1 合格。
- `node --test native\obs-bridge\tests\portable-setup.test.cjs`: 移行時214件合格。
  独立 SDK の unsafe metadata guard 追加後の focused `--test-name-pattern='rejects unsafe'`: 3件合格。
- 明示許可したカメラの6.133秒録画を全デコードし、非黒画素率約0.699と映像変化を確認。
  録画・生ログは検証 fixture の終了処理で削除。
- `plugins_media_test.exe <runtime> spout-camera <authorized-device-id>`:
  実カメラ640x480を32x32へ縮小し、ローカル共有テクスチャ経由の受信RGBを
  120フレーム、各 channel の誤差2以下で照合。非黒・時間変化と正常破棄を確認。
  この明示指定モードは通常の CTest に登録せず、画像・録画を保存しません。
- 一時プロファイルで N Air を起動し、NDI/Spout のソース候補、画面キャプチャの
  追加・設定画面・正常終了を操作。デスクトップ音声とマイクはミュートし、配信しません。

UI preview の見た目と実デスクトップ画素は未検証です。カメラの Spout 検証は
同一マシン内の fixture sender であり、外部アプリ/CUSTOMCAST/別GPU の受入ではありません。
NDI output/filter 実送出、長時間運用、保存シーンの再起動、新しい strict package は未検証です。

以下は移行前の構成・受入記録です。現在の3本体はいずれも Streamlabs 親検証を使いません。

`plugins/common/stock-parent-inputs.json` は Streamlabs の固定親 revision
`a14a0c90dd99ddc25d3079362bc18f2282560518` を定義します。NDI と motion は
それぞれのディレクトリに入力 manifest・実装 module・CMake build 定義を持ち、
個別に source revision、gitlink、build unit、資産と生成 DLL の検証を担当します。
共通の source checkout／deployment plan／CMake helper は `plugins/common/` に置きます。
`plugins/deploy-registry.json` は plugin 名と provider module だけを統合側へ登録します。
target/module は各 plugin の `inputs.json`、build recipe は同じ provider directory の
`build.cmake` が所有し、`plugins/plugins-build.cmake` が規約に従って解決して
生成 DLL を共通の staging に集約します。統合 registry に plugin 固有の build 情報を複製しません。
各providerは共通の `prepare` 契約で配置計画と保護先を返し、統合側はallowlistのproviderを
順に呼び出して衝突検査・コピーを行います。新規プラグインはprovider directoryとallowlistの
登録で追加でき、統合JavaScriptにプラグイン名別の分岐を追加しません。

各 source manifest は次の固定 revision を検証します。
取得済みsource receiptは `name`・repository・revision・gitlinkと実ファイルinventoryを拘束し、
`schema`・`target`などのbuild設定はcheckout identityから分離します。これらのbuild設定が変わっても、
source pinと実ファイルinventoryが一致する入力は再取得せずに検証できます。

- `streamlabs/obs-ndi`: `cb4d3776f81f58a99fc327f56261e2813b2ee902`
- `streamlabs/motion-effect`: `5e83933a2454ed74b601c03575f5edc2e9938f10`

取得済み checkout は変更しません。motion の private `obs-scene.h` include と
`user_visible` 直接比較だけを、公開 `obs_sceneitem_visible()` に置き換えます。
適用結果は所有者 receipt を持つ build 内 `official-plugin-sources/motion` に限定します。
NDI は固定5 translation units と `lib/ndi` headers を使用し、公式
`w32-pthreads.dll` の export から既存 `New-ImportLibrary` で生成した import library、
stock libobs、shell32 をリンクします。OSN の互換性不明な plugin DLL はコピーしません。

`plugins-provenance.json` はソース／親／SDK／派生ソースの全 inventory、
plugin 別 manifest・実装・build recipe／patch／検証 helper の SHA256、公式 OBS、
pthread、toolchain を拘束します。
Node が receipt 全体を JSON 化し、PS5 のネストした配列の再シリアライズを避けます。
data/locales、license ファイル、NDI SDK headers の埋込 notices を保全します。
通常の deploy/package は2 DLL のビルド元と配置先の hash 一致を要求します。
検証は失われた派生ソースを作り直さず、改ざんを自動修復しません。

セットアップは検証済み旧 runtime を2度確認してから準備済み stage と交換し、
旧 tree を `official-runtime.before-plugins-backup` に残します。異常 stage／既存 backup は
停止条件です。準備後は親セッションが CMake Tools で configure/build/CTest を実行してください。
この追加作業ではネイティブビルド／CTest を実行していません。

**NDI Runtime は外部依存です。** `Processing.NDI.Lib.x64.dll` は stage/package へ
コピーしません。`NDI_RUNTIME_DIR_V5` は DLL ではなくディレクトリを指定してください。
公式 bridge 起動時と専用テストは、明示値がない場合だけ、既知の
`Program Files/NDI/NDI 6 Runtime/v6` を利用します。ユーザー指定は上書きしません。
固定 loader が要求する `NDIlib_v5_load` を備えた互換 runtime が必要です。

専用 CTest は `plugins-official-ndi`、`plugins-official-motion`、
`plugins-official-missing` です。インストール済み NDI は skip せず登録と空 sender の
生成／更新／解放を要求し、欠如時は未登録を検証します。motion は登録、既定値、
生成／更新／解放を検証します。sender/output を生成せず、画面／カメラ受信しません。
モジュール初期化による NDI discovery は固定上流の挙動です。
実映像受信、送出、motion の実アニメーションは未検証であり、
公式パッケージの配布許可とは別に動作受入が必要です。

### 今後のプラグイン上流化方針（2026-11-12）

当面は、固定 Streamlabs ソースに互換・安全性修正を適用し、公式 OBS 30.2.3
向けに再ビルドする現行構成を維持します。先に現行構成の安定性検証を追加し、
供給元の変更とは分離します。公式 prebuilt OBS の選択やアプリ側の保存形式は変えません。

将来は固定した本家ソースを基に、必要な互換処理だけを管理する方針です。
候補の比較は完了していますが、候補のビルド・実動作受入はまだ行っていません。

- Motion: 現在の Motion の本家 revision
  `567c8a229babf82adaf4067a78a55a3155a854f2` を候補とし、
  `motion_transition` ID、既存設定・既定値、公開 OBS API への適合を維持します。
- Spout: Off-World-Live `obs-spout2-plugin` v1.8 revision
  `3eb5e3d1e39363f40389f3697dc5605c7059f971` を候補とし、OBS 本体の画面に
  依存しない受信専用 module entry、保存設定・既定値、graphics thread 上の破棄を維持します。
- NDI: OBS-NDI 4.14.1 revision `120d4214039d28f8a2e013a74cc7064106b0a6b7`
  を互換性重視の候補とし、必要なソースと headless adaptation を管理します。
  source/filter/output ID、CUSTOMCAST の検出契約、設定互換を維持し、
  現在の thread／所有権／メモリ管理の安全性修正も再評価・維持します。

必要な改変ソースをこのリポジトリで管理する場合は、出典・固定 revision・license と
上流との差分を明示します。取得元や recipe の変更は新しい正規の provenance として
検証し、既存の inputs/build を保持します。既存 receipt の書換えで検証を回避しません。
Motion → Spout → NDI の順に独立して受け入れます。現在の配布許可を将来の供給元変更の受入へ流用しません。

別案の「未改変 Streamlabs 配布 DLL をそのまま使用」は、手元の3アーカイブから
採取した8 DLL で Windows loader による検証を行いました。公式 OBS 30.2.3 の
隔離コピーに対して、すべて error 127（指定されたプロシージャが見つからない）で失敗しました。
OSN 0.25.56 の Motion／NDI、0.26.28 の Motion／NDI／Spout は、公式 `obs.dll` にない
`handle_aborts` を参照します。0.25.56 の Spout は公式 frontend にない
`obs_frontend_get_user_config` を参照します。旧0.24.38名のアーカイブの Motion／Spout
も `handle_aborts` が不足しますが、その内部版・取得元は未確定です。
0.26.28 は libobs 31.1.2sl19 向けであり、30系との同等性を前提にしません。
これらの配布物の直接流用は不可ですが、全 Streamlabs 配布版への一般化はしません。
module 初期化・実映像試験には進んでおらず、製品 stage と receipt は変更していません。

現行構成の追加試験では、Motion の生成・設定変更・解放、NDI の空入力の
生成・rename・設定変更・解放、Spout の存在しない sender 指定での
生成・設定変更・解放を繰り返します。これは lifecycle の回帰検証であり、
実映像・音声・画素／alpha・sender 再接続・長時間運用・メモリリークの受入とは区別します。

### 現行プラグインの追加安定性検証（2026-11-12）

既存公式 build の成果物を使い、CMake Tools から次の強化済み CTest を
それぞれ独立した backend process で2回実行し、すべて合格しました。

- `plugins-official-motion`: 25回の生成、既定値確認、Bezier 設定変更・保存、解放、
  解放後の名前検索・参照無効化。合計50 lifecycle。
- `plugins-official-ndi`: 外部 NDI Runtime が登録されることを要求し、空 sender 入力の
  生成、rename、設定変更・保存、解放、参照無効化を25回。合計50 lifecycle。
- `plugins-official-missing`: 存在しない Runtime directory を指定した場合の未登録。
- `spout-official-runtime`: UUID 付きの存在しない sender を明示し、生成、
  composite mode 1～4 の設定、program output 上で100msの active tick、
  寸法0×0確認、出力解除・解放・参照無効化を25回。合計50 lifecycle。
  最初の利用可能 sender は選ばず、デスクトップの実映像は取得しません。

関連する `source-libobs`、`outputs-transition-libobs`（合成色の Fade／Cut 画素）、
`preview-resources`、`transport`、`display-libobs` も合格しました。
Fade／Cut の試験は Motion の実アニメーション受入ではありません。
NDI の実送受信・音声、Spout の実画素・alpha・再接続、Motion の実描画、
長時間運用とメモリリークは今回も未検証です。既知の設定保存の間欠失敗は
この試験群の対象外で、解決済みとは扱いません。

CMake configure は完了しましたが、generate の Ninja `recompact`／`restat` が
`failed recompaction: No such file or directory` で失敗しました。
上記は既存 native 成果物での試験結果であり、新規ビルド・ステージ更新・
新規パッケージ受入ではありません。既存 inputs と receipt は保持しています。

### VST 対応前のローカル実パッケージ受入（2026-11-06）

新規準備した公式 build `native/obs-bridge/build-official-30.2.3-ninja` の
ビルド済み成果物から、`NAIR_OBS_BACKEND=bridge` と絶対 build パスを指定し、
`pnpm run package:local --config.npmRebuild=false` で署名なし Windows x64
NSIS パッケージと `dist/win-unpacked` を作成しました。フロントエンド／Webpack 入力の
変更がないことを確認し、既存 production assets を使用しました。
このパッケージ受入では native build／CTest の再実行、インストーラー実行、UAC、
実プロファイルの使用は行っていません。保存済み build backup は保持しています。

- 生成された Electron 44.7.2 を Node モードで同期起動し、実際の
  `app.asar/native/obs-bridge/scripts/obs-bridge-package.js` の `configurePackagedBridgeEnvironment` を実行。
  package metadata による bridge 選択、`runtime/bin/64bit` の backend/runtime パス、
  外部 `Program Files/NDI/NDI 6 Runtime/v6` の既定選択を検証しました。
- 同ローダーで manifest SHA256、全2160ファイルの hash と完全 inventory を検証。
  NDI／motion／Spout plugin DLL、生成 provenance、license／SDK header notices、
  build-inputs／patch notices の存在を確認しました。
  `Processing.NDI.Lib.x64.dll` は同梱せず、インストール済み外部 NDI 6 Runtime が必要です。
- パッケージ内 `obs_bridge.node` と `runtime/bin/64bit/obs_backend.exe` を使用し、
  `plugins-runtime.test.cjs` の `ndi`／`motion`／`missing` と
  `spout-runtime.test.cjs` が全4件合格しました。これは CMake 設定済み CTest ではなく、
  実パッケージに対する Node の受入テストです。
- 一時プロファイルのみで、ロード／登録、空 sender の非表示 NDI source の
  既定プロパティ／設定更新（非同期 sync 正規化を含む）／解放、motion transition の
  既定プロパティ／設定更新／解放、NDI 依存欠如時の未登録、sender 未選択の
  非表示 Spout source の生成／解放を検証しました。

実 NDI 映像受信、実 sender 選択、Spout 映像／alpha／再接続、motion のアニメーション
フレーム、capture／streaming、インストール後の起動は今回の検証範囲外です。
再配布条件と完全な対応ソースの受入は未完了であり、manifest の
`licenseReview.releaseReady` は引き続き `false` です。

## 入力・プラグイン供給の現行仕様

`native:setup` selects supplier `official` and preset `obs-bridge-official`.
The Node-generation default paths and commands are in [the development build procedure](#別pcでの開発ビルド).
Setup does not build OBS. Failed setup never changes the selection;
compile/start/package never acquire missing inputs or fall back to OSN.

The bridge/backend, Windows addon and Spout input plugin are compiled. libobs/stock plugins/browser/
graphics come from the complete fixed official ZIP (SHA256 in
`native/obs-bridge/official/obs-official-inputs.json`); import libraries and stock SDK headers are
prepared separately from the clean pinned 30.2.3 source. `sdkSourceCommit` is the
SDK identity, **not a claim about the official binary's compiler/source commit**.
The bridge toolchain pin is likewise not a claim about the official build tools.

The immutable extraction `official-original` stays separate from
`official-runtime`. Only the seven explicitly listed UI/disabled plugin modules
and their PDBs are removed; associated data, other binaries, notices and symbols
are preserved. Overlays are limited to pinned dependency ffmpeg/ffprobe,
preview assets/licenses, SDK/dependency notices, pinned RTVC/VVFX/oneMKL,
and the pinned Spout2 plugin/SDK assets and license notices.
`official-runtime-provenance.json` is distinct from upstream provenance.
RTVC and Spout retain plugin-local planning/verification, while
`native/obs-bridge/plugins/obs-bridge-plugins.js` centrally validates and copies their
deployment plans. Old mux/source-built runtime markers are rejected;
historical generated trees and receipts are preserved, not repaired.

RTVC is acquired independently by `native/obs-bridge/plugins/rtvc/acquire.cjs`
using `native/obs-bridge/plugins/rtvc/inputs.json` (schema 2). The N Air provider
downloads plugin 1.0.6, runtime 2.0.1 and oneMKL; archive sizes/SHA256 and each
deployed file are pinned separately. Acquisition verifies the cache and input
inventory and records `rtvc-input-provenance.json` under the official inputs'
`rtvc-assets`. It never reads installed OSN assets. Failed/incomplete input stages
are preserved, not silently merged or repaired. The old `additional` postinstall
and its two tracked files are removed; they are not an official acquisition step.

`native/obs-bridge/plugins/deploy-registry.json` is the explicit plugin allowlist
and selects each plugin provider. It can also declare a prebuilt plugin DLL using
a public HTTPS URL, exact byte count,
SHA256 and destination `obs-plugins/64bit/<filename>`. Setup downloads and
verifies declared files into its input cache; the central dispatcher checks
provider/asset paths against the compiled plugin destinations before copying,
then writes the existing plugin provenance receipt. CMake uses the same
compiled-plugin destinations for the development runtime; strict deployment
copies and records the built plugins through the verifier. URL query strings
and credentials are rejected. A new prebuilt DLL can therefore be registered
without changing the dispatcher, but it still needs a reviewed license/release
decision before publication; a pinned download alone does not make it
release-ready.

Spout input builds the repository-managed Off-World-Live source and locales
described in [the plugin README](../native/obs-bridge/plugins/spout/README.md).
Setup acquires only the independent pinned Spout2 SDK into `spout-sdk`;
historical `spout-source` checkouts and receipts are not used or rewritten.
Helpers and the import library come from that verified SDK, not installed OSN assets.
CMake's `obs_official_spout` builds the adapted input-plugin translation units
against the official OBS SDK/import library and pinned SpoutLibrary ABI,
using the same MSVC 14.44.35207 / Windows SDK 10.0.26100.0 as the bridge.
`obs_official_spout_runtime` verifies/deploys the generated module before the
backend build (including incremental/no-op builds). Only `win-spout.dll`
goes in `obs-plugins/64bit`; supporting DLLs go in `bin/64bit`.
The receipt keeps fixed assets separate from the compiled module's inventory,
binding the latter to source/SDK inventories, build recipe, verifier, toolchain
identity and the official OBS hash. Packaging additionally compares the installed
module against `official-spout/win-spout.dll`; stage/package manifests retain
the generated receipt and every runtime asset. `verify-prepared` is only for
setup/configure and permits an unbuilt plugin, never for startup/packaging.
Setup reuses only a runtime verified against the current Node generation recipe;
obsolete, modified or incomplete runtimes are rejected without replacement.
Then configure/build the `obs-bridge-official` preset with CMake Tools (default
target or `obs_backend`), run its CTests and refresh development stages explicitly.
Building `obs_official_spout` alone compiles but does not deploy: use the default
target or `obs_official_spout_runtime`. Historical copied-plugin overlays and
PowerShell-generated runtimes are not migrated or accepted. Preserve those trees
and generate fresh inputs/build products in independent directories with Node.
Existing stages or altered/unknown trees are not overwritten or repaired.
The CTest
`spout-official-runtime` checks plugin registration and inactive source
creation/release without selecting an external sender. Actual sender video,
alpha and reconnect behavior remain manual verification items;
publication permission does not establish runtime acceptance.

Setup/configure/package verify input inventories, clean source pins, pinned
archive sizes/hashes, and re-extract both official/dependency archives into
private temporary directories for a complete origin comparison. Mutable receipts
are never the sole authority for runtime bytes. FFmpeg SDK correspondence is
checked across the entire x64 PE byte stream, ignoring only the checksum/security
directory and a valid terminal Authenticode certificate table. Runtime DLL bytes
are never rewritten. Unexpected files, overlay collisions, altered sections,
malformed certificates and linked paths fail closed. This costs additional disk
I/O at configure/package time. A partial runtime stage is preserved for inspection
and is never silently merged/deleted. Setup may reuse only fixed, fully verified
local cache archives, never arbitrary extracted trees.

**Runtime acceptance remains incomplete.** Stock API limitations and missing
Streamlabs extensions remain; upstream parity, browser/plugin startup, RTVC ABI,
recording/replay/streaming, shutdown and installed output still require native
and manual acceptance. Strict official packages allow publication and preserve
official archive notices, source pins and owned patches. Publication permission
does not establish functional parity; do not downgrade saved profiles.

## 性能差の是正（履歴：2026-11-05）

この節の OSN 経路維持・検証成功は当時の記録です。今回の OSN 撤去後の受入ではありません。

- ブラウザーの `BrowserHWAccel` をモジュール初期化前にOBS private dataへ渡します。未設定は有効、保存済みの無効設定は保持します。保存済みプロセス優先度もbackend起動時に適用します。
- 簡易出力は実際に登録されたエンコーダープロパティに合わせ、NVENCの `preset2`、QSVの `target_usage`、AMFの現行／旧キー・型を適用します。旧NVENCプリセットは新規既定値で隠さず、旧設定のフォーム表示・保存も維持します。詳細出力のJSONはそのまま渡します。
- 出力設定の候補は、詳細ではOBSと同様に内部用・非推奨エンコーダーを除外し、簡易ではH.264のNVENCを1つの通常候補にまとめます。登録済みの旧エンコーダーが保存されている場合は、その設定を開いたときだけ表示し、保存値と実行時の選択は変更しません。
- 詳細映像設定の色形式は、OBS 30.2.3 と同じく P216・P416 を選択でき、BGRA は互換用の `RGB` として保存します。YUVカラーレンジの `Full` と `Partial` はそれぞれフル・部分レンジとして適用します。色形式を選べることは、すべてのエンコーダーがその形式で出力できることを意味しません。
- 独立した簡易NVENC録画はtexture版を優先し、実初期化に失敗した場合はFFmpeg版へ切り替えます。音声・コールバック接続前に候補を解放して切り替え、配信・明示ID・出力パス／mux失敗は再試行しません。stockの詳細出力リスケールではtextureエンコーダーのGPUスケールAPIも設定します。
- stock起動時と同じ映像設定の再適用は、出力が非activeの場合のみnative resetを省略します。FPS形式のメタデータは更新し、設定変更やactive出力のガードは省略しません。
- bridgeの性能ポーリングを同期IPC 5回から1回にまとめます。OSN経路は従来どおりです。Windows libobsの連続CPU計測で非有限値が出た場合は最後の有効値を保持します。
- 自前の `.node`／backendはRelWithDebInfoで `/O2`・`/Ob2`、Release／RelWithDebInfoで非増分リンクと `/OPT:REF`・`/OPT:ICF` を使います。PDBは保持し、外部供給のOBS DLLは変更しません。

設定／プロパティgetterの永続キャッシュは追加していません。OBSイベントだけでは外部更新・動的プロパティ・削除を完全に同期できず、古い値を返す危険があるためです。返却する設定は独立したJSONスナップショットにし、呼び出し側による破壊を防ぎます。

**動画キャッシュ機能の差は未解消です。** stockにも `ffmpeg_source` の内部 `full_decode` とstingerのRAMプリロードがありますが、全デコードした映像・音声を保持し、Streamlabs互換の自動予算管理ではありません。通常の動画へ一律に有効化するとメモリ上限・停止応答を保証できません。2026-11-11以降、旧ソースの `caching: true/false` は復元・保存の互換性のため保持し、通常の非キャッシュ再生で読み込みます。`full_decode` への変換は行いません。グローバルのキャッシュ有効化は引き続き拒否します。実キャッシュ機能の解消には上限・キャンセル・フォールバック・AV同期を備えた別実装が必要です。

今回の検証では公式構成のビルド、アプリ型検査、関連Jest 5スイート222件、変更TSのESLintが成功しました。CTestは通信、adapter、エンコーダー設定、起動設定、ソース、イベント、映像、音声、設定、サブストリーム、トランジション、DLL画素／音声、性能APIの13対象が成功しました。NVENC実機初期化／GPUリスケールの性能比較は未実施です。NVIDIA非搭載環境では現行NVENCフォームが未登録エラーになることを確認し、旧設定のフォーム回帰はGPUなしで検証しました。

`source-facade-libobs` は再実行で成功する場合もありますが、video-onlyの停止直後の再開で再現する失敗が残ります。公式media-playbackの停止完了前にrestartすると、遅れて到着する停止コールバックが再生状態を上書きできる経路があり、テストの待機・再送で隠していません。回帰全体の成功／OSNとの速度同等は未達です。

### 停止完了待ちの調査（2026-11-06）

OBS 30.2.3のソースで、公開APIによる通常のstop完了待ちが可能か確認しました。`obs_source_media_stop()` は操作をキューへ投入します。video tickがpluginのstop関数を呼んだ後に `media_stopped` signalを出しますが、pluginは内部workerへresetを要求して `STOPPED` にするだけで、workerの完了を待ちません。そのためAPI応答、`STOPPED`、`media_stopped` のいずれも内部停止完了の保証にはなりません。

workerのreset末尾にある停止callbackは、状態が `STOPPED` のままなら `media_ended` を出しません。restartが先行して `PLAYING` になると、その古いcallbackが `ENDED` へ上書きできる経路があります。再生時刻やgraphics taskの完了もworkerの完了を保証しません。固定sleepや再送は同期保証の代用として採用しません。

公式DLLを維持する別案として、ローカルファイル設定の一時更新で旧decoderを破棄し、workerのjoin後に出る `update` signalを待って設定を復元する方法はソース上の候補です。ただし通常のstop待ちではなくdecoderの再初期化であり、設定の一時変更、追加のファイル再オープン、初期化コスト、並行操作との競合を伴います。実装・実行検証はしておらず、透明な対処として採用していません。

調査できたOSNソースもstop／restartをOBS APIへ渡すだけで、内部停止完了を待ちません。Streamlabs 30.2.4sl41の通常のmedia-playback経路にも同型の停止callback処理があります。ただし保存されたOSNソースと配布版0.25.56の完全一致、および配布OSNでの同条件の再現は未確認です。N Air側の実装不足や公式OBS固有の退行とは断定せず、現行の委譲方式を維持します。停止完了待ち、decoder再作成、DLL修正は追加しません。断続的なテスト失敗は未解決の検証事項として残します。

この検証はビルドディレクトリを使用し、通常の `obs-bridge-stage` は更新していません。実アプリで変更を試す前に選択中の構成をcompile／再ステージしてください。

## 過去のローカル検証結果（今回の撤去後の受入ではない）

Windows x64 の公式構成で、次を確認済みです。

- 固定公式ZIP／対応SDKの取得検証、N Air独自部分のビルド、ステージ整合性チェック。
- ネイティブCTest 22件が成功（初回失敗した source-facade は公式receiptの識別を修正し、再実行で成功）。
- 一時プロファイルで実アプリを起動するE2E 5件が成功：スプラッシュ／メイン画面、初期シーン、シーン操作、色ソース操作、ローカル録画API。
- 追加E2E 9件が成功：フィルター追加・削除、音声ソース追加・削除、ネストしたシーンのミキサー表示、音量・ミュート、ローカルHTML／画像／動画／テキストの取り込み、コレクション間のノード／フィルター／シーンコピー、コレクション選択メニュー。
- `outputs-transition-libobs` の再実行が成功：赤／緑の合成映像を録画し、フェードの中間画素とカットの切り替えをFFmpegで検証。
- `outputs-dll-pixels-libobs` の6件が成功：CEFのローカルHTML、PNG画像、H.264動画を実際に描画・録画し、4象限の色が連続15フレーム以上一致することを復号後に検証。動画は合成660Hz音声の非無音も確認。
- 追加画素検証では、JavaScriptによる赤→緑→青の変化とブラウザーの合成音声取り込み、GDI+文字の赤→緑の変更、色補正フィルターの効果／無効化／再有効化／取り外しを録画・復号で確認。
- 公式構成の回帰15件が再実行で成功：レイアウト、プレビュー資産、stock adapter、通信、ソース／イベント、映像／音声／設定、サブストリーム、録画、トランジション、性能API、RTVCのロード。追加6画素テストを含む `outputs-libobs` 全体は173.73秒で成功。メディア操作、音声メーター、録画／再開等の既存回帰も確認。性能APIの成功は性能比較を意味せず、RTVCのロードは実音声変換の確認ではありません。
- 公式入力／パッケージの回帰テスト57件、起動所有者の回帰テスト35件、型チェックが成功。
- 明示許可の実機テストで、専用色変化ウィンドウ（BitBlt）、デスクトップ全体（GDI互換）、リダイレクトされたStudio Displayカメラ、リモートマイク／デスクトップ音声を各約6秒録画し、H.264／全体復号、映像の非黒・フレーム変化、音声の有限PCM・非無音を確認。外部配信／アップロードはせず、録画・一時設定・backendログを削除し、専用プロセスの残存がないことを確認。音声品質、物理接続機器、WGC／DXGIの実機受入とは区別する。

実機ハーネス `capture-hardware-libobs` は、通常はskipします。
未追跡の `.local/obs-capture-acceptance.json` に `consent: "local-record-delete"` と
`mode: "enumerate"` または `mode: "record"`、明示する機器IDの `targets` がある場合だけ実行します。
許可設定は検証後に削除し、常設しないでください。`enumerate` もソースを作るため、実機アクセスの許可が必要です。
stock OBS構成では、保存済み映像設定でD3D11を初期化してからwin-captureをロードし、
`monitor_capture` のDXGI／WGC版を登録します。既定は自動（`method: 0`）で、
通常のソース設定UIからDXGI（`1`）／WGC（`2`）を選択できます。非対応候補は選択肢から除外します。
既存の文字列 `monitor_id` と保存済み方式は保持し、旧GDIの整数 `monitor` のみある設定は
Windowsの同じ列挙位置の画面IDに移行します。無効な番号は未選択（`DUMMY`）にし、
別画面を自動取得しません。当時は通常のOSN経路を変更していませんでした。
初回の実機画面成功は修正前のGDI版です。初期化順序修正後の明示許可テストでは、
同じRDP環境の3840×2560画面を自動／DXGI／WGCで各約6秒、640×360のH.264に録画し、
全体復号・非黒・テストウィンドウによるフレーム変化を確認しました。
ソースの診断ログでは、自動がDXGI、DXGI指定がDXGI、WGC指定がWGCでした。
録画・一時設定・backendログ・許可設定を削除し、専用プロセスの残存がないことも確認しました。
この結果は当該環境の取得成功であり、方式間の性能比較や物理GPU／機器の網羅的保証ではありません。

追加E2Eのブラウザー確認自体はソース登録ですが、別のネイティブ画素テストで
`obs-browser.dll`／CEF、`image-source.dll`、`obs-ffmpeg.dll`、`obs-text.dll`（GDI+）、`obs-filters.dll`、D3D11、x264／録画出力の経路を確認しています。
画素テストは外部資源なしのHTMLと合成素材、一時的なbackendプロファイルのみを使用します。
合成MP4はBT.709を明示し、H.264／YUV変換を考慮したRGB許容差30で比較します。
ミキサーE2Eは表示と設定の検証です。メディアとブラウザーの合成音声は録画・復号で非無音を確認しましたが、
実デバイスの音声出力、音声品質は検証していません。ブラウザー音声はOBSへ迂回し、スピーカー監視を無効にしています。
実配信と外部URLのブラウザー作成テストは除外していますが、共通の起動処理では
既定の音声・カメラデバイスにアクセスする可能性があります。
E2Eの集計には対象名に一致しない空のテストファイルも含まれるため、上記件数は実行した名前付きテストのみです。

この確認は性能比較、実際の配信、外部Webページ、
物理接続機器／DXGI・WGCキャプチャの網羅確認、RTVCの実利用、
自然終了の厳密な保証、インストール済み配布物の受入検証を代替しません。
Streamlabs portable／muxとソースビルドupstreamのbridge構成は削除済みです。

## OBS bridge の既定配布資産

パッケージコマンドは既定で固定済みの共用 ZIP を用意し、electron-builder がステージの資産を検証してコピーします。`NAIR_OBS_BRIDGE_BUILD` を明示した場合は、代わりにローカルの strict ビルドを検証してコピーします。
`NAIR_OBS_BACKEND=bridge` の opt-in は不要で、それ以外の指定は拒否します。
OSN／crash-handler の node_modules は配布対象から除外します。
`nair_windows.node` は必須資産として asar 外の `resources/obs-bridge/` に配置し、
manifest の SHA256 と inventory を検証します。不在・改変はエラーです。
main の環境設定は継承された `NAIR_WINDOWS_ADDON` を検証済み配布先の絶対パスで上書きします。
公開・社内構成は `assertPublicationReady` で厳密検証済み公式パッケージを許可し、
開発用／非公式／配布不可 manifest を拒否します。local 構成は公開せずローカル検証に使用します。
この処理は SDK / 依存物の取得・インストール・CMake / native build を行いません。
アドオンは通信専用 N-API、libobs は別プロセス `obs_backend.exe` です。

### native ソースの構成

`native/obs-bridge/src/` の `backend.cpp` は初期化・終了、参照管理、リクエストの振り分けを担当します。
通信フレームは `backend-protocol`、フェーダーは `audio-faders`、映像設定の変換は `video-settings`、
ソースプロパティの JSON 変換は `source-properties` に分離しています。
ソース・シーン・映像の所有権と解放順序は backend が維持し、フェーダーも終了処理の同じ位置で明示的に解放します。

## E2E / unit の実行

E2E runner と環境生成は公式 bridge のみを受け付けます。`osn` 指定は拒否します。
`pnpm test` と `native:test:e2e` は同じ `bin/test-e2e.js` の公式 stage wrapper を使用します。
まず1件に絞る場合は次を使います。setup／native build／stage の準備を済ませ、
アプリ資産も事前に `pnpm run compile` で更新してください。

```powershell
pnpm run native:test:e2e --test-name-pattern '^Duplicate scene$' test-dist\test\e2e\scenes.js
```

`pnpm run native:test:e2e` は i18n チェックとテスト用 TypeScript コンパイル後、
引数なしなら全 E2E/API を直列実行します。名前指定のみ、ファイル指定のみでも絞り込めます。
アプリ資産のコンパイルと native ビルドは行いません。
アプリと bridge の TypeScript 側 unit は共通の `pnpm run test:unit:app`、
bin 側 unit は `pnpm run test:unit:bin`、native の CTest は既存の `pnpm run native:test` を使います。
unit の成功は実際の libobs / UI を使う検証の代わりにはなりません。

bridge は setup で選択したビルド済み構成を使用し、取得・native ビルドは行いません。
通常起動の stage とは別の `.local\obs-bridge-e2e\resources` へ検証済み資産を配置し、
テスト中は別の E2E や native:clear を実行しないでください。配置・検証が失敗した場合は OSN へフォールバックしません。
ChromeDriver へは bridge の明示的なパスと manifest ハッシュに加え、同じ検証済み E2E stage の
`nair_windows.node` の絶対パスを `NAIR_WINDOWS_ADDON` として渡し、
通常プロファイルや認証用環境変数は引き継ぎません。プロファイルは従来どおりテスト専用です。
Windows の COM / DirectShow 処理に必要な `SystemRoot` / `WINDIR` と、
一時ファイル用の `TEMP` / `TMP` は引き継ぎます（環境変数名の大小文字は区別しません）。
bridge の stderr はテスト専用プロファイルの親ディレクトリに `obs-backend-stderr.log` として保存し、
正常終了時はプロファイルと一緒に削除します。起動失敗時は調査用に残しますが、秘密情報を含む可能性があるため共有しないでください。
起動途中の失敗でもテスト用プロセスを終了し、強制終了処理の完了を待ちます。
Windows addon は E2E でも必須です。継承された addon パスや opt-in 指定は使用せず、
検証済み package パスから導出します。不在・検証失敗はエラーで、旧実装へ戻りません。
2026-11-04 に本家30.2.3＋bridgeで `Duplicate scene` の単独実行が成功しました。
これは全 E2E や録画・配信の受入検証を代替しません。

## 別PCでの開発ビルド

Windows x64、Git、Node.js 24（24.14.0以降、既定は24.22.1）または26 / pnpm、
Visual Studio の「C++によるデスクトップ開発」（Windows SDK、CMake、Ninja）と
**MSVC v143 14.44.35207（VS 2022 17.14系）x64/x86 ビルドツール**を準備します。
hostはVS 2026（18.x）、Windows SDKは10.0.26100.0、CMakeはVS付属の4.1.0以上に固定します。
認証やツールの導入は setup が変更しません。個別のビルド・CTest には VS Code の CMake Tools も使えます。

開発手順は依存インストール → `pnpm run native:setup` → `pnpm run native:compile` →
`pnpm run compile` → `pnpm start` です。依存はルートと bin の両方に
`pnpm install` / `pnpm install --dir bin --ignore-workspace` で準備します。

- **供給元は公式配布済み OBS 30.2.3 のみ**です。準備には `native:setup` を使います。
  旧 Streamlabs portable/mux と upstream ソースビルドの bridge 構成は使用しません。
  setup は検証済み入力を取得・再利用してローカル preset を生成し、OBS 自体はビルドしません。
  preset は `obs-bridge-official` です。Node版setupの既定入力は
  `.local\obs-official-node-30.2.3-inputs`、ビルド先は
  `.local\obs-official-node-build\build-official-30.2.3-ninja` です。生成物は Git 管理しません。
  旧 `.local\obs-official-30.2.3-inputs` と `native\obs-bridge\build-official-30.2.3-ninja` は
  変更せず保全します。検証済み旧キャッシュはコピーして再利用できますが、旧receiptを書き換えません。
- setup 成功時だけ `.local\obs-bridge-selection.json` を更新し、失敗時は以前の選択を維持します。
  compile/start/test は有効な公式選択を必須とし、未選択や旧 `current` / `streamlabs` / `upstream` 選択から
  フォールバックしません。これらは `native:setup` の成功が必要です。
  compile/test の `--preset-name`、起動の `--build-directory path` の指定も公式選択と一致させてください。
- レシピや検証コードの変更により既存 provenance が無効になる場合があります。
  **fresh setup の前に既存の入力・ビルドツリーを保全**してください。
  ownership receipt の書き換えや runtime バイトの手動修復で検証を回避してはいけません。
- `native:compile` は選択した bridge を configure/build し、配布時と共通の検証・配置処理で
  `.local\obs-bridge-stage\resources\obs-bridge` を更新します。取得やアプリ資産のビルドは行いません。
  アプリ資産は `compile`（開発用）または `compile:production`（配布用）で別途ビルドします。
  `pnpm start` は検証済み stage を使い、取得・ビルドを行いません。
  初回、receipt がない stage、ビルド先変更時は新規配置します。同じビルド先の更新は
  `native:compile` または `pnpm start --refresh-stage` で反映します。
  検証失敗時に旧 stage、ビルド直下、別供給元へフォールバックしません。
  開発 stage はロックを作りません。起動・ビルド・テスト・clear は並行実行しないでください。
  配置が中断されたり stage が壊れたりした場合は、N Air と関連プロセスを終了して
  `pnpm run native:compile` を再実行すると、現在のビルド成果物から stage を修復します。
  旧版への自動切り替えは行わず、起動時の検証は維持します。
- `pnpm start` は既定で普段の N Air 保存データを使用し、変更も書き込みます。
  隔離には `pnpm start --profile-path .local\nair-obs\manual-profile` を使います（保存先はその `nair-client` 配下）。
  `NAIR_CACHE_DIR` は `--profile-path` なしでは無視します。`pnpm start --check-only` は起動・プロファイル作成なしの検証です。
  `--node-directory path` は対応する Windows x64 Node のディレクトリを指定します。
  `--windows-native` は互換用 no-op です。自前 Windows addon は指定なしでも必須です。
  起動オプションは `bin/start-bridge.js` の kebab-case フラグに統一し、旧 PowerShell 起動スクリプトと `native:start` は廃止しました。
- ビルド後の `pnpm run native:test` は既存ビルドの CTest を直列実行し、取得・ビルドは行いません。
  失敗・テスト0件はエラーとし、絞り込みは `--test-regex '^transport$'` で指定できます。
  start／stable／unstable／dev は同じ公式 bridge の stage launcher に接続済みです。
  test は別の公式 E2E stage を使用します。撤去後の受入状態は冒頭を参照してください。

### nativeスクリプトのNode化（2026-11-12）

`native:setup`、`native:compile`、`native:test` はNode実装を直接実行します。
setup内部の取得・SDK準備・RTVC／Spout配置にもPowerShellラッパーを使いません。
Node SDK の tar 展開は、Git Bash から起動しても `%SystemRoot%\System32\tar.exe` を使用します。
OBS ソースの取得と検証で実行する Git コマンドには `core.longpaths=true` を指定します。Git の設定ファイルには書き込みません。
それでも `$GIT_DIR too big` が出る場合は、ワークツリーまたは `--inputs-directory` をより短いパスに置いてください。
リポジトリ内の Spout ロケールとライセンス原本は Git 設定にかかわらず LF でチェックアウトし、そのバイト列を検証します。
旧チェックアウトに CRLF が残っている場合は、新しいチェックアウトでセットアップしてください。
setupは `--inputs-directory`、`--binary-directory`、`--preset-name`、`--offline` を受け付けます。
旧 `-InputsDirectory`／`-BinaryDirectory`／`-PresetName`／`-Offline` と
testの `-TestRegex` は互換エイリアスとして維持します。

新receiptは `generation: node-v1` と実際のNode generator／共有モジュールのhashを記録し、
現在のレシピだけを検証します。旧receiptの互換検証と旧native `.ps1` 実装は撤去しました。
selection／presetのownerも `.cjs` に統一し、旧生成物は起動・ビルド・配置で受理しません。
旧inputs／build／receiptは変更せず保存し、独立した新しいディレクトリで
`native:setup` → `native:compile` を実行してください。setup成功時にのみ旧selectionを置き換えます。
Node生成物もレシピ変更で無効になるため、receiptの書換えによる修復は行いません。
setupの失敗・競合時には既存selectionを保持し、不明なstageは自動削除しません。
setupはファイルロックを作成しません。同時に複数のsetupを実行しないでください。
WSH/WMIによる通常CTestのプロセス確認はPowerShellを起動せず、利用不可時は明示的に失敗します。

**残るPowerShell用途:** アプリのフォント列挙（WPF）はこの移行の対象外です。
明示同意付きcapture-hardwareテストのrecordモードも、画面fixture／音声再生に
`capture-pattern.ps1` を使用します。通常のsetup／compileとオフラインsetup回帰テストには不要です。

オフラインの `official-setup` CTestに加え、2026-11-18 にNode版のoffline setup・
strict/development build・E2E・ローカル配布物の限定受入が成功しました（冒頭参照）。
公式構成の機能互換・実環境の録画／配信・配布版の受入検証は未完了です。
配布許可と動作受入を区別し、旧供給元での成功記録を公式構成の検証結果として扱わないでください。

### native生成物のクリア

`pnpm run native:clear` → `pnpm run native:setup` → `pnpm run native:compile` で、
現行の標準native生成先をclone直後の状態に戻し、必要なファイル・SDKを取得して
バイナリを再生成します。setup前に `native:compile` を実行すると、日本語でsetupの実行を案内します。
clearは次の固定パスをそのまま削除します。

- `.local/obs-official-node-30.2.3-inputs`
- `.local/obs-official-node-build`
- `.local/obs-bridge-stage`
- `.local/obs-bridge-e2e`
- `.local/obs-bridge-selection.json`
- `native/obs-bridge/CMakeUserPresets.json`

キャッシュ・receipt・E2Eプロファイルも対象内なら削除されます。
`CMakeUserPresets.json` は内容を選別せずファイルごと削除します。
退避・旧方式の探索・カスタム生成先の処理は行いません。
通常の証跡保全方針に対し、明示的なclearは削除の例外です。
`node_modules`・`bundles`・`dist`・通常のN Airユーザーデータは対象外です。

実行前に N Air・setup・ビルド・テストを停止し、clear が終わるまで起動しないでください。
旧方式の lease が残っていても、生成先ごと削除できます。
`pnpm run native:clear --dry-run` は削除対象を表示するだけで、変更は行いません。

### 起動時のカメラ設定補完

シーン復元時のカメラ設定補完は、`video_device_id` が未設定または空の
ソースだけを対象にします。設定済みソースでは、補完のためのデバイス列挙・設定フォーム取得を
行いません。未設定ソースは従来どおり先頭デバイスで補完します。
これは不要な起動時取得を省く変更で、DirectShow の列挙自体を高速化するものではありません。
デバイスIDが設定済みでも、そのデバイスの接続・映像取得を保証するものではありません。

### 起動時の映像設定適用

映像コンテキストの初期化時に保存設定の補完・初回適用・読み戻しを行います。
その読み戻し値とサービスの状態が一致する場合は、直後の重複した映像設定適用を省きます。
異なる場合は従来どおり再適用し、保存設定とグローバル値の更新は維持します。
初回の libobs 映像初期化や、設定変更時の映像設定適用を省くものではありません。

### bridge のクラッシュ監視とローカルダンプ

bridge 起動では旧 `crash-handler` をロード・起動せず、Electron main が main/child renderer の
異常終了を監視して再起動・終了を案内します。同時に複数の画面が停止しても案内は一度だけです。
renderer が所有する Windows Job Object により、renderer 終了時は backend とその子プロセスも終了します。
backend との通信切断は既存の IPC 監視で検出します。再起動を選ぶと、切断済み libobs の保存・解放を
待たずに終了するため、未保存の変更は失われる場合があります。旧 OSN crash-handler 分岐は対応経路ではありません。

backend の stderr は `userData/Logs/obs-backend/` に起動ごとに保存します。認証情報を含みうるため renderer や Sentry には渡しません。
例外はプラグインの読み込み結果の行だけで、ボイスチェンジャーを使えない理由の判定と調査に使います。

backend の未処理 Windows 例外と libobs fatal は、`userData/CrashDumps/obs-backend/` に
`MiniDumpNormal` の `.mdmp` をローカル保存します。保存先は main が準備し、
`NAIR_OBS_BRIDGE_CRASH_DIR` で backend に渡します。準備・保存に失敗した場合はログに記録し、
ネットワーク保存先は拒否します。backend ダンプの自動送信は行いません。
既存の Electron crashReporter / Sentry の設定は変更しません。
ダンプには認証情報などの機密情報が含まれる可能性があります。共有せず、調査後は削除してください。
OS による強制終了は例外処理を通らないため、ダンプは生成しません。

検証では型検査、関連4スイート64テスト、対象 ESLint、開発ビルドを確認しました。
CMake Tools で native をビルドし、`backend-crash-dump`（10ケース）、`transport`、
`backend-event-failure`、`transport-electron` の CTest を確認しています。
隔離した実アプリでは main renderer crash → 再起動、backend 強制終了 → 切断案内 → 再起動、
child renderer crash → 終了、正常終了を確認し、いずれも旧所有プロセスの残留はありませんでした。
backend ダンプの検証は専用 fixture で行い、実 backend への例外注入と配布版での crash 検証は未実施です。

### Windows 機能の必須 addon と過去の限定検証

共通 native ビルドは、OBS 通信用 `obs_bridge.node` とは別に、libobs に依存しない
`nair_windows.node` を構築します。Windows 標準 API によるキー押下・解放、カーソル座標、
画面ピクセル取得を提供し、キー監視と登録 callback は main プロセスが所有します。
全起動モードでこの addon を使用し、不在・不正パス・ロード失敗はエラーにします。
main／renderer に旧キー・色取得実装への fallback はありません。
`--windows-native` は互換用 no-op なので、隔離起動も指定なしで行えます。

```powershell
pnpm start --profile-path .local\nair-obs\windows-profile
```

Windows addon のソース・テスト・CMake 定義は `native/windows-addon/` に分離しています。
OBS bridge はこのプロジェクトを `add_subdirectory` で組み込み、既存のビルド・起動コマンドと
`build-official-30.2.3-ninja/nair_windows.node` に出力します。Node/Electron SDK と MSVC を指定すれば、
Windows addon の CMake プロジェクト単体でも構成でき、OBS SDK は不要です。
両 addon の Node-API ロード補助は `native/common/delay_load.cpp` を共有します。

ホットキーと画面のスポイトはこの addon 専用です。
Electron EyeDropper は使用せず、Windows のデスクトップからカーソル位置の色を取得します。
他アプリのウィンドウも選択対象とし、プレビューは最前面・非アクティブで表示します。
左クリックで確定、Esc で取消し、画面破棄・renderer 終了時にも選択を中断します。
選択セッションは main が所有し、終了済みセッションの取消・遅延コールバックは無視します。
通常のデスクトップが対象です。UAC のセキュアデスクトップやキャプチャ保護された内容の取得は保証しません。
以下は必須既定化前の限定検証記録です。必須構成の再ビルド・実起動・E2E・新配布物の受入を
証明するものではなく、これらの新たな受入は未確認です。既存の OSN 撤去・native provenance の
阻止条件と入力／build 保全・receipt 書換え禁止は冒頭のとおり維持します。
当時、Windows addon 関連の CTest 5件（実デスクトップ採色・色選択・入力・Node addon・Electron remote）を確認しました。
実デスクトップ試験は所有する既知色ウィンドウだけを採色し、実プレビューの最前面・非アクティブ表示、
プレビューとの重なり除去、取消・再開始・資源解放を確認します。カーソル移動・グローバル入力注入・画像保存は行いません。
この試験ではフック入力をローカル通知に置換するため、実マウス・Esc の手操作は別途確認が必要です。
隔離プロファイルの実 N Air でも製品 addon のスポイト開始・停止を3回繰り返し、
停止後のコールバックが反映されないことと正常終了を確認しました。
履歴: 当時は通常プロファイルの実 N Air を bridge + `-WindowsNative` で起動し、ユーザーによるスポイトの実操作確認を得ています。
この実行も正常終了し、Electron / OBS backend の残留はありませんでした。
他アプリ上での詳細な操作条件、複数画面・混在 DPI・HDR は追加の手動確認が必要です。
当時は `-WindowsNative` を省略すると従来のキー・色取得経路を維持していましたが、
現行は addon 必須であり、この切替や旧実装への fallback はありません。
当時の PowerShell 起動スクリプトは終了時に変更した環境変数を元に戻していました。現行の起動入口は `bin/start-bridge.js` です。

`color-picker`／`node-libuiohook` は `package.json`／`pnpm-lock.yaml` から撤去済みです。
実際の依存インストール完了は冒頭の `EBUSY` により未確認で、manifest／lockfile の撤去は
必須構成の native・配布受入を証明しません。旧 `crash-handler` は既に削除され、現行の監視経路ではありません。
フォント列挙・フォントファイル解析は通常起動も含めて新方式を使い、`--windows-native` の指定は不要です。
インストール済みフォントは Windows の WPF API で列挙し、フォントファイルの情報は JS で解析します。
フォント一覧の取得には Windows PowerShell と WPF が必要です。
起動に数秒（遅い環境では 30 秒以上）かかるため、取得は非同期で行い、取得中も画面は操作できます。
取得に失敗しても、保存済みのフォントとサイズの変更は使えます。
旧実装との比較では、このPCの449書体で family/style/weight/italic/oblique が一致し、
240フォントファイルで family/subfamily/italic/bold が一致しました。
型検査、フォント関連6スイート41テスト、開発ビルドを確認しています。
履歴: 当時は隔離した実 N Air を `-WindowsNative` なしで起動し、449書体・262ファミリーの列挙、
メイリオのボールド イタリック選択（flags=3）、サイズ36の保持、テキスト入力と
プロパティー再表示後の設定保持を確認しました。main/renderer とも旧フォントモジュールは
ロードされず、通常終了後に所有プロセスの残留はありませんでした。
さらに `pnpm run compile:production` と、公開・署名なしの electron-builder ローカル設定による
`--dir` パッケージ生成を確認しました。生成した実行ファイルを隔離プロファイルで起動し、
262ファミリーの一覧、メイリオのボールド イタリック選択・プロパティー再表示を確認しています。
Googleフォントは実サービスから Roboto Thin / Bold Italic をダウンロードし、
保存データの face=Roboto、flags=3、size=36、custom_font のファイル参照と、
アプリ再起動後の Roboto / Bold Italic / サイズ36の復元を確認しました。
ASAR内に旧フォント2依存は含まれていません。2回の正常終了後とも所有プロセスの残留はなく、
検証用プロファイルと一時パッケージは削除しました。
ローカル設定は更新配信を無効にするため、起動時に app-update.yml 不在のログが出ましたが、
フォント機能と通常終了は動作しています。
NSISインストーラー経由のインストール、別PCでのWPF利用可否・初回取得時間は未検証です。

本家 OBS 30 の bridge は、GDI+ テキストの `custom_font` を backend プロセス内の
Windows private font 登録で扱います。OBS 本体・プラグインは変更せず、OS 全体にはインストールしません。
登録は複数ソースで共有し、OBS の全ソース破棄後に解除します。
取得前の単純なファイル名は保持してアプリの既存ダウンロード処理に渡しますが、
存在しないディレクトリ付きパスや読み込めないフォントは `font_load_failed` として拒否します。
ファイル変更時は本家プラグインのフォント再生成を促し、OBS の update 通知を待って元のサイズに戻します。
更新が5秒以内に反映されない場合は `font_update_failed` を返します。
このため切替中に一時的なサイズ変更が描画される可能性があります。
限定 native テストでは登録・共有・不正ファイル拒否・設定保持・終了処理を確認しています。
旧シーン E2E は5シーンと7テキストソースの復元、warning/error ダイアログがないことを確認します。
非インストールフォントの実描画、同一ファミリーの競合、失われた絶対パスの再取得は未検証であり、
この E2E の成功だけでカスタムフォント互換性の完全な検証とはしません。
上記の過去の検証段階では、クラッシュ監視の置き換えと配布パッケージへの Windows addon の組み込みは対象外でした。
現行ではクラッシュ監視は置き換え済みで、配布も Windows addon の検証・配置を必須としますが、
この新構成の配布受入を過去の結果から主張しません。
キー状態は約5ms間隔で監視するため、それより短い押下を必ず検出する保証はありません。
以前の隔離した実 N Air では、新 addon の F24 押下・解放通知と、旧キー addon がロードされないことを確認しました。
試験していた Electron EyeDropper の色反映・Esc 取消は動作しましたが、他ウィンドウを含む画面全体の
スポイト要件は未達だったため、その経路は廃止して Windows のデスクトップ採色に置き換えています。
通常終了時には Electron と OBS backend が終了し、分離後の再確認では所有プロセスの残留はありませんでした
（初回検証では既存の crash-handler-process が残留）。
main から remote IPC に送信済みの callback は native の登録解除だけでは取り消せません。
送信済み通知の遅延到着と、解除後の新規入力が通知されないことを Electron 回帰テストで確認しています。
実際のホットキー設定、既知色パッチとの一致、複数画面・DPI・HDR の差異は追加の手動確認が必要です。

既存の隔離データを通常の保存先へ自動移行することはありません。
起動経路は公式 bridge に接続済みですが、撤去後の受入状態は冒頭を参照してください。bridgeの起動先は公式setupの選択先に
限られ、旧手動buildの指定は拒否します。配布とbridge E2Eの明示build指定は
選択ファイルとは独立して検証できますが、公式runtimeの所有・provenance検証は省略しません。
別PCへのコピーには取得物や cache ではなく、clone とセットアップをやり直してください。

セットアップは動作確認済みの MSVC 14.44 を選択し、未導入なら停止します。
MSVC 14.50 ではビルドは成功しても fade/cut 録画が全黒になる事象を確認したため、
最新コンパイラへ暗黙に切り替えません。
同一PCの新規入力 + MSVC 14.44 構成では native build、起動前提チェック、
対象 CTest 9件（録画・replay・fade/cut・ソース・表示・通信を含む）が成功しています。
物理的な別PCでの clone/build は未検証です。

## 入力と検証

公式 prebuilt OBS 30.2.3 のみを入力とし、`pnpm run native:setup` で準備します。
固定 archive と SHA256 は `native/obs-bridge/official/obs-official-inputs.json` に定義されています。
取得済み入力は `.local/obs-official-30.2.3-inputs` に保持し、成功時だけ
`.local/obs-bridge-selection.json` に `obs-bridge-official` と
`native/obs-bridge/build-official-30.2.3-ninja` を選択します。
明示した配布／E2E用 build パスは選択ファイルと独立して検証できますが、公式 runtime のみを許可します。
通常起動／compile／native:test の build は選択と一致させます。旧 mux／full SDK／upstream 入力は使用しません。

固定 archive、SDK source の revision、取得 receipt と全 inventory／SHA256、
派生 source の owner、recipe／patch／verifier の hash を照合します。
`official-runtime-provenance.json` と各 component の provenance に基づき、
公式原本と許可された overlay、構築済み plugin の origin／配置後 hash を検証します。
SDK source の commit や bridge toolchain は、公式 binary の build 来歴の証明ではありません。
全 SDK の source 再構築や bit-for-bit 再現性も主張しません。

compile は検証済み生成物を stage へ配置し、start と配布は同じ検証済み配置を使用します。
start／配布は不足入力を取得・構築しません。addon／backend を含む全配布資産の SHA256 を
manifest に記録し、コピー直前・コピー後・製品 main 起動時に照合します。
追加・欠落・改変、未知 backend、symlink は拒否し、失敗時に OSN へ fallback しません。
recipe／verifier 変更で来歴が無効になった場合は input／build 全体を保全して新規 setup し、
receipt の書換えや runtime の修復で検証を回避しないでください。
SHA256 は整合性検証であり、署名・信頼できる出所やライセンス受入の代わりではありません。

## asar 外の配置と main 接続

`resources\obs-bridge` に必須の `obs_bridge.node`／`nair_windows.node`、`runtime` 全体、
`licenses`、`package-manifest.json` を配置します。
backend は `runtime\bin\64bit\obs_backend.exe` として配置します。固定 libobs は録画 / Replay 用の
`obs-ffmpeg-mux.exe` を backend 実行ファイルと同じ directory から探すため、両者を同じ場所に保持します。
OSN／crash-handler の node_modules は同梱せず、独立取得・構築した公式資産を使います。
必要な PDB／resources／原典 notices は保持します。旧資産との混在を許可するものではありません。
コピーは electron-builder の共通 `afterPack` から実行し、すべての派生構成に適用します。
`extraMetadata.nairObsBackend=bridge` と `nairObsBridge={directory:'obs-bridge',manifestSha256:...}` を app package.json に保存します。

main は window 作成前に次を呼びます（main 接続はこの module の呼び出し側の責務）:

```js
require("./native/obs-bridge/scripts/obs-bridge-package").configurePackagedBridgeEnvironment(
  process.resourcesPath,
  require("./package.json"),
  process.env,
);
```

package manifest の SHA256 を package metadata と照合し、全資産の hash を照合してから
`NAIR_OBS_BACKEND=bridge` / `NAIR_OBS_BRIDGE_ADDON` / `NAIR_OBS_BRIDGE_BACKEND` /
`NAIR_OBS_BRIDGE_RUNTIME` を絶対パスで設定します。`NAIR_WINDOWS_ADDON` も必須の
検証済み配布先の絶対パスで上書きします。子 window は main の環境を継承します。
bridge metadata のない package や `osn` 指定は拒否します。
通常起動の全件検証は、開発ステージ・配布版とも Electron の main process で行います。
開発ランチャーは stage の選択を担当し、`--check-only` の場合だけランチャー自身で検証します。
main window は main process から検証済みパスを取得し、初回の backend 起動では全件を再読込しません。
公式 runtime の来歴確認は残し、backend を同じ起動中に再生成するときは全件を再検証します。
起動時の検証後から初回読込までの外部変更を検出する仕組みではありません。
インストール先の任意絶対パスを metadata に埋め込みません。
SHA256 はコピー整合性の検証であり、署名や信頼できる出所の代わりではありません。
addon / backend には既存の署名済み build attestation が無いため、本処理だけで build 元ソースとの一致を証明しません。

## オフライン資産試験（installer / UAC 不要）

Node.js 24 と既存 pnpm / node_modules を使用し、repository root から実行します。

```powershell
pnpm --dir bin run package:bridge:verify
pnpm --dir bin run package:bridge:stage -- .local\nair-obs\packaging-evidence\resources
pnpm exec jest --config jest.bin-config.js --runInBand native\obs-bridge\scripts\obs-bridge-package.test.js
pnpm exec eslint native\obs-bridge\scripts\obs-bridge-package.js native\obs-bridge\scripts\obs-bridge-package-cli.js native\obs-bridge\scripts\obs-bridge-package.test.js electron-builder\stable.config.js
```

stage はまだ存在しない `resources\obs-bridge` へコピーし、manifest / 全資産検証と環境設定まで実行します。
既存 directory は上書きしません。これは electron-builder と同じコピー関数の資産受入試験であり、
Electron / installer の全 build、製品 UI 起動、配信動作、署名・配布受入の成功を意味しません。
local package は `package:local` を使用します。`NAIR_OBS_BACKEND=bridge` の指定は不要です。
既存 `package:*` は bin 依存 install を含むので、取得禁止環境の試験では実行しません。

## ライセンス / 権利表示

現行の公式構成は、公式 provenance と component ごとの検証済み license inventory を
配布 manifest に記録します。以下の2026-10-30の inventory と不足一覧は、削除済みの
Streamlabs mux／full SDK 構成を調査した歴史的記録です。記載された旧 SDK／runtime／
ローカル証跡は現行の入力ではなく、旧 full-product／MUX-SDK／upstream の手順・ファイルは
現行リポジトリにありません。旧調査結果を公式配布資産の版数・来歴・告知の証明に流用しません。
現行の厳密検証済み公式パッケージは配布可能です。原典告知、固定入力と変更 patch は保持し、
以下の旧構成の不足一覧を現行公式構成の公開阻止条件に流用しません。

N Air 本体は repository `LICENSE` の GPL-3.0、OBS 原典は SDK `COPYING` の GPL-2.0-or-later です。
SDK source 内で見つかったすべての LICENSE / COPYING / NOTICE / COPYRIGHT、AUTHORS、COMMITMENT を
元の階層で `licenses\sdk` へ保存し、N Air LICENSE、変更 patch と wrapper、固定入力、本文も保存します。
今回の原典には blake2、json11、libcaption、media-playback、w32-pthreads、libnsgif、simde、
DeckLink SDK、Syphon、RNNoise、librtmp、QSV の license / clarification が含まれます。
原典全体の保存なので使用していない platform の表示も意図的に残します。

配信トラックのラウドネスは `obs_backend.exe` 内で計測し、専用プラグイン DLL は配布しません。
静的リンクする libebur128 1.2.6（MIT）と Windows ビルドで使う BSD の `queue.h` の権利表示を
`licenses/libebur128/` に収録します。原典と固定リビジョンは
[vendor/README.md](../native/obs-bridge/vendor/README.md) を参照してください。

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

| 配布対象 / ローカル証拠                                                                                                 | 不足 / 必要な受入                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ffmpeg.exe`/`ffprobe.exe`, avcodec-61 / avdevice-61 / avfilter-10 / avformat-61 / avutil-59 / swscale-8 / swresample-5 | `ffmpeg -version` は n7.0、MSVC 19.41.34120、`--enable-gpl --enable-version3 --enable-shared --disable-static`。`ffmpeg -L` は GPLv3-or-later。deps には GPLv2 と MAINTAINERS だけで GPLv3本文が欠落（本体 GPLv3 は別途保持）。FFmpeg固有の完全な告知・変更履歴・対応ソース・再現可能な build scripts を提供すること。 |
| FFmpeg 有効 codec/transport                                                                                             | configure は libaom、libsvtav1、libtheora、libmp3lame、libx264、libopus、libvorbis、libvpx、librist、libsrt、zlib を有効化。runtime に独立 DLL のない codec も静的組込みを含め exact revision/config と対応ソースが未取得。PATENTS保持は特許許諾確認を意味しない。                                                     |
| `libx264-164.dll`                                                                                                       | PE version `0.164.3106 eaa68fa`。COPYING/AUTHORS は保持済み。対応 commit の完全なソースと build/config、GPL条件履行が不足。                                                                                                                                                                                            |
| `libcurl.dll`, `librist.dll`, `srt.dll`, `zlib.dll`, `datachannel.dll`                                                  | 原典告知を保持済みだが exact source revision/build・TLS/crypto 等の静的推移依存が未確認。libdatachannel の MPL 条件、SRT の追加条件、mbedtls等の組込み有無もレビューが必要。                                                                                                                                           |
| `text-freetype2.dll` 等                                                                                                 | FreeType LICENSE.TXT が参照する `FTL.TXT`、BDF/PCF README 等は deps 内にない。GPLv2 は保持するが選択条件/静的依存/ソース不足。plugin と deps の対応は binary hash で証明していない。                                                                                                                                   |
| `libcef.dll`, `chrome_elf.dll`, `libEGL.dll`, `libGLESv2.dll`, `obs-browser.dll`/page.exe                               | PE は CEF `103.0.0-5060-shared-textures.2594+gc69ad37` / Chromium `103.0.5060.134`、ANGLE `2.1.18629`, commit `53e1711046b8`。CEF/Chromium/ANGLE の完全な第三者 notice と対応 source/build は取得済み SDK/deps/runtime にない。                                                                                        |
| `openvr_api.dll`, `win-openvr.dll`                                                                                      | PE OpenVR `2.12.14`。Valve OpenVR の原典告知/対応source、plugin条件が不足。                                                                                                                                                                                                                                            |
| `Spout.dll`, `SpoutDX.dll`, `SpoutLibrary.dll`, `win-spout.dll`                                                         | runtime に存在するが exact version、Spout SDK と plugin の告知/対応source が不足。                                                                                                                                                                                                                                     |
| `obs-ndi.dll`, `decklink.dll`, `coreaudio-encoder.dll`, `vlc-video.dll`, `obs-vst.dll`/win-streamlabs-vst.exe           | NDI SDK、DeckLink、CoreAudio、VLC、VST の再配布/第三者SDK条件・実際のリンク版数/ソースを未確認。DeckLink原典表示だけでは他SDKを満たさない。SDK buildspec の VLC 3.0.8 は現binary版数の証明ではない。                                                                                                                   |
| `mediasoup-connector.dll`, `obs-webrtc.dll`                                                                             | buildspec は libmediasoupclient 3.4.3 / WebRTC m120（OpenSSL 1.1.1c / gRPC v1.47.0 も指定）。各 exact binary 対応の complete notices、BoringSSL等推移依存、対応source が不足。指定があるだけでは現binaryに含まれると断定しない。                                                                                       |
| `obs-qsv11.dll`, obs-amf-test.exe / obs-nvenc-test.exe / obs-qsv-test.exe                                               | QSV/AMF/NV/VPL告知は保持するが各実binary対応の版数/ソース/SDK条件が不足。                                                                                                                                                                                                                                              |
| SDK submodules / plugins                                                                                                | `git submodule status` は11項目が未初期化（`-`）: mediasoup-connector, motion-effect, obs-browser, obs-ndi, obs-openvr, ftl-sdk, obs-websocket, sl-vst, slobs-virtual-cam, libdshowcapture, win-spout。`.gitmodules` と固定SDK gitlinkだけでは対応source提供にならない。                                               |
| resources                                                                                                               | 現runtimeは `roboto.png`, `overflow-day-mode.png`, `overflow-night-mode.png`。元OSNのPSD等も含め作者・原典・再配布/変更条件が不明。Robotoフォントの告知も現runtimeにはない。                                                                                                                                           |
| bridge addon/backend, 修正版 libobs, 全plugins                                                                          | 通信専用N-APIと別exeでもライセンス履行を免除しない。SDK原典はローカルにあるが完全ソースをpackageしておらず、patch/wrapperのみでは不十分。submodules、依存source、toolchain/build設定、配布版に対応したsource提供方法と真正性の受入が必要。                                                                             |
| 製品配布                                                                                                                | signed / installed package、空環境再構築、startup / sources / recording / streaming / shutdown は未受入。                                                                                                                                                                                                              |

`licenses\dependency-headers` は完全な対応ソースではありません。
告知が見つかったことと許諾条件が満たされたことを分離し、manifest は
`completeSources=false` と `releaseReady=false` を維持します。

現行の厳密検証済み公式配布 manifest は `licenseReview.releaseReady=true` を持ちます。
公開・社内の electron-builder 構成と release script は、開発用／非公式／配布不可 manifest を
build skip を含め拒否します。`package:local` は引き続き公開しません。
component 入力・provenance・既存 receipt の値は変更せず、package 単位の配布許可と区別します。
配布 manifest の値は法的条件の自動判定や製品動作の受入結果を意味しません。
