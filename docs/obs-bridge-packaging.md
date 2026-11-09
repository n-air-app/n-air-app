# Official OBS 30.2.3 runtime experiment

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
OBS module／audio を破棄します。Qt ホストのない source-built upstream では
stock `obs-vst.dll` の読み込みを引き続き禁止します。Streamlabs の経路は変更しません。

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
第三者 VST の互換性と再配布／対応ソース受入は未完了で、`releaseReady: false` を維持します。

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

`plugins-inputs.json` は Streamlabs の固定親 revision
`a14a0c90dd99ddc25d3079362bc18f2282560518` の gitlink と、次のソースを検証します。

- `streamlabs/obs-ndi`: `cb4d3776f81f58a99fc327f56261e2813b2ee902`
- `streamlabs/motion-effect`: `5e83933a2454ed74b601c03575f5edc2e9938f10`

取得済み checkout は変更しません。motion の private `obs-scene.h` include と
`user_visible` 直接比較だけを、公開 `obs_sceneitem_visible()` に置き換えます。
適用結果は所有者 receipt を持つ build 内 `official-plugin-sources/motion` に限定します。
NDI は固定5 translation units と `lib/ndi` headers を使用し、公式
`w32-pthreads.dll` の export から既存 `New-ImportLibrary` で生成した import library、
stock libobs、shell32 をリンクします。OSN の互換性不明な plugin DLL はコピーしません。

`plugins-provenance.json` はソース／親／SDK／派生ソースの全 inventory、
recipe／patch／検証 helper の SHA256、公式 OBS、pthread、toolchain を拘束します。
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
実映像受信、送出、motion の実アニメーション、再配布／対応ソース受入は未検証であり、
`releaseReady: false` は変更しません。

### VST 対応前のローカル実パッケージ受入（2026-11-06）

新規準備した公式 build `native/obs-bridge/build-official-30.2.3-ninja` の
ビルド済み成果物から、`NAIR_OBS_BACKEND=bridge` と絶対 build パスを指定し、
`pnpm run package:local --config.npmRebuild=false` で署名なし Windows x64
NSIS パッケージと `dist/win-unpacked` を作成しました。フロントエンド／Webpack 入力の
変更がないことを確認し、既存 production assets を使用しました。
このパッケージ受入では native build／CTest の再実行、インストーラー実行、UAC、
実プロファイルの使用は行っていません。保存済み build backup は保持しています。

- 生成された Electron 44.7.2 を Node モードで同期起動し、実際の
  `app.asar/bin/obs-bridge-package.js` の `configurePackagedBridgeEnvironment` を実行。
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

`pnpm run native:setup:official` prepares/selects supplier `official`, preset
`obs-bridge-official`, inputs `.local/obs-official-30.2.3-inputs`, and build
`native/obs-bridge/build-official-30.2.3-ninja`. Setup does not configure/build OBS.
Use CMake Tools to configure/build that preset and run its tests, then the normal
stage/start workflow. Streamlabs remains the default; source-built upstream is
unchanged. Failed setup never changes the selected supplier. Setup is explicit:
compile/start/package never acquire missing inputs.

The bridge/backend, Windows addon and Spout input plugin are compiled. libobs/stock plugins/browser/
graphics come from the complete fixed official ZIP (SHA256 in
`scripts/obs-official-inputs.json`); import libraries and stock SDK headers are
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
RTVC uses the stock deployment layout through a separate official deployment
script and this explicit marker. Existing Streamlabs/upstream deployment scripts
and their receipts are unchanged.

Spout2 uses `native/obs-bridge/official/spout-inputs.json` (schema 2).
Setup clones plugin revision `09c4f7fea9194eae51cc64eac3a2eecc4bf97a22`
and recursively initializes SDK revision `a26f74a11d43ef74778d73b6741d6805462702c0`
into the dedicated `spout-source`. HEAD, canonical remotes, the SDK gitlink,
recursive identity, tracked/untracked/ignored files and acquisition inventories
are verified; existing checkouts are never reset or repaired.
Acquisition receipts are serialized entirely by Node and written as UTF-8,
avoiding Windows PowerShell 5 nested-array wrappers. Source license pins are
compared with the verified HEAD blobs (Spout2's text attributes may check out
CRLF); the exact working-tree inventory is still independently verified.
The three OSN
0.25.56 helper DLLs are byte-identical to the pinned SDK binaries. They, three
locales and two source licenses remain fixed size/SHA256 assets.
The incompatible OSN `win-spout.dll` is never copied. CMake's
`obs_official_spout` compiles the two unmodified input-plugin translation units
against the official SDK/import library, pinned SpoutLibrary ABI and the same
MSVC 14.44.35207 / Windows SDK 10.0.26100.0 as the bridge.
`obs_official_spout_runtime` verifies/deploys the generated module before the
backend build (including incremental/no-op builds). Only `win-spout.dll`
goes in `obs-plugins/64bit`; supporting DLLs go in `bin/64bit`.
The receipt keeps fixed assets separate from the compiled module's inventory,
binding the latter to source/SDK inventories, build recipe, verifier, toolchain
identity and the official OBS hash. Packaging additionally compares the installed
module against `official-spout/win-spout.dll`; stage/package manifests retain
the generated receipt and every runtime asset. `verify-prepared` is only for
setup/configure and permits an unbuilt plugin, never for startup/packaging.
Setup upgrades a verified pre-Spout runtime through a separate stage and
rolls back a failed replacement; modified or incomplete runtimes are rejected.
Then configure/build the `obs-bridge-official` preset with CMake Tools (default
target or `obs_backend`), run its CTests and refresh development stages explicitly.
Building `obs_official_spout` alone compiles but does not deploy: use the default
target or `obs_official_spout_runtime`. Only the exact historical schema-1
copied-plugin overlay is migratable: setup verifies its fixed old provenance,
all base/RTVC/Spout bytes and complete inventory, then rechecks before a
transactional swap to schema-2 **prepared** (not compiled) assets. The original
is retained at `official-runtime.schema1-spout-backup` and its path is reported.
An existing backup/stage or any altered/unknown legacy tree stops migration
without overwriting it; inspect preserved directories before proceeding.
The CTest
`spout-official-runtime` checks plugin registration and inactive source
creation/release without selecting an external sender. Actual sender video,
alpha, reconnect behavior and corresponding-source acceptance remain manual
verification items; `releaseReady: false` is unchanged.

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

**Experimental / releaseReady: false.** Stock API limitations and missing
Streamlabs extensions remain; upstream parity, browser/plugin startup, RTVC ABI,
recording/replay/streaming, shutdown and installed output still require native
and manual acceptance. Official archive notices are preserved, but complete
corresponding sources and redistribution review are not claimed complete.
Do not use this supplier as a release replacement or downgrade saved profiles.

## 性能差の是正（2026-11-05）

- ブラウザーの `BrowserHWAccel` をモジュール初期化前にOBS private dataへ渡します。未設定は有効、保存済みの無効設定は保持します。保存済みプロセス優先度もbackend起動時に適用します。
- 簡易出力は実際に登録されたエンコーダープロパティに合わせ、NVENCの `preset2`、QSVの `target_usage`、AMFの現行／旧キー・型を適用します。旧NVENCプリセットは新規既定値で隠さず、旧設定のフォーム表示・保存も維持します。詳細出力のJSONはそのまま渡します。
- 独立した簡易NVENC録画はtexture版を優先し、実初期化に失敗した場合はFFmpeg版へ切り替えます。音声・コールバック接続前に候補を解放して切り替え、配信・明示ID・出力パス／mux失敗は再試行しません。stockの詳細出力リスケールではtextureエンコーダーのGPUスケールAPIも設定します。
- stock起動時と同じ映像設定の再適用は、出力が非activeの場合のみnative resetを省略します。FPS形式のメタデータは更新し、設定変更やactive出力のガードは省略しません。
- bridgeの性能ポーリングを同期IPC 5回から1回にまとめます。OSN経路は従来どおりです。Windows libobsの連続CPU計測で非有限値が出た場合は最後の有効値を保持します。
- 自前の `.node`／backendはRelWithDebInfoで `/O2`・`/Ob2`、Release／RelWithDebInfoで非増分リンクと `/OPT:REF`・`/OPT:ICF` を使います。PDBは保持し、外部供給のOBS DLLは変更しません。

設定／プロパティgetterの永続キャッシュは追加していません。OBSイベントだけでは外部更新・動的プロパティ・削除を完全に同期できず、古い値を返す危険があるためです。返却する設定は独立したJSONスナップショットにし、呼び出し側による破壊を防ぎます。

**動画キャッシュの差は未解消です。** stockにも `ffmpeg_source` の内部 `full_decode` とstingerのRAMプリロードがありますが、全デコードした映像・音声を保持し、Streamlabs互換の自動予算管理ではありません。通常の動画へ一律に有効化するとメモリ上限・停止応答を保証できません。`caching: true` は引き続き明示的に拒否します。解消には上限・キャンセル・フォールバック・AV同期を備えた別実装が必要です。

今回の検証では公式構成のビルド、アプリ型検査、関連Jest 5スイート222件、変更TSのESLintが成功しました。CTestは通信、adapter、エンコーダー設定、起動設定、ソース、イベント、映像、音声、設定、サブストリーム、トランジション、DLL画素／音声、性能APIの13対象が成功しました。NVENC実機初期化／GPUリスケールの性能比較は未実施です。NVIDIA非搭載環境では現行NVENCフォームが未登録エラーになることを確認し、旧設定のフォーム回帰はGPUなしで検証しました。

`source-facade-libobs` は再実行で成功する場合もありますが、video-onlyの停止直後の再開で再現する失敗が残ります。公式media-playbackの停止完了前にrestartすると、遅れて到着する停止コールバックが再生状態を上書きできる経路があり、テストの待機・再送で隠していません。回帰全体の成功／OSNとの速度同等は未達です。

### 停止完了待ちの調査（2026-11-06）

OBS 30.2.3のソースで、公開APIによる通常のstop完了待ちが可能か確認しました。`obs_source_media_stop()` は操作をキューへ投入します。video tickがpluginのstop関数を呼んだ後に `media_stopped` signalを出しますが、pluginは内部workerへresetを要求して `STOPPED` にするだけで、workerの完了を待ちません。そのためAPI応答、`STOPPED`、`media_stopped` のいずれも内部停止完了の保証にはなりません。

workerのreset末尾にある停止callbackは、状態が `STOPPED` のままなら `media_ended` を出しません。restartが先行して `PLAYING` になると、その古いcallbackが `ENDED` へ上書きできる経路があります。再生時刻やgraphics taskの完了もworkerの完了を保証しません。固定sleepや再送は同期保証の代用として採用しません。

公式DLLを維持する別案として、ローカルファイル設定の一時更新で旧decoderを破棄し、workerのjoin後に出る `update` signalを待って設定を復元する方法はソース上の候補です。ただし通常のstop待ちではなくdecoderの再初期化であり、設定の一時変更、追加のファイル再オープン、初期化コスト、並行操作との競合を伴います。実装・実行検証はしておらず、透明な対処として採用していません。

調査できたOSNソースもstop／restartをOBS APIへ渡すだけで、内部停止完了を待ちません。Streamlabs 30.2.4sl41の通常のmedia-playback経路にも同型の停止callback処理があります。ただし保存されたOSNソースと配布版0.25.56の完全一致、および配布OSNでの同条件の再現は未確認です。N Air側の実装不足や公式OBS固有の退行とは断定せず、現行の委譲方式を維持します。停止完了待ち、decoder再作成、DLL修正は追加しません。断続的なテスト失敗は未解決の検証事項として残します。

この検証はビルドディレクトリを使用し、通常の `obs-bridge-stage` は更新していません。実アプリで変更を試す前に選択中の構成をcompile／再ステージしてください。

## ローカル検証結果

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
別画面を自動取得しません。Streamlabs構成の初期化順序は変更しません。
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
既存のStreamlabs／ソースビルドupstream構成は残してあります。

# OBS bridge の opt-in 配布資産

通常の `package:*` は従来の obs-studio-node を使用します。bridge へ暗黙に切り替えません。
`NAIR_OBS_BACKEND=bridge` を明示した electron-builder の構成だけが、既存の build 済み資産を検証してコピーします。
この処理は SDK / 依存物の取得・インストール・CMake / native build を行いません。
アドオンは通信専用 N-API、libobs は別プロセス `obs_backend.exe` です。

### native ソースの構成

`native/obs-bridge/src/` の `backend.cpp` は初期化・終了、参照管理、リクエストの振り分けを担当します。
通信フレームは `backend-protocol`、フェーダーは `audio-faders`、映像設定の変換は `video-settings`、
ソースプロパティの JSON 変換は `source-properties` に分離しています。
ソース・シーン・映像の所有権と解放順序は backend が維持し、フェーダーも終了処理の同じ位置で明示的に解放します。

## E2E / unit の実行

従来の `pnpm test` は OSN がデフォルトです。両経路の切り分けでは全件実行せず、
まず同じ1件を以下のように実行できます。アプリ資産は事前に `pnpm run compile` で更新してください。

```powershell
pnpm run compile-tests
node bin\test-e2e.js osn --test-name-pattern '^Duplicate scene$' test-dist\test\e2e\scenes.js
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
テスト終了まで lease を保持します。配置・検証が失敗した場合は OSN へフォールバックしません。
ChromeDriver へは bridge の明示的なパスと manifest ハッシュのみを追加で渡し、
通常プロファイルや認証用環境変数は引き継ぎません。プロファイルは従来どおりテスト専用です。
Windows の COM / DirectShow 処理に必要な `SystemRoot` / `WINDIR` と、
一時ファイル用の `TEMP` / `TMP` は両経路で引き継ぎます（環境変数名の大小文字は区別しません）。
bridge の stderr はテスト専用プロファイルの親ディレクトリに `obs-backend-stderr.log` として保存し、
正常終了時はプロファイルと一緒に削除します。起動失敗時は調査用に残しますが、秘密情報を含む可能性があるため共有しないでください。
起動途中の失敗でもテスト用プロセスを終了し、強制終了処理の完了を待ちます。
WindowsNative はこの入口では有効にしません。
2026-11-04 に本家30.2.3＋bridgeで `Duplicate scene` の単独実行が成功しました。
これは全 E2E や録画・配信の受入検証を代替しません。

## 別PCでの開発ビルド

Windows x64、Git、Node.js 24（24.14.0以降）または26 / pnpm、Visual Studio 2022以降の
「C++によるデスクトップ開発」（Windows SDK、CMake、Ninja）と、個別のコンポーネントの
**MSVC v143 14.44（VS 2022 17.14）x64/x86 ビルドツール**、
VS Code の CMake Tools 拡張を準備します。認証や Visual Studio の導入はセットアップが変更しません。
PowerShell 7 / pnpm から実行する場合も、native コマンドは Windows PowerShell 標準の
モジュール検索パスを子プロセスに引き継ぎます（PC全体の環境変数は変更しません）。

```powershell
pnpm install
pnpm install --dir bin
pnpm run native:setup
pnpm run native:compile
pnpm run native:start
```

`native:setup` はネットワーク取得を明示的に行う入口です。固定 OSN 公開配布物、
固定 OBS 原典、対応 obs-deps、JSON / 固定 Node 24.22.1 SDK を検証して
`.local\obs-bridge-inputs` に準備します。OSN の Node addon / client は bridge の実行には使いません。
取得物や生成した絶対パスは Git 管理しません。既存の手作業 SDK や個人の会話セッション資産は不要です。

取得済みの入力はハッシュ等を検証して再利用し、毎回ダウンロードしません。
メインの Streamlabs 版は従来どおり `native:setup` / `obs-bridge-local` / `build-portable` を使います。
入力は `.local\obs-bridge-inputs`、ビルド先は `native\obs-bridge\build-portable` です。
本家の検証用入口は `native:setup:upstream` とし、入力を `.local\obs-upstream-30.2.3-inputs`、
ビルド先を `native\obs-bridge\build-upstream-30.2.3-ninja` に分離します。
setup の成功後だけ `.local\obs-bridge-selection.json` に選択を保存します。失敗時は以前の選択を維持します。
共通の compile/start/test はこの preset / ビルド先を参照します。
配置処理 `bin\obs-bridge-package.js` が供給元の配置を検証し、開発と electron-builder の両方へコピーします。
選択ファイルがない場合のみ従来の portable 設定を使い、選択済み構成が未ビルドでも別構成にフォールバックしません。
本家 30.2.3 は原典無改造での実験構成です。機能互換・配信・パッケージの受入検証は未完了です。
本家 setup の manifest 照合は LF/CRLF のみを正規化し、以前の CRLF ハッシュも受け入れます。
内容変更、取得バイナリやソースの改変は引き続き拒否します。

以下の起動・CTest の証跡は以前の **OBS 33.0.1** 構成に対するもので、30.2.3 の検証結果ではありません。
30.2.3 は Streamlabs 30.2.4sl41 が取り込んだ共通基盤（commit
`144599fbff18e348652ccadfc3ca08794a03d970`）に揃え、版アップの影響を比較に混ぜないため選択しました。
公式 `buildspec.json` の 2024-05-08 obs-deps / Qt6、CEF 5060 revision 3 を使用します。
33 の入力・ビルドは保持し、30 の setup と namespace/ownership のオフライン検査は成功しています。
ホスト VS 2026 の MSBuild では v143 PlatformToolsets が未登録のため MSB8020 となりましたが、
Ninja とインストール済みの MSVC 14.44 / Windows SDK 10.0.26100.0 を固定して解消しました。
クリーン configure では、plugin 判定用の Visual Studio platform が Ninja の `try_compile` に
渡る問題があったため、コンパイラ検査中だけ互換変数を解除します。取得した原典ソースは変更しません。
30.2.3 の CMake Tools 全 default target ビルドと `pnpm run compile` は終了コード 0、
setup・runtime 関連ガード、upstream-adapter / video-facade CTest、
`-WindowsNative -CheckOnly` は成功しています。
全 CTest では substream が失敗しましたが、関連修正後のビルドと substream-libobs の再テストは成功しました。
2026-11-04 のコミット前確認で runtime-layout / upstream-adapter / substream-libobs は成功しました。
outputs-libobs は8件中3件（接続失敗後の再試行・録画の音声維持・トランジション）が成功し、
リプレイバッファの5件は本家 adapter の明示的な未対応エラーで失敗しました（専用出力実装前の結果）。
その後、本家ソースを変更せず、backend 内に `nair_replay_buffer` 出力を追加しました。
エンコード済みパケットを先頭キーフレームから時間・容量制限で保持し、同梱 FFmpeg ライブラリで
非同期保存します。削除は GOP 単位なので、次のキーフレームまでは時間・容量上限を一時的に超え得ます。
既存の `save` / `get_last_file` と `writing` / `wrote` / `writing_error` 契約を維持します。
保存中の停止・終了は mux 完了を待ち、失敗したファイルは除去し、最後に成功した保存先だけを返します。
FFmpeg の割り込み期限は35秒で、backend の45秒終了予算を超えた場合の強制終了経路は維持します。
本家の既存 `replay_buffer` や Streamlabs 構成の出力は変更しません。
専用出力追加後の CMake Tools default ビルドと outputs-libobs（10ケース）は成功しました。
連続保存、保存中の停止・再開／backend 終了、失敗後の再保存、MP4での録画同時実行、
複数音声トラック、時間制限、音声同期を確認し、保存ファイルを ffprobe / ffmpeg で検証しています。
substream-libobs / outputs-transition-libobs / upstream-adapter / runtime-layout も成功しました。
これは全 CTest、全コンテナ／ハードウェアエンコーダ、実アプリのリプレイ操作の受入確認を代替しません。
30.2.3＋WindowsNative は隔離プロファイルで N Air ウィンドウの応答、backend の起動、
ビルドした本家 `obs.dll`（ファイルバージョン 30.2.3）のロードを確認しました。
アプリ側に残っていた 33 用の配置・provenance 検証を 30.2.3 に揃え、
型チェックと runtime-owner の関連テスト8件、アプリ再コンパイルは成功しています。
通常のウィンドウ閉じる操作で shutdownComplete（約0.45秒）と終了コード0を確認し、
終了後の Electron/backend 残留と backend クラッシュダンプはありませんでした。
実素材のプレビュー描画、録画・配信、配布版の受入検証は未実施です。
30 のランタイムは標準の `obs-plugins/64bit` と `data/obs-plugins` 配置で読み込みます。
追加 DLL の同梱・配布受入検証は今回の版変更では完了扱いにしません。

2026-11-04 に既存 OSN 側の RTVC plugin / VVFX / oneMKL 計21ファイルを本家のローカル runtime へコピーし、
コピー元と stage の SHA256 一致、通常プロファイル起動で stage 配下からの実ロード、正常終了を確認しました。
oneMKL は既存キャッシュ archive の19 DLL とコピー元の SHA256 一致も確認しています。
その後、RTVC 資産の自動配置を本家構成にも実装しました。setup と CMake configure は
`rtvc-inputs.json` に固定した OSN package の21資産のサイズ・SHA256を検証し、
本家 runtime の install 後に共通 `deploy-mux-rtvc.ps1 -Upstream` で配置します。
OBS core は無改造の本家のまま、RTVC plugin / VVFX のみ `obs-plugins\64bit` に追加し、
oneMKL 19 DLL は `bin\64bit` に配置します。入力取得は既存 pnpm install に任せ、build はダウンロードしません。
`rtvc-provenance.json` は本家 obs.dll、固定入力、配置スクリプトのハッシュを記録します。
E2E・通常起動・electron-builder の共通配置処理は receipt と全21資産を必須として検証し、
欠損・改変時は起動・配布処理を止めます。stage への手動コピーは不要です。
本家 CTest `rtvc-upstream-runtime`（資産・libobs imports・入力拒否）と
単独 E2E `rtvc Adding and removing source` は成功しました。
clean rebuild、実マイクの音声変換、配布版の再受入は未検証です。
追加資産の配布許諾・notice の最終確認は従来どおり未完了で、`releaseReady=false` を維持します。
`pnpm run compile:production` と `NAIR_OBS_BACKEND=bridge` 指定の local electron-builder は終了コード0で、
署名なし Windows x64 NSIS インストーラーを作成しました（既存依存を利用し、package:local の依存 install は省略）。
展開済み配布資産の backend metadata・manifest・全ファイル SHA256、OBS / RTVC / VVFX / oneMKL の同梱を検証済みです。
インストーラーの実インストールとパッケージ版の実起動は未検証です。`releaseReady=false` は維持します。

以前の33構成では CMake ビルド、runtime-layout / preview-resources /
upstream-adapter / transport / backend-crash-dump と Windows addon 関連4件の CTest を確認済みです。
Windows addon は multi-config generator でも起動スクリプトが参照するビルド直下へ出力します。
アプリの開発コンパイル、型検査、スポイト・起動改善・クラッシュ監視等の関連7スイート88件、
`-WindowsNative -CheckOnly` による本家構成の起動前検査も成功しています。
取り込み後の本家構成＋WindowsNativeは、新規隔離プロファイルで N Air ウィンドウと backend の起動、
通常のウィンドウ閉じる操作による正常終了（exit 0）を確認しました。
終了後の Electron/backend 残留とクラッシュダンプはありませんでした。
これは実素材のプレビュー描画・スポイト実操作・録画・配信・配布版の受入確認を代替しません。

`native:compile` は選択した preset で CMake Configure → Build を行い、
共通配置処理で `.local\obs-bridge-stage\resources\obs-bridge` を更新してから
`pnpm run compile` で画面側を構築します。取得処理は行いません。
`native:start` は通常、既存 stage の全資産を検証して再利用します（ビルド・取得・再コピーなし）。
初回、配置 receipt がない旧 stage、選択したビルドディレクトリの変更時のみ再配置します。
`.obs-bridge-stage.json` に配置元と manifest ハッシュを記録し、欠損・改変した資産は起動を拒否します。
同じビルドディレクトリでの native 更新は `native:compile` または `native:start -RefreshStage` で反映します。
CMake Tools で個別に再ビルドした場合も `-RefreshStage` が必要です。
E2E と配布処理は従来どおり入力を検証して新しく配置します。
`dist` やビルド直下からの起動・フォールバックは行いません。
本家は `runtime\bin\64bit` に backend / obs.dll、`runtime\data` / `runtime\obs-plugins` に
標準資産を保持し、portable は従来の `runtime` 直下配置を保持します。
追加 DLL・ブラウザ資産・license・provenance を含め、実ビルドの runtime 全体を残します。
供給元の固定 source/tag/submodule、取得物の inventory / archive hash と runtime provenance を検証し、
配布時と同じ manifest の全ファイルハッシュ・余分なファイル検査を実行します。
アドオン読み込み前および backend の再生成前にも全配置資産を検証します。
`-BuildDirectory` は配置元、`-WindowsNative` は配置済み Windows addon の opt-in、
`-ProfilePath` は保存先隔離、`-CheckOnly` は検査のみ（必要時のみ配置、起動・プロファイル作成なし）、
`-RefreshStage` は配置の明示更新です。通常の再利用時は配置元の source/archive 検証を繰り返しません。
起動中は `.obs-bridge-lease` を保持して並行更新を拒否します。検証した別ツリーを rename で交換するので、
古い不要ファイルは引き継ぎません。途中失敗時は起動せず、以前の stage にフォールバックしません。
異常終了後は lease に記録された PID の終了と stage を確認してから lease を手動で除去してください。
`.obs-bridge-pending` / `.obs-bridge-previous` が残った場合も自動修復・起動は拒否します。
この配置は配布受入・録画/配信互換・不足 DLL の新規取得を代替しません。
入力やツールの場所が変わった場合は setup を再実行してください。
通常の `compile` / `package:*` は native bridge を構築しません。
ビルド後の `pnpm run native:test` は生成した preset の CTest を全件実行します。
通信、ソース、映像・音声、録画・replay・transition、Electron連携、セットアップ検証を含みます。
取得・ビルドは行わず、失敗またはテスト0件の場合はエラー終了します。
OBS/GPU資産の競合を避けるため直列実行し、失敗時の出力を表示します。
対象を絞る場合は `pnpm run native:test -TestRegex '^transport$'` と指定できます。
独自presetは `native:compile` / `native:test` の `-PresetName 名前`、起動先は `native:start -BuildDirectory パス` で指定します。
個別の native 再ビルド・CTest は CMake Tools でも実行できます。
ビルド先は `native\obs-bridge\build-portable`、libobs / w32-pthreads / image-source は固定原典から
ローカルパッチ付きで構築し、それ以外の plugins / graphics / helpers は OSN 配布物を利用します。
本家 OBS 全体のソース再構築や、異なるコンパイラ間の bit-for-bit 再現性を保証するものではありません。

```powershell
pnpm run native:start -CheckOnly
pnpm run native:start
```

起動・CTest・bridge の opt-in packaging は同じ CMake 構成の runtime を選択します。
`native:start` は既定で普段の N Air 保存データ（シーン・設定・ログイン情報）を使用し、
設定変更も同じ保存先に書き込みます。引き継いだ `NAIR_CACHE_DIR` は既定起動では無効にします。
検証用に隔離する場合は明示的に指定します（実際の保存先は指定先の `nair-client` 配下）。

```powershell
pnpm run native:start -ProfilePath .local\nair-obs\manual-profile
```

### 起動時のカメラ設定補完

シーン復元時のカメラ設定補完は OSN / bridge 共通で、`video_device_id` が未設定または空の
ソースだけを対象にします。設定済みソースでは、補完のためのデバイス列挙・設定フォーム取得を
行いません。未設定ソースは従来どおり先頭デバイスで補完します。
これは不要な起動時取得を省く変更で、DirectShow の列挙自体を高速化するものではありません。
デバイスIDが設定済みでも、そのデバイスの接続・映像取得を保証するものではありません。

### 起動時の映像設定適用

OSN / bridge 共通で、映像コンテキストの初期化時に保存設定の補完・初回適用・読み戻しを行います。
その読み戻し値とサービスの状態が一致する場合は、直後の重複した映像設定適用を省きます。
異なる場合は従来どおり再適用し、保存設定とグローバル値の更新は維持します。
初回の libobs 映像初期化や、設定変更時の映像設定適用を省くものではありません。

### bridge のクラッシュ監視とローカルダンプ

bridge 起動では旧 `crash-handler` をロード・起動せず、Electron main が main/child renderer の
異常終了を監視して再起動・終了を案内します。同時に複数の画面が停止しても案内は一度だけです。
renderer が所有する Windows Job Object により、renderer 終了時は backend とその子プロセスも終了します。
backend との通信切断は既存の IPC 監視で検出します。再起動を選ぶと、切断済み libobs の保存・解放を
待たずに終了するため、未保存の変更は失われる場合があります。旧 OSN 起動の監視経路は維持します。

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

### Windows 機能の実験的な置き換え

共通 native ビルドは、OBS 通信用 `obs_bridge.node` とは別に、libobs に依存しない
`nair_windows.node` を構築します。Windows 標準 API によるキー押下・解放、カーソル座標、
画面ピクセル取得を提供し、キー監視と登録 callback は main プロセスが所有します。
明示指定時だけ新 addon を利用します。指定した addon のロード失敗はエラーにし、旧実装へ暗黙に戻しません。

```powershell
pnpm run native:start -WindowsNative -ProfilePath .local\nair-obs\windows-profile
```

Windows addon のソース・テスト・CMake 定義は `native/windows-addon/` に分離しています。
OBS bridge はこのプロジェクトを `add_subdirectory` で組み込み、既存のビルド・起動コマンドと
`build-portable/nair_windows.node` の出力先を維持します。Node/Electron SDK と MSVC を指定すれば、
Windows addon の CMake プロジェクト単体でも構成でき、OBS SDK は不要です。
両 addon の Node-API ロード補助は `native/common/delay_load.cpp` を共有します。

このモードではホットキーと画面のスポイトを新 addon に切り替えます。
Electron EyeDropper は使用せず、Windows のデスクトップからカーソル位置の色を取得します。
他アプリのウィンドウも選択対象とし、プレビューは最前面・非アクティブで表示します。
左クリックで確定、Esc で取消し、画面破棄・renderer 終了時にも選択を中断します。
選択セッションは main が所有し、終了済みセッションの取消・遅延コールバックは無視します。
通常のデスクトップが対象です。UAC のセキュアデスクトップやキャプチャ保護された内容の取得は保証しません。
Windows addon 関連の CTest 5件（実デスクトップ採色・色選択・入力・Node addon・Electron remote）を確認しています。
実デスクトップ試験は所有する既知色ウィンドウだけを採色し、実プレビューの最前面・非アクティブ表示、
プレビューとの重なり除去、取消・再開始・資源解放を確認します。カーソル移動・グローバル入力注入・画像保存は行いません。
この試験ではフック入力をローカル通知に置換するため、実マウス・Esc の手操作は別途確認が必要です。
隔離プロファイルの実 N Air でも製品 addon のスポイト開始・停止を3回繰り返し、
停止後のコールバックが反映されないことと正常終了を確認しました。
通常プロファイルの実 N Air を bridge + `-WindowsNative` で起動し、ユーザーによるスポイトの実操作確認を得ています。
この実行も正常終了し、Electron / OBS backend の残留はありませんでした。
他アプリ上での詳細な操作条件、複数画面・混在 DPI・HDR は追加の手動確認が必要です。
`-WindowsNative` を省略した起動は従来のキー・色取得経路を維持します。
起動スクリプト終了時には、変更した環境変数を元に戻します。

キー・色・クラッシュ監視の既存 native 依存パッケージはまだ削除していません。
フォント列挙・フォントファイル解析は通常起動も含めて新方式を使い、`-WindowsNative` の指定は不要です。
インストール済みフォントは Windows の WPF API で列挙し、フォントファイルの情報は JS で解析します。
フォント一覧の取得には Windows PowerShell と WPF が必要です。
旧実装との比較では、このPCの449書体で family/style/weight/italic/oblique が一致し、
240フォントファイルで family/subfamily/italic/bold が一致しました。
型検査、フォント関連6スイート41テスト、開発ビルドを確認しています。
隔離した実 N Air を `-WindowsNative` なしで起動し、449書体・262ファミリーの列挙、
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
クラッシュ監視の置き換えと配布パッケージへの Windows addon の組み込みは、この段階の対象外です。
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
通常の `pnpm start` は従来の OSN のままです。旧手動 build を起動する場合は
`-BuildDirectory native\obs-bridge\build` を明示し、その構成も再configureしてください。
別PCへのコピーには取得物や cache ではなく、clone とセットアップをやり直してください。

セットアップは動作確認済みの MSVC 14.44 を選択し、未導入なら停止します。
MSVC 14.50 ではビルドは成功しても fade/cut 録画が全黒になる事象を確認したため、
最新コンパイラへ暗黙に切り替えません。
同一PCの新規入力 + MSVC 14.44 構成では native build、起動前提チェック、
対象 CTest 9件（録画・replay・fade/cut・ソース・表示・通信を含む）が成功しています。
物理的な別PCでの clone/build は未検証です。

## 入力と検証

既定の入力（環境変数で絶対パスに変更可能）:

- `NAIR_OBS_BRIDGE_BUILD`: `native\obs-bridge\build-portable` (`obs_bridge.node`, `obs_backend.exe`)
- `NAIR_OBS_BRIDGE_RUNTIME`: 上記の `bridge-runtime-path.txt` が指定する runtime（portable preset では `mux-core-runtime`）。旧構成でこのファイルがない場合は `mux-runtime`
- `NAIR_OBS_BRIDGE_SDK_SOURCE`: `.local\obs-bridge-inputs\obs-source` (既に取得済みの原典)
- `NAIR_OBS_BRIDGE_DEPS`: 取得済み obs-deps 展開先。未指定なら `build\mux-sdk\CMakeCache.txt` の
  `FFMPEG_avcodec_INCLUDE_DIR` の親を使用します。今回の build は `C:\work\n-air-obs\build\video-deps` を参照。
  cache がない場合は未取得として manifest に記録します。指定先が欠落・空なら失敗します。
  ローカル build が明示的に参照する外部 directory 以外を探索せず、取得はしません。

固定原典は <https://github.com/streamlabs/obs-studio> の tag `30.2.4sl41`、
commit `a14a0c90dd99ddc25d3079362bc18f2282560518` です。
HEAD と tag を照合し、ライセンス原典は同 commit の Git blob と一致する必要があります。
`mux-sdk-provenance.json` の tag / commit / baseline hash / build DLL / mux helper / patch / wrapper hash を検証します。
異なる compiler で生成した DLL は reference hash との一致を要求せず、provenance との一致を要求します。
`OBS_MUX_BUILD_CORE_FROM_SOURCE=ON` は明示 opt-in で libobs+w32-pthreads を source 構築します。
加えて slideshow 所有権 patch を含む image-source を構築・検証して runtime に配置します。
portable 構成では生成した `bridge-runtime-path.txt` に従うため runtime の明示指定は不要です。
旧手動構成の生成物を配布する場合は `NAIR_OBS_BRIDGE_BUILD` と runtime / source を明示できます。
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

## 分離した plugins / helper ソース構築（部分 SDK、配布対象外）

`OBS_ENABLE_FULL_SDK` は既定 `OFF` です。既存 mux SDK / runtime / baseline へ書き込まず、
固定原典をオフライン clone した専用 source と専用 build を使います。
`Full` は現固定入力で構築できません。`Available` の成功は全 SDK / browser 再構築の成功ではありません。
現 wrapper は `Available` だけを実装し、Full は粗い欠落マーカーが揃っても、全 graph / x86 の
検証完了まで fail-closed に拒否します。自動 download / update / dependency copy は行いません。

準備例（Node PATH は `C:\nvm\v24.22.1` を先頭にし、Windows PowerShell 5.1 で実行）:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\prepare-full-sdk.ps1 `
  -SourceDir .local\nair-obs\mux-sdk-source -DepsDir C:\work\n-air-obs\build\video-deps `
  -OutputSource .local\nair-obs\full-sdk-source -ReportPath .local\nair-obs\full-sdk-evidence\available-inputs.json `
  -Scope Available
```

既存出力 / report は上書きしません。再実行には新しい分離 directory が必要です。
`-Scope Audit` は入力監査だけ、`-Scope Full` は不足一覧を report に保存して失敗します。
CMakeTools の専用 configure preset は `binaryDir=native\obs-bridge\build-full-sdk` とし、
次の cache variables を設定します（既存 default preset は変更しません）:

- `OBS_ENABLE_FULL_SDK=ON` / `OBS_ENABLE_MUX_SDK=OFF` / `OBS_FULL_SDK_SCOPE=Available`
- `OBS_FULL_SDK_SOURCE_DIR` / `OBS_FULL_SDK_INPUT_REPORT`: 上記準備済み source / report の絶対パス
- `OBS_MUX_DEPS_DIR=C:\work\n-air-obs\build\video-deps`
- `OBS_FULL_WINDOWS_SDK_VERSION=10.0.26100.0`: 実在する installed Windows SDK の明示指定

CMakeTools で `obs_full_sdk` target を構築します。各 build の前に `obs_full_sdk_verify` が
固定 HEAD / tag、wrapper / patch / buildspec、source / 展開済み deps 全ファイルの SHA256 と
inventory を照合します。`OBS_BUILD_NUMBER=1` を固定しますが、異なる toolchain の
bit-for-bit binary 再現性は主張しません。成功後の証跡は次で新規 directory に記録します:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\record-full-sdk.ps1 `
  -InputReport .local\nair-obs\full-sdk-evidence\available-inputs.json `
  -BuildDir native\obs-bridge\build-full-sdk\full-sdk -OutputDir .local\nair-obs\available-sdk-final-artifacts
```

recorder は入力再照合、必須 core / graphics / plugins / x64 helpers、build cache の source / scope を
検証し、DLL / EXE / LIB のコピー前後 hash、入力 report、許可した build 設定を保存します。
`provenance.json` は `status=built-partial-sdk` / `complete=false` です。
展開済み deps tree の hash は検証しますが、元 archive の同一性は別途未検証
（`dependencyArchiveVerified=false`）。SHA256 は署名・出所証明の代わりではありません。
これは **配布可能 runtime ではなく部分構築の証跡** です。resources / 外部依存 DLL / license の
配布完備性、browser、x86、desktop UI、scripting は未受入であり、既存 package 接続に使いません。

### 現固定入力の不足と実績

Windows 対象の未初期化 gitlink は11件です。commit は準備 report に固定値で保存します:

| source                    | 固定 commit                                |
| ------------------------- | ------------------------------------------ |
| mediasoup-connector       | `55a3aaeaeed4e8bc7849de0022ed304a4774ae0d` |
| motion-effect             | `5e83933a2454ed74b601c03575f5edc2e9938f10` |
| obs-browser               | `1e56b6b49ca0ea3fb6c539d03e925a063207cd58` |
| obs-ndi                   | `cb4d3776f81f58a99fc327f56261e2813b2ee902` |
| obs-openvr                | `830a9f003db04eeb8d8459613ee748f15320691a` |
| obs-outputs/ftl-sdk       | `d0c8469f66806b5ea738d607f7d2b000af8b1129` |
| obs-websocket             | `56865bb928f92dc7c85dee9772b06e03f5e38bec` |
| sl-vst                    | `87e337a70a7ee3e3fdc6f21fb740004a5f306577` |
| slobs-virtual-cam         | `705be3ee724f1a34f03d1c8527a5c7320603a569` |
| win-dshow/libdshowcapture | `792892659bdc55eaca85aad1c87ef484d737e7af` |
| win-spout                 | `09c4f7fea9194eae51cc64eac3a2eecc4bf97a22` |

固定 deps には Qt6Config.cmake / cef_version.h / libcef.lib / libvlc.lib / libfdk-aac.lib がありません。
buildspec の Windows-x64 archive pins は prebuilt `2024-09-10v4`:
`2c09490bffb8f896cf4ce8db4e50779455705d7566b3662c76a37d20866d2397`、
qt6 同 version: `b91f0d0ea2ebbbd006a5a1a0bf82a0ffaec24282cfe75a095c3a4ba4b47f7714`、
CEF `5060` revision `3`: `7480e9ed5688e09919db67237d130eef9a4c24df32ba2a7b8a5587de45ff8e69`。
その他 buildspec pins も report に保存します。未取得 submodule の NDI / OpenVR / mediasoup 等の
推移的依存は未確定で、この一覧を完全な不足依存一覧とは扱いません。
`obs-qsv11` は実 compile で MSVC ATL `atlbase.h` 不足により失敗したため除外しました。
DeckLink は IDL generation 未検証、x86 capture helper は専用 inputs / toolchain 未検証です。

CMakeTools `obs_full_sdk` の実 source build 成功範囲:

- libobs / w32-pthreads、D3D11 / OpenGL / WinRT graphics
- 13 plugins: coreaudio-encoder, image-source, obs-ffmpeg, obs-filters, obs-outputs, obs-text,
  obs-transitions, obs-webrtc, obs-x264, rtmp-services, text-freetype2, win-capture, win-wasapi
- x64 graphics-hook / get-graphics-offsets / inject-helper、ffmpeg mux / encoder test helpers
- 最終証跡は `.local\nair-obs\available-sdk-final-artifacts` の72 DLL / EXE / LIB。
  rundir のコピーを含むため72独立 target ではありません。helper の capture 実行はしていません。

CMakeTools `full-sdk-setup` CTest は6件成功（2.30秒）。追加した実入力 negative fixture を含む
`node --test native\obs-bridge\tests\full-sdk-setup.test.cjs` は7件成功
（`OBS_FULL_SDK_TEST_REPORT` と `OBS_MUX_SOURCE_DIR` を明示）。wrapper / source / deps hash 改変、
missing outputs、既存準備 report の上書き拒否、Full 拒否を確認しました。
最終 default `obs_mux_sdk` 再構築 / deploy は成功し、preset / settings は原 byte に復元しました。
本部分 SDK 作業から baseline / default runtime を置換していません。

## asar 外の配置と main 接続

`resources\obs-bridge` に addon、`runtime` 全体、`licenses`、`package-manifest.json` を配置します。
backend は `runtime\obs_backend.exe` として配置します。固定 libobs は録画 / Replay 用の
`obs-ffmpeg-mux.exe` を backend 実行ファイルと同じ directory から探すため、両者を同じ場所に保持します。
既存 OSN node_modules / assets / LICENSE の構成は変更しません。PDB や既存 resources も削除しません。
コピーは electron-builder の共通 `afterPack` から実行し、すべての派生構成に適用します。
`extraMetadata.nairObsBackend=bridge` と `nairObsBridge={directory:'obs-bridge',manifestSha256:...}` を app package.json に保存します。

main は window 作成前に次を呼びます（main 接続はこの module の呼び出し側の責務）:

```js
require("./bin/obs-bridge-package").configurePackagedBridgeEnvironment(
  process.resourcesPath,
  require("./package.json"),
  process.env,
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

manifest の `licenseReview.releaseReady=false` は未受入を明示します。bridge opt-in 構成では
`publish` と更新 channel の公開を無効化し、ローカル検証用に限定します。
この module は法的な配布許可を認定しません。原典だけでは依存ライセンスの完全性を保証できないため、
上記を解消してレビューするまで public release してはいけません。

### Windows 製品 SDK の固定入力復元と ProductPinned 部分構築（complete=false）

`patches/full-product-inputs.json` は既存 N Air baseline に対応する **24 plugin source
ディレクトリ＋x64 helpers** の完了基準案です。`motion-effect` → `motion-transition.dll`、
`sl-vst` → `obs-vst.dll`、`obs-openvr` → `win-openvr.dll` のように source 名と成果物名は
異なります。これは全 upstream optional plugin の構築や配布可能性を宣言しません。
obs-websocket / FDK / slobs-virtual-cam / desktop UI / scripting は明示的に別範囲とし、
baseline の `obs-virtualcam-module64.dll` は **win-dshow** graph に含めます。
x86 hooks/helpers は独立 source/build と固定入力で別途受け入れます。

承認された公開入力取得では原典を変更せず `.local/nair-obs/full-product-source` へ clone し、
Windows gitlink 11 件と推移 gitlink 5 件を固定 revision へ復元しました。
prebuilt / Qt6 / CEF / libmediasoupclient / WebRTC / gRPC / OpenSSL の計 7 archive
（592,704,515 bytes）は固定 `buildspec.json` の SHA256 と一致し、分離 cache/deps へ
保存・展開済みです。Windows 同梱 `tar.exe` で zip / 7z を展開でき、追加 tool install は不要でした。
既存 VS18 の MSVC 14.50.35717 には ATL があり、installer / 管理者操作は不要です。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\audit-full-product.ps1 `
  -SourceDir .local\nair-obs\full-product-source `
  -CacheDir .local\nair-obs\full-product-cache `
  -ReportPath .local\nair-obs\full-product-evidence\product-audit.json
```

結果: **16 固定 submodule / 7 archive 検証成功**。audit はネットアクセス・build・deploy を行わず、
既存 evidence を上書きしません。`complete=false` / `fixed-inputs-verified-full-build-blocked`
を記録します。既存 Full wrapper の拒否条件は解除していません。

全必須 target の Full 完了を阻む来歴不足（VLC は plugin compile を阻害しません）:

- **VLC 3.0.8**: 固定 buildspec が要求する SHA256
  `91f589ef69fce51645a3ecbb215b405c98db7b891479474ec3b5ed3b63c25e4a` に対応する
  archive が不明です。公式 win64 `.7z`（36,602,941 bytes）は
  `0e783f6d60100e10b17e135479ffd1b5ecf8acfb76c10e0f58da29f6132fc603` で不一致のため
  **未展開・不採用**。公式 zip/exe/msi の SHA256 sidecar と win32 全形式も不一致でした。
  正しい原典 archive の特定、または互換性・license をレビューした明示 pin 修正が必要です。
- **OpenVR**: 固定 plugin の CMake が `ValveSoftware/openvr` の mutable `master` を取得します。
  過去製品が使った commit は原典 manifest にありません。公開 tag `v1.23.7` の
  `71d9fc02d657eaa71621dd734c5eb147206f729e` は候補調査のみで、まだ採用していません。
- **VST helper Crashpad**: 固定 plugin 記載の `bd479a12-dec-2022-x86_64.tar.gz` は公開取得成功。
  実測 SHA256 は `a26a266ab530f7d37b2a275343bee00135282eb493d9db27e2b8a6a9ff95acc9`
  （8,055,773 bytes）。上流 `URL_HASH` が無いため、これは取得物の固定用実測値であり
  upstream manifest 認証済み hash ではありません。今回の `require_original_provenance` 方針では
  実測 hash の採用・推測 revision の選択は禁止し、原配布の認証済み hash / revision 回収まで保留します。

追加の固定 OSN 原典照合では、N Air `native-deps` の `osn0.25.56/repositories.json` が
OSN 0.25.56 を選択し、同 tag の commit は
`77cc08647ac7b3018e5064e7d9bda74f62d5c549`、workflow は `LibOBSVersion=30.2.4sl41`。
server CMake は libobs の `obs-plugins` をディレクトリごと install します。
配布 archive は GitHub release digest
`c80983ea672dbb9cd80e7b09c5e4a562b4083b8208f26ddc123c07a007b50333`
（217,278,681 bytes）。ここでは再取得していません。
固定 Windows plugin graph と実 installed OSN の双方に VLC / OpenVR / VST / VST helper があり、
個別 plugin を不要とする製品 manifest は見つかりません。黙って除外できません。

**VLC の構築阻害は解消可能**: SHA256 検証済み prebuilt archive に
`include/vlc/libvlc.h`（SHA256 `3dabef53e70a88e8b2d3ed22f6041d8558249b1a1cbeca3be43d79d682670d6d`）
と `libvlc_version.h`（3.0.8）が既にあります。固定 legacy `FindLibVLC.cmake` は header のみを
必須とし `VLC::LibVLC` を include-only INTERFACE target にするため、拒否した個別 VLC archive を
採用せず `vlc-video` を構築できます。runtime / license / 個別 archive identity の未受入は保持します。
公式 source tar.xz hash `e0149ef4a20a19b9ecd87309c2d27787ee3f47dfd47c6639644bc1f6fd95bdf6`、
`download.videolan.org` と `get.videolan.org` の公式 win64 7z sidecar も照合しましたが、要求値と不一致。

**残る具体的 Full 阻害は OpenVR pin**: 固定 plugin git tree には SDK gitlink / lock がなく、
OSN server / yarn.lock にも nested SDK revision がありません。既存配布 DLL の PE version は
2.12.14 であり、以前照会した v1.23.7 を互換 pin とする根拠もありません。
今回の方針では producer の原 checkout revision / attestations を回収する必要があります。
Crashpad は OSN server と VST helper が同じ固定 filename URL を使いますが、両方とも `URL_HASH` なし。
`bd479a12` は filename の短縮 revision であり完全 source commit の証明ではありません。
新 revision や取得時実測 SHA256 を採用せず、原配布来歴が判明するまで保留します。

#### 分離 offline ProductPinned 入口

`prepare-product-sdk.ps1` は検証済み原典・cache からローカル clone (`--no-hardlinks`) し、
16 固定 submodule、2 libobs patch、wrapper を分離 source へ適用します。原典・baseline は書き換えません。
source/dependency 全 inventory と wrapper/manifest/patch SHA256 を保存し、毎 build の
`obs_full_sdk_verify` が改変を拒否します。既存 output/report は上書きせず、入力内や
prepared source 内の report、reparse point を拒否します。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\prepare-product-sdk.ps1 `
  -SourceDir .local\nair-obs\full-product-source `
  -CacheDir .local\nair-obs\full-product-cache `
  -DepsDir .local\nair-obs\full-product-deps `
  -OutputSource .local\nair-obs\product-pinned-v4-source `
  -ReportPath .local\nair-obs\full-product-evidence\product-pinned-v4-inputs.json
```

独立 binaryDir の private preset で `OBS_ENABLE_FULL_SDK=ON`、`OBS_FULL_SDK_SCOPE=ProductPinned`、
`OBS_ENABLE_MUX_SDK=OFF` とし、上記 source/report と `OBS_FULL_PRODUCT_DEPS_DIR` を指定します。
`OBS_MUX_DEPS_DIR` は verified prebuilt `windows-deps-2024-09-10v4-x64`、
`OBS_FULL_WINDOWS_SDK_VERSION` は実インストール済み版を指定します。
MSVC 14.50.35717 の ATL include/lib が使える環境で、CMakeTools `ListBuildTargets` →
`Build buildTargets=['obs_full_sdk']` が成功しました。install/deploy はありません。
既存 default/mux-runtime を切り替えず、検証後 private preset/settings を元 byte に復元します。

22 plugins（24 のうち `obs-openvr` / `sl-vst` 以外）、6 helpers（7 のうち
`win-streamlabs-vst` 以外）に加え libobs / w32-pthreads / graphics を source build 済みです。
Browser frontend-api/page、QSV/ATL、decklink MIDL、win-dshow virtualcam も含みます。
legacy graph と固定 motion-effect/win-spout の property helper を限定互換 wrapper で接続し、
VLC include root は verified `include` に指定しました。
**obs-openvr は mutable SDK revision、sl-vst と win-streamlabs-vst は必須 Crashpad の認証済み
hash が無いため blocked** と target 別に記録します。黙って除外せず `complete=false` を維持します。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File native\obs-bridge\patches\record-full-sdk.ps1 `
  -InputReport .local\nair-obs\full-product-evidence\product-pinned-v4-inputs.json `
  -BuildDir .local\nair-obs\product-pinned-v4-build\full-sdk `
  -OutputDir .local\nair-obs\product-pinned-final-artifacts
$env:PATH = 'C:\nvm\v24.22.1;' + $env:PATH
$env:OBS_PRODUCT_SDK_TEST_REPORT = (Resolve-Path .local\nair-obs\full-product-evidence\product-pinned-v4-inputs.json).Path
node --test native\obs-bridge\tests\full-sdk-setup.test.cjs
pnpm exec eslint native\obs-bridge\tests\full-sdk-setup.test.cjs
```

provenance の各 built target は一意な成果物 path/SHA256、blocked target は理由を持ちます。
112 DLL/EXE/LIB entry は rundir copy も含むため 112 個の独立 source target ではありません。
CEF wrapper / Qt6 / WebRTC / mediasoup / OpenSSL 等は認証済み archive の prebuilt 入力です。
NDI/Spout SDK は固定 plugin tree の入力であり、これら依存自体を全て source rebuild したとは
主張しません。VLC plugin のみ headers で構築し、拒否 archive や VLC runtime は採用していません。
x86、redistributable/license、空環境・製品 runtime 受入、完全対応 source 提供は別の残件です。

追加検証: 上記 ProductPinned 実入力付き node test は **9 pass / 1 skip**（Available 専用実入力試験のみ skip）。
policy / criteria / blocked status / 理由改変、再準備、report overlap を fail-closed で確認しました。
既存 baseline `obs.dll` SHA256 `3e83122a...e4fcd34`、原典 status は保持します。
親の二重 init 拒否 / locale・categories 保持 assert 追加後に、CMakeTools `ListTests` →
`RunCtest tests=['source-facade-libobs']` を再実行し **1/1 pass、14.48 秒、total 14.50 秒、
result code 0、stderr 空**。fixture は編集していません。
