# OBS bridge の検証状況・受入計画と調査履歴

現行の操作手順は [開発者ガイド](development.md#ビルド起動検証の手順)、
構成・配布条件は [配布ドキュメント](obs-bridge-packaging.md) を参照してください。
この文書では現在の証拠・残件と、日付付きの過去の調査を分けます。

libobs の使用契約・ハードウェア切替・設定・シーン・出力・通信・旧 OSN 互換の静的監査所見は、
[OBS bridge・libobs 連携全体の監査台帳](obs-libobs-audit.md) に分離しています。
監査は継続中で、実機再現・修正完了を示すものではありません。

## 最新の検証結果（2026-11-18）

最新開発ブランチのマージ後、app 2229件、bin 461件＋統合17件、native 41件が成功。
`pnpm test` のE2E/APIは58件成功・1件skip・1件todo・失敗0です。
custom streamingは接続情報不足で未実施です。fresh offline strict buildと1881配布資産の検証、
新しいunsigned installer生成、unpacked配布exeの隔離起動／24ソース種別／main・child／
正常終了まで確認しました。インストール、実配信、hosted CI、Node 24、全機能受入は未完了です。
以前の設定保存1175とrename EPERMは原因未確定で、再実行成功を根本解決とは扱いません。
詳細は [配布・受入結果](./obs-bridge-packaging.md#最新の限定受入2026-11-18) を参照してください。
以下の日付付き記録は履歴です。

## 現在の受入残件とテストの限界

2026-11-18 時点。成功は実行した構成と対象に限定し、skip・未実施を成功へ読み替えません。

| 確認済み | 根拠と範囲 |
| --- | --- |
| アプリunit・型検査 | `pnpm run test:unit:app` 成功。142 suite、2229 passed、2 todo、25 snapshot |
| bin型検査・unit | `pnpm run typecheck:bin` と `pnpm exec jest --silent --config jest.bin-config.js --maxWorkers=2` 成功。10 suite、461件、16 snapshot |
| bin統合 | `pnpm run test:integration:bin` 成功、17件。fake S3・stub APIを使い外部uploadなし |
| native | `pnpm run native:test` 成功、41/41 CTest。内部subtestのskipや機器未使用を含む |
| E2E/API | `pnpm test` 成功、58 passed、1 skipped、1 todo。custom streamingは情報不足で実配信せず戻る |
| 配布用アプリ | `pnpm run compile:production` 成功。Sentry sourcemap uploadなし |
| 新ローカル配布物 | unsigned NSIS生成と1881資産の独立検証、unpacked exeの隔離起動・24ソース種別・main/child・正常終了成功。installer実行はしていない |

### 製品受入の残件

- installer／UAC／インストール後起動、既定Node 24、新規PC、hosted CI。
- 現行構成での実配信、停止・再開始、通信断からの再接続、長時間運用。
- 外部sender／CUSTOMCAST、複数GPU、第三者VST editorなど、合成fixtureや単一環境では保証できない互換性。
- backend異常終了時のユーザー通知、アプリ終了／再起動案内、残存processと未保存状態の扱い。
  transportの切断検知・参照失効は検証対象だが、製品UIの一連の受入とは別。
  自動backend復旧・操作再送・録画配信再開は現行仕様ではない。
- Windows設定保存 error 1175と初回runtimeコピーのrename EPERMの原因。
  全suiteと設定保存追加5回の成功は、原因解消を証明しない。

### テスト運用の改善候補（未実装）

- CIの `test.yml` はnative compileを行うが、`native:test` 全体は実行していない。
  runtime-only変更時のbin実行条件も確認・整備が必要。
- `native/obs-bridge/official/obs-bridge-official.test.js` は通常の `jest.bin-config.js` の探索範囲外。
  「bin全suite成功」はこのverifier試験の実行を含まない。
- 実機captureは明示同意がなければskip。RTVCの通常CTestは実マイクを無効化している。
  CTestのpassed数だけで実機・実音声変換の受入としない。
- E2Eの終了待機timeoutは警告後に強制cleanupする経路がある。
  suite成功だけで自然終了を保証しない。今回の配布物smokeでは強制cleanup前のmain終了を別途確認した。
- `outputs-libobs` と個別のtransition／DLL pixels／Motion登録には実行対象の重複がある。
  網羅性を保ったまま実行時間を減らせるか整理する。
- 今回の配布exe smokeは一時ハーネスによる検証で、継続実行するテストにはしていない。
  保存・再起動復元も含む配布物smokeの恒久化は残件。

これらの改善は、ビルド入口やOSN互換層のリファクタとは別の変更として扱う。
実機・録画試験は都度明示同意を得て、映像・音声・生ログ・dumpは共有せず調査後に削除する。

## 以下の記録の読み方

以下は各日付時点の構成・判断・証跡です。「現行」「現在」「未確認」や公開阻止の記述も当時を指します。
旧preset・パス・供給元・opt-in手順は現在の操作指示ではありません。
2026-11-18 の限定受入で更新された状態は冒頭を優先し、旧receiptや失敗記録自体は書き換えません。
履歴中の旧実験モジュール・一時ハーネスへのリンクには、撤去済みで現在は存在しないものがあります。
これらは当時の調査対象名として残し、現行実装への案内には使いません。

## 起動・終了の性能後退を受けた設計レビュー（2026-11-10）

現在の置換目的、通信遅延の実測、不要な診断処理、Qt/VST の依存選択、
修正順序と性能・互換性の受け入れ条件は
[OSN 置換の設計・性能レビュー](./obs-replacement-review.md) に整理する。
OSN 依存撤去の実装を、性能・機能同等性の受入完了と扱わない。
以下の2026-11-09時点の記録や過去のPASSは、新レビューの受入結果ではない。

## 過去のサポート経路と OSN 撤去の実装・受入状態（2026-11-09）

- **作業ツリーの OSN 依存撤去と公式 bridge 接続は実装済み**。製品ローダー・main・配布処理は公式専用で、`osn` 指定を拒否する。`package.json`／`pnpm-lock.yaml` の OSN／crash-handler 依存、旧 `postinstall` と additional の2ファイルは削除済み。型・enum はアプリ側で所有し、start／channel／dev は検証済み bridge launcher、test／`native:test:e2e` は公式 E2E stage に接続済み。これは実装状態であり、クリーンインストール・全 native 受入の証明ではない。
- `pnpm install --frozen-lockfile` は Electron の `default_app.asar` の `EBUSY` で停止。ローカルの OSN／crash-handler ディレクトリはないが、クリーンインストール成功は未確認。
- **bridgeの供給元は公式prebuilt OBS 30.2.3のみ**。`pnpm run native:setup` 成功後に、選択された `obs-bridge-official` preset／`native/obs-bridge/build-official-30.2.3-ninja` を使い、`pnpm run native:compile` → `pnpm run compile` → `pnpm start` の順に進める。`native:test` は選択済みの既存buildを検証し、build／downloadは行わない。
- `pnpm start` は stable／unstable を自動選択し、検証済み公式 stage から起動する。既定は通常の N Air 保存データで、変更も書き込む。隔離は明示的に `pnpm start --profile-path .local\nair-obs\manual-profile` を指定する（userData はその `nair-client` 配下）。内部で旧 PowerShell launcher や別の `pnpm start` を呼ぶ構成ではない。
- `pnpm start --check-only` は起動・プロファイル作成なしで stage を検証し、`pnpm start --refresh-stage` は同じ build の更新を反映する。`--build-directory path` は公式選択と一致させ、`--node-directory path` は対応する Windows x64 Node のディレクトリを指定する。`--windows-native` は互換用 no-op。起動オプションは kebab-case に統一し、旧 PowerShell 起動スクリプトと `native:start` は廃止済み。
- setup成功時だけ `.local/obs-bridge-selection.json` を更新する。compileは検証済みstageを更新し、startはそのstageを検証・再利用する。選択欠落・旧供給元の選択はsetupが必要で、旧runtimeへのfallbackはない。
- **旧Streamlabs portable／mux SDK／本家OBSの全ソース構築経路は廃止済み**。`native:setup:upstream` や `build-portable` を現行手順として使用しない。現行の構築・起動・配布条件は [配布設計](./obs-bridge-packaging.md) と `CLAUDE.md` を参照する。
- 公式runtimeの全機能同等化・受入は未完了。厳密検証済み公式パッケージの配布許可と動作受入を区別し、旧構成でのPASSは現行構成の受入結果に流用しない。
- 配布は環境変数の opt-in なしで公式 bridge を検証・同梱する。公開・社内配布設定と release script は阻止し、local package の検証だけを許可する。
- 今回の撤去後の native 再ビルド／CTest／E2E／新配布物の受入は未確認。2026-11-09 の VST 制限撤去後の backend build と unit 158件成功、CTest configure の `derived source owner mismatch`、古い `dist` は今回の撤去後の成功証拠ではない。既存 provenance 不整合は保持し、input／build を全 inventory/hash 付きで保全して fresh setup する。receipt 書換えで検証を迂回しない。
- 旧 OSN の型・runtime・既定値・配布・追加資産・guard を協調して再導入する歴史的参照は [OSN 復元ガイド](obs-osn-restore.md) に分離する。旧経路を現行の fallback として扱わない。

## 過去の詳細調査・検証ログ（現行手順ではない）

以下は当時の構成・判断・限定受入を保存した履歴であり、命令形の記述や「現時点」「最新」「実装中」も記録当時を指す。旧起動手順・profile既定値・SDK配置・ビルド先は現行の操作指示ではない。

更新: 2026-10-28（メディア受入とP3の同値モデル更新抑制・回帰結果を追記）。元の同等化調査のコード基準は2026-10-16時点の app `21550156b` / native `06e91b2`。10月19日の構築方針追記は受入状態を変更しない。10月27日の検証範囲と残件は下記に区別して記載する。

## 反復安定性の追加確認（2026-11-02）

- ニコニコへの実配信成功はユーザー報告（2026-10-30）。今回の自動検証では外部配信を開始していない。配信停止・再開始や通信断からの再接続は、この報告だけでは受入済みとしない。
- `outputs.test.cjs` に、fresh backend 3回 × 同一backend内の録画開始・停止3回、計9録画の回帰を追加した。合成色映像と660Hz音声のみを使い、各ファイルのH.264／音声／duration、全体デコード、PCM非無音、ファイル非上書き、開始・停止通知各1回、停止後idle、session終了後のrequest拒否を確認する。実機器や外部配信に依存しない。CTestの出力試験全体の予算は180秒へ拡張した。
- CMakeTools `RunCtest_CMakeTools` の `outputs-libobs`／`audio-facade-libobs`／`source-events-libobs` は成功。反復回帰追加後の `outputs-libobs` も114.24秒で成功した。これは設定済み `.local/nair-obs/fixed-sdk-runtime` の結果で、RTVC用runtimeの結果とは区別する。
- `OBS_BRIDGE_RUNTIME=native\obs-bridge\build\mux-core-runtime` と実マイクopt-inで、`node --test --test-concurrency=1 native\obs-bridge\tests\rtvc-runtime.test.cjs native\obs-bridge\tests\rtvc-recording.test.cjs` を初回＋追加3回実行し、各4件、計16件成功。fresh backend計12回で、設定編集・別process復元・非stale meter・正常破棄と、5秒AAC録音4本のデコード／非無音を確認した（RMS 0.00213～0.00229）。以前の無音／device一覧欠落は今回は再現しなかったが、原因解消や長時間安定性・主観的音質を証明するものではない。録音は試験終了時に削除した。
- 既存の全ソース隔離profileを一時コピーし、実Electron＋`mux-core-runtime` でfresh起動→22シーン項目復元→通常終了を3回反復、すべてexit 0。backend残存と参照残存／double destroy警告なし。一時profileと診断ログは削除済み。最初の試行は2回目の検証用デバッグポート再利用がWindowsのbindエラーで失敗したため、起動ごとに別ポートを割り当てて再実行した。アプリ障害とは分類しない。
- 対象 `pnpm exec eslint native\obs-bridge\tests\outputs.test.cjs` と `git diff --check` は成功。通常ユーザーprofileや既定OSN経路は変更していない。長時間運用、実UIでの録画反復、配信再接続、実機器の切断・復帰は引き続き未受入。

## 互換ブリッジの最新受入（2026-10-29）

`feature/nair-obs-bridge` では、同期JS facade → Node-API通信 → 別プロセスlibobsの境界で再実装を進めている。既定のOSN転送はまだ切り替えない。

- 実Electronのnative HWNDでDisplay作成・move/resize・preview領域取得・描画設定・canvas破棄・Display破棄・backend終了を確認。子HWNDの `WS_EX_NOPARENTNOTIFY` により、Electron mainの同期requestと親通知が相互待ちするdestroy timeoutを解消した。画素・ガイド描画の同等性は別の未完了ゲート。
- native CMake build成功。transport／source／source-facade／video／audio／Settings基礎／Electron transport／Displayの8CTest成功。
- `pnpm run test:unit:app -- --runInBand app/obs` 成功（typecheckと13 suites／500 tests）。Display／Outputs試験用CJSの対象ESLint成功。
- 公開Output facadeとVideoContextでソフトウェアH264録画のstart/stop通知、320×180映像・音声・durationをffprobeで確認し、ffmpegデコード成功。リプレイは開始・保存通知後のファイルが破損しており、録画／リプレイ全体の受入は未完了。
- Settingsのservice／encoder JSON起動復元とContext接続、Stream／StreamSecond／Output／Advanced schema取得を確認。SourceCache hookを統合し、公開Settings facadeでAdvanced保存、全canvasの寸法・FPSを維持した色設定変更、両Stream URLとGeneral／Audio／Advancedのfresh process復元がsettings-libobsで成功。SourceCacheの実メディア追従・予算・停止の専用受入は別途進行中。非同期cacheエラーは次の通常requestへ伝播し、出力停止・source削除等のcleanupは妨げない。
- callbackからの直接blocking pipe書込みをEventQueueへ置換。専用native試験で1000件の順序、4096件上限、pipe書込み詰まりのキャンセル終了、停止後拒否、publisher失敗を確認。event writerのreply mutex待ちにも停止tokenを接続し、mutexを保持したままの終了試験が成功。4096件を超えるとキューを故障状態に固定し、以後の通常requestに `event_queue_overflow`、publisher失敗には `event_delivery_failed` を返す。重要signal欠落を正常継続として扱わず、fresh backendの再作成を要求する。cleanupは引き続き許可する。overflow・publisher失敗の故障状態保持試験が成功。利用側の復旧表示と通信全体のbackpressure受入は未完了。
- 設定変更時のprepared出力無効化とstream-only pending/active判定をbackendへ接続。Advanced変更ではcanvas選択を維持してprepared出力だけを無効化する。cache hook統合後のnative buildとevent-queue／settings-libobs／source-facade-libobs／transport回帰が成功。
- 固定SDKのWindows mux pipeへ終了前drainを追加し、独立pipe試験4件で原典の未読データ消失、修正版の全データ受信、子終了、reader停止時の約35秒の終了・所有handle解放を確認した。修正SDKで実Replayのinvalid EBML／EOFが解消。「録画→Replay」と「Replay単独」で2秒／10秒待機後に連続保存し、全ファイルのH264／音声／durationと全体デコードを確認した。保存中停止・session close、製品UI・外部配信・packageは別の残件。
- 修正SDKで全16CTest成功。`pnpm run test:unit:app -- --runInBand app/obs` はtypecheckと13 suites／503 tests成功。SourceCache専用2試験も合算予算・自動signal追従・実mediaのcachingを確認。遅延した自己update signalで再評価ループが起きる実装バグは適用settings snapshotの照合で修正した。
- SDKは固定tag `30.2.4sl41`／commit `a14a0c90dd99ddc25d3079362bc18f2282560518` の独立checkoutからlibobsのみ再build。旧実験patchは含めない。検証runtimeのobs.dllだけ交換し、元DLLを保全した。元SHA256: `06A86CF702E2A9EE9D3DF2536DCE254EE0732EF9E6D772675EA64AEB4EF772E0`、検証DLL SHA256: `3E83122AEE6E9D0C8C06D3022C17CCCC2E0FB8109A8E6518A3061B1D0E4FCD34`。この手動交換は配布用SDK構築手順の完成を意味しない。

- `createCompatibilityFacade(session)` を追加し、Source／Scene／Transition／Video／Global／Audio／Settings／Display／Outputsを同じsessionへ集約した。NodeObsのclassメソッドはreceiverを保持して公開し、factory別名と音声・出力callbackの独立性を維持する。型検査と14 suites／510 tests、集約入口経由の実libobs source-facade試験が成功。これは未実装の起動procedural API・enum・multi-window hostを補うものではなく、既定OSN入口は引き続き変更しない。
- JS sessionは `event_queue_overflow`／`event_delivery_failed` を受けると通信を閉じ、全handleと予約callbackを失効する。通常のoperationエラーは従来どおり継続可能。故障後に同backendを使い続けないことを単体試験で確認した。fresh backend生成と利用側の復旧表示は残件。

### 製品入口・保存・録画の追加受入（2026-10-30）

- bridge opt-inの隔離profileで製品Studioまで起動し、1280×720／30FPSの表示、色ソース作成・シーン追加、保存→同一process再読込→正常終了→fresh process復元を確認。シーン3件と色ソースの復元が成功し、対象操作のconsole errorは0件。既定OSNとユーザーの既存profileは変更しない。
- `Scene.findItem` を原典どおりsource名／OBS scene item IDで検索する同期APIとして実装。実libobsの名前・ID・missing検索試験が成功。
- mutationのraw変換がVideoContext内部の通信callbackを露出させる製品エラーを修正。参照encode→raw変換→decodeでローカルidentityを保ち、IPC送信時のみ参照descriptorへ変換する。子windowからのcallback送信拒否は維持する。
- 製品StreamingService経由で録画開始・停止、Replay開始・保存・停止を確認。録画21.10秒／Replay10.77秒、両ファイル1280×720 H.264＋44.1kHz AAC、ffprobe検査とffmpeg全体デコードが成功。外部配信は実行していない。画素同等性、capture対象、配布版の動作受入とは区別する。
- `pnpm run test:unit:app -- --runInBand app/obs app/store/index.test.ts app/services/core/stateful-service.test.ts` はtypecheckと26 suites／638 tests成功。関連obs／Vuex／サービスRPCのESLint、`git diff --check`、`pnpm run compile:ci` 成功。
- CMakeToolsの再configure/build成功。登録済み `product-rpc-electron`（21.64秒）と `source-facade-libobs`（6.58秒）が成功。実Electronの主・子別process参照RPCを継続的な試験対象とした。
- `pnpm run compile:production` とローカル展開配布版の作成が成功。既存依存を使い、通常の `package:local` が行うbin依存installとdist削除を避けるため、`pnpm exec electron-builder build -w --x64 --dir --publish never --config electron-builder\local.config.js --config.directories.output=.local\nair-obs\product-package-fixed-evidence --config.electronDist=node_modules\electron\dist` を使用した。installer / UAC / upload は実行していない。
- 実asar製品で環境変数のbridge指定なしにmetadataから同梱addonを選択し、保存済み3シーン・色ソース・30FPSを確認。backendをruntime外へ配置すると固定libobsが同階層のmux helperを見つけられず録画開始に失敗したため、`runtime\obs_backend.exe` へ配置を修正した。配置と改変拒否の関連19 tests／ESLintが成功。
- 修正版展開配布版のUIで録画開始・停止とReplay開始・保存・停止が成功。録画19.30秒／Replay13.53秒、両ファイル1280×720 H.264＋44.1kHz AAC、ffprobe検査とffmpeg全体デコードが成功。両出力offline後に正常終了（exit 0）。ローカル構成の自動更新用 `app-update.yml` 欠落警告は既存の別件として記録する。
- 配布版検証後の全21 CTestが成功（実Electron RPC、Outputs、SDK setup、mux停止試験を含む）。`pnpm run typecheck:bin` と配布処理／派生構成の対象ESLint、`git diff --check` も成功。
- `settings-libobs` に2回連続の音声・映像コンテキストresetと、低遅延音声の実libobsログ検査を追加し成功（16.39秒）。主canvasは保存済みlegacy設定へ再適用され、副canvasの寸法は維持される。General値とducking=falseも維持。低遅延の20ms指定は48kHzではlibobsの1024-frame単位へ切り上がり、実ログは21ms／fixed。無効時は960ms／dynamically increasingで、起動時とreset後の両方を確認した。音声デバイスや外部配信は使用していない。
- 参照RPC registryは実際に無効化されたhandleを回収する。子window経由の成功後は即時、主rendererから直接解放されたものは参照解決時と128登録ごと・上限到達時に回収する。子proxy cacheはWeakRefで保持し、生存proxyのidentityを維持する。Filter / TransitionなどのUIDを維持するrelease互換仕様は変更しない。上限10,000件、RPC経由・直接それぞれ10,020件の作成と解放、未登録の解放済みwrapper拒否、失敗時の参照保持を確認。`pnpm run test:unit:app -- --runInBand app/obs/reference-rpc.test.ts app/obs/bridge-session.test.ts app/obs/source-facade.test.ts app/obs/scene-facade.test.ts app/obs/audio-facade.test.ts app/obs/video-facade.test.ts app/obs/transition-facade.test.ts` はtypecheckと7 suites / 325 tests成功、対象ESLint成功、`product-rpc-electron` も成功（21.58秒）。
- installer・署名・公開許諾・空SDKからの全構築は未完了。公開ゲート `releaseReady=false` は維持する。

### Source変更callbackの互換契約

- OSN 0.25.56の `RegisterSourceCallback` は `true`、`RemoveSourceCallback` は `undefined` を返す。callbackは `{name,width,height,flags}[]` のbatchで、映像INPUTの寸法・output flagsを50ms間隔で比較する。Settings変更による寸法変化は通知するが、rename・mute・enabled・source flagsだけでは個別イベントを送らない。寸法変化時のnameは最新名となる。Filter／Scene／Transition／音声専用INPUTは対象外。
- 独立native `SourceEvents` とJS `SourceCallbacksFacade` を追加。global source_create／source_remove signal、private source明示登録、weak source参照、generation付きbatchと解除後の予約通知失効を実装。Node 24で `pnpm run test:unit:app --runInBand --runTestsByPath app\obs\source-callbacks.test.ts app\obs\source-facade.test.ts` はtypecheckと106件成功、対象ESLint成功。
- backendと集約facadeを接続し、統合build、`source-events-contracts`、`source-events-libobs` が成功。初回batch、寸法変更、callback内同期getter、解除後の通知停止、解放済みhandle拒否を確認した。fixtureは映像contextを初期化し、libobsのvideo tickによる寸法更新を待つ。製品UIからの受入は別の残件。

### 性能統計・プロファイル再読み込み・SDK構築の追加受入

- `OBS_API_getPerformanceStatistics` を実libobs/process/output countersへ接続。`performance-libobs` で実録画、停止、再開とbandwidth／MiB単位を確認（成功）。停止signalと非active化は別タイミングのため、fixtureは非active化完了後に停止時の0を検査する。
- `OBS_service_resetVideoContext`／`OBS_service_resetAudioContext` を追加。`source-facade-libobs` で外部INIの640×360／25FPS／48kHz Monoの実反映と無効解像度のdefault fallback、故障した所有者からfresh processへの再生成を確認（成功）。`outputs-libobs` で録画中の両context reset拒否も確認（成功、80.17秒）。LowLatencyAudioBufferingの20ms実値、複数canvasでの原典同等性は未検証。
- 固定source検証・mux patch適用・別runtime生成をCMakeの明示opt-inへ接続。`mux-sdk-setup` はclean apply、冪等性、未知変更／baseline上書き拒否、DLL/helper/provenance検証が成功（11.72秒）。baselineは変更しない。空SDKからの全構築、配布物への組込みは未完了。
- 統合後の `pnpm run test:unit:app -- --runInBand app/obs/source-callbacks.test.ts app/obs/performance-facade.test.ts app/obs/compatibility-host.test.ts app/obs/lifecycle-facade.test.ts app/obs/bridge-session.test.ts app/obs/output-facade.test.ts` はtypecheckと6 suites／101 tests成功。

### 製品接続準備の追加受入

- `compatibilityValues` の公開25 enumと `addItems`／`createSources`／`getSourcesSize` を集約facadeへ接続した。factoryは同じsessionを利用し、旧OSNとの混在はしない。`pnpm run test:unit:app -- --runInBand app/obs` はtypecheckと21 suites／608 tests成功。対象TS／CJSのESLint成功。
- `createRuntimeOwner` は絶対path・必須資源・固定SDK provenance・DLL/helper hashを起動前とfresh spawn前に検証する。同期spawnの間だけ子processへruntimeのPATHを継承させ、成功・失敗いずれでも親PATHを復元する。`source-facade-libobs` で親PATHからruntimeを除いた状態の実起動、補助APIでsource／scene作成・削除、正常終了を確認（成功、6.77秒）。最初の試行は既存initで10秒timeout、再試行で補助API fixtureのtransform不足を検出して完全なtransformに修正した。
- 明示選択 `NAIR_OBS_BACKEND=bridge` 用 `loadProductObs` を追加。既定／`osn` は旧入口を維持し、未知選択・path不足はfallbackせず失敗する。主windowはlazy facade、子windowはRPCのみでownerを生成しない。`pnpm run test:unit:app -- --runInBand app/obs/product-loader.test.ts` はtypecheckと6 tests成功、対象ESLint成功。製品入口と `SetWorkingDirectory` へopt-in選択を接続した。所有者／選択／集約facadeのfocused回帰はtypecheckと3 suites／18 tests成功。子window状態同期と配布資産の統合・製品起動受入は未完了。
- CMakeToolsの追加回帰 `source-facade-libobs`／`transport-electron`／`source-events-libobs`／`performance-libobs` はすべて成功。その後の全20CTestも成功（実録画／Replay／mux終了待ちを含む）。製品UI・子window参照RPC・packaged受入は別途未完了。

### 次の実動作受入：配信とニコニコ連携

配布より実動作を優先する。ニコニコ連携全体の再検証や別途ローカル配信環境の構築を先行条件にせず、OSN置換に関係する境界を優先する。以下の実配信項目は未受入。

- 配信：実アプリからの映像・音声送信、受信側のdecode、開始・停止、シーン切替、録画との同時動作、切断時の状態・エラー表示と再接続を検証する。
- ニコニコ生放送：既存のログイン・番組取得・コメント機能は維持し、ブリッジへ渡る番組の配信URL／キーと最適化設定、配信開始・停止と番組状態の整合、読み上げ音声の出力経路を優先して確認する。実サービスでの配信受入と、外部通信しない境界回帰を区別する。
- 境界回帰：`pnpm run test:unit:app -- --runInBand app/services/platforms/niconico.test.ts app/services/settings/niconico-optimization.test.ts app/services/streaming/streaming.test.ts app/obs/output-facade.test.ts app/obs/settings-facade.test.ts` は型チェック・5 suites／122 tests／2 snapshots成功。`settings-libobs` に合成ニコニコ配信情報の保存・fresh backend復元と、x264／5808kbps映像／192kbps音声／1280×720・30fps／48kHzの最適化設定の保存・復元・context反映を追加し成功（19.50秒）。UseAdvanced変更後に設定formを再取得し、条件付きpresetを更新した。実認証・外部送信は行っていない。
- 配信失敗回帰：`outputs-libobs` 成功（90.54秒）。テスト内だけで動的localhostポートを確保してRTMP接続を即時切断し、実libobsの非ゼロstop通知、horizontal→defaultのサービス対応、失敗後の再開始、URL／キーを通知しないこと、同時録画の継続・停止・decodeを確認した。接続相手をworker threadへ分離し、RTMP handshake完了前の通常停止・強制停止、停止後の再開始、全出力inactiveも確認して再実行成功（90.67秒）。相手は250ms後に閉じるため、無応答の接続先を即時中断できることは示さない。libobsのRTMP stopは接続threadの終了を待つ。受信成功・再接続成功を示すものではなく、独立したローカル配信環境は構築していない。
- 外部送信や実番組の操作前には、検証用アカウント・番組、配信先、公開範囲、実行する操作をユーザーに確認する。既存認証情報を無断利用せず、配信キー・cookie等をログや証跡へ出さない。実サービスで未実施の項目は未受入のまま記録する。

### 手動検証用の起動（履歴・現行手順ではない）

当時は PowerShell で `& .\scripts\start-obs-bridge.ps1` を実行すると、構築済みブリッジを選択して内部で `pnpm start` を呼んでいた。既定は通常設定と分離した `.local\nair-obs\manual-profile`（初回は新規プロファイル）で、既存の検証シーンには `-ProfilePath '検証プロファイルの絶対パス'` を指定し、通常の利用プロファイルは指定しなかった。この旧スクリプトは廃止済みで、現行の `pnpm start` の既定は通常保存データである。現行の隔離起動は冒頭の `--profile-path` 手順を参照する。

当時の `-NodeDirectory 'C:\nvm\v24.22.1'`、`-CheckOnly`、終了時の環境変数・作業ディレクトリ復元は旧スクリプトの仕様記録であり、現行オプションではない。現在は `--node-directory`／`--check-only` を使用する。現行起動もビルド・依存インストール・配信開始は自動実行しない。

### ソース追加画面の回帰修正

- 先の最小構成ではサービスAPIでソースを作成しており、「＋」からの新規追加は未検証だった。実際にはOSNログの不存在で診断処理の `matchAll` が例外になり、追加一覧を開けなかった。ログディレクトリ・IPC戻り値・ログ本文の欠損を許容し、ソース列挙を止めないよう修正した。
- 新規隔離プロファイルでログインをスキップし、実画面の「＋」→種類選択→新規追加→プロパティ→完了から、カラー・画像・テキスト・動画を追加した。画像パス／テキスト／動画パス・繰り返しを画面から設定し、画像320×180、テキスト174×36、動画640×360のモデル反映と正常終了（exit 0）を確認した。録画や実配信の受入とは区別する。
- `pnpm run test:unit:app --runTestsByPath app\services\sources\sources.test.ts` は型チェック・1 suite／23 tests成功。関連ESLintと `git diff --check` 成功。`pnpm run compile` 相当の既存VS Codeタスクも成功（タスク環境はNode 26のengine警告あり、製品検証helperはNode 24使用）。

### 動画追加直後のキャッシュ修正

- 固定SDKの `get_file_info.pix_format` はデコード後のOBS形式であり、幅・フレーム数が取得できても最初のデコード前には `VIDEO_FORMAT_NONE` になる。これを未対応形式として故障させず、メタデータ未確定として既存の上限時間内で再試行するよう修正した。真の未対応形式の拒否は維持する。
- CMakeToolsで `source_cache_test`／`obs_backend` をbuild成功。`source-cache-contracts`／`source-cache-plugin`／`source-libobs`／`source-facade-libobs` の4CTest成功。NONE→I420、未確定タイムアウト、実MP4のデコード開始前登録を回帰対象にした。
- 更新backendでfresh起動し、実UI追加済み4ソースの復元を確認。さらに「＋」から合成動画を新規追加・繰り返し設定し、640×360／20秒／playing状態／caching=trueと、後続のソース列挙request成功を確認した。全出力offlineから正常終了。これは再生時刻の進行や録画画素を再検査した結果ではない。

### 全表示ソースの対応・受入（進行中）

- 現在の実追加一覧は20種類。RTVCはruntimeに未登録で、この20種類の対応後に扱う。一覧表示だけを実動作の合格根拠にせず、外部依存ソースも隠さない。
- 同期bridgeの実UIからWebページ・画像スライド、画面／ウィンドウ／PCゲーム／Webカメラ、音声入力／出力／アプリ音声、NDI／Spoutの11種類を新規追加し、プロパティ取得・完了とアプリ正常終了（exit 0）を確認。Webページはローカル合成HTMLへURL変更、画像スライドは編集コンポーネントの入力経路で合成PNGを設定し320×180を確認した（OSファイル選択ダイアログの自動操作は未実施）。新たな映像画素・録音・再起動復元の受入はまだ完了していない。
- 画面キャプチャのディスプレイ設定変更後、nativeの実寸法は3840×2560になる一方、アプリのsourceモデルは0×0のままだった。追加直後のモデル寸法のみで判定せず、この非同期寸法反映差を調査対象とする。カメラは候補6件を列挙し640×480を取得したが、実フレームの受入ではない。NDI送信元0件・Spout外部送信元なしは実入力未検証として保持する。
- 独自追加経路では、リプレイmanager破棄時の通知解除漏れ、琴詠ニアmanager置換後の追跡残留、文字起こし／リプレイの実体型とmanagerによる既存候補判定、ニアのstyle比較・生成引継ぎを修正。同期facade＋mock transportによる追加・設定保持と、破棄後通知の回帰を追加した。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\components\sources\AddSource.test.ts app\services\nvoice-character.test.ts app\services\sources\properties-managers\special-sources.test.ts app\services\transcription\transcription-source.test.ts` は型検査・4 suites／18 tests成功。対象ESLint・Problems・diff check成功。これは独自ソースの実native描画・ディスク復元・リプレイ実ファイル再生・実マイク文字起こしの受入とは区別する。

### 全表示ソースの実UI・録画追加検証

- `pnpm run compile` は終了コード0で3 bundleの成功を確認した。更新bundleの実追加一覧から琴詠ニア、カスタムキャスト、リプレイ、既存シーン、文字起こしを追加し、実体型と専用managerを確認した。文字起こしは非稼働案内だけを省略して通常追加経路を通し、外部文字起こしを開始していない。実体はGDI+テキストで、ファイル参照・行数・配置設定が生成された。
- ブラウザー、画像スライド、ニアを同一シーンへ配置して実UIで録画。1280×720録画の各対応領域に非黒画素を確認した。リプレイは通常のファイル保存通知へ既存合成AVを渡し、640×360へ更新、繰り返し再生を録画して映像と音声（mean -21.1dB）を確認した。リプレイbuffer自体の保存試験とは区別する。
- 画面、N Air自身のウィンドウ、Webカメラを配置した実録画でも、各領域に非黒画素を確認。ウィンドウ3839×2400、画面3840×2560、カメラ640×480を取得した。カメラpropertiesの同一起動内3回取得は896／1009／1203ms。fresh起動の反復安定性までは保証しない。映像・deviceログはローカル検証用で外部共有・commitしない。
- PCへ合成660Hz音を出し、他の音声ソースをミュートしてWASAPI出力キャプチャのみで録音。meterはpeak -20dB→音量0.5で約-26dB→ミュート値へ変化した。録音もmean -23dB→-29dB、ミュート区間 -91dBを確認し、元のmute／音量へ復元した。WASAPI入力・アプリ音声の実入力受入とは区別する。
- 全追加後の実UIを `app.quit()` で通常終了し、exit 0とbackend残存なしを確認した。同じ隔離プロファイルをfresh起動し、シーン21項目、独自4ソースの専用manager／ニアstyle、既存シーン参照を復元した。リプレイはmanager初期化で前回ファイルを空に戻す既存仕様を確認。再起動後のカメラpropertiesは745ms、2回目の通常終了もexit 0だった。NDI／Spout送信元とゲームhook対象はないため実入力未検証、文字起こしの外部通信も未実施。全20種類の追加経路は確認できたが、全種類の実入力・多数回の反復復元まで完了した意味ではない。

### スライドショー終了処理とRTVCの追加受入

- old slideshowがprivate transitionを公開sourceの存在判定で判別し、参照を解放しない問題を固定SDK patchで修正した。plugin限定構築・receipt検証・通常SDK deploy経路を接続し、合成赤／緑の録画106frames（赤57／緑31／fade10）を全decodeした。単独終了の参照残存警告が消え、CMakeToolsのSDK setupと `source-libobs`／`audio-facade-libobs`／`transport`／`transport-electron` が成功した。全ソース入りの実UIも21項目と画像スライド320×180・ファイル設定を復元し、通常終了exit 0、double destroy／参照残存警告なしを確認した。
- RTVCは既存同梱plugin／VVFX／oneMKLを固定SHA256と来歴付きの専用deployで配置し、libobs imports全16個の一致を確認した。当時の通常deployでは `-RtvcBaselinePackage`／CMakeの `OBS_MUX_RTVC_BASELINE_PACKAGE` に固定baselineを指定し、入力検証後にruntime再生成時も自動配置していた（当時の詳細資料は `MUX-SDK.md`。旧mux SDK経路とともに廃止済みで、現行手順ではない）。別コピーruntimeの `node --test native\obs-bridge\tests\rtvc-runtime.test.cjs` は3件成功し、実マイク入力・設定編集／別process復元・meter・終了を確認した。これは録音内容の音質評価や配布ライセンス確認ではない。
- RTVCの追加録画試験ではprimary_voice 101／pitch_shift 100で5秒のAAC音声を保存し、PCMへdecodeしてpeak 0.01638／RMS 0.00223の非無音を確認した。nativeと録画の計4件が一度成功したが、後続試行は無音、その次はdevice一覧が空で失敗した。初回成功は入力から録画までの経路の証拠に限り、反復安定性や主観的な変換音質は未受入。録音は削除済みで外部送信していない。マイクを使わない配置検証2件とCMakeToolsの `obs_mux_sdk` build／`mux-sdk-setup` は成功した。
- ゲームキャプチャの追加とは別に、終了診断ログで `get-graphics-offsets32.exe` の起動失敗（Windows error 87）を確認した。ゲームhook実入力は未検証のままとし、追加・保存できることをゲームキャプチャの動作保証には使わない。アプリ音声キャプチャも対象未選択時のwindow未検出であり、実音声受入は未完了。
- 実UIの追加画面に「ボイスチェンジャー」が表示され、通常追加から専用RTVC設定画面を開いた。ずんだもんのプリセットとpitch 100 centを選び、nativeのprimary_voice 101／pitch_shift 100への反映を確認。完了後にミュートし、通常終了exit 0。fresh起動で22シーン項目、プリセット／pitch／device／latencyとミュートを復元し、再び通常終了exit 0を確認した。外部送信は行っていない。

### 全ソース復元時の通知滞留と終了調査

- 同期復元中にカメラのプロパティ列挙を行うと、未配送の音量メーター通知が128件の上限に達してbackendが切断することを実要求再生で確認。メーターだけを同一sessionの最新snapshotへ集約し、output/source通知の順序、session分離、128件／16MiBの保護は維持した。修正後の同期要求再生は完走し、CMakeToolsの `transport`／`transport-electron` は成功した。
- 修正後の実UIで保存済み25ソースを復元し、表示シーン16項目を取得できた。画面キャプチャのアプリモデル寸法3840×2560、カメラ640×480を確認した。ただし別の起動ではproperties取得が10秒を超えて失敗し、成功した起動でもカメラpropertiesは6.4秒かかった。起動安定性・画素・音声の受入完了とはしない。
- SDKがpluginをunloadしてからoutput viewを解放するため、保持されたGDI+ソースの破棄が遅れる問題に対し、停止時に全64output channelsを解除した。sceneとtextを出力に残すshutdown回帰を追加し、`source-libobs`／`source-events-libobs` は成功した。混在ソースの停止待ちと実アプリ通常終了は別途未合格であり、強制終了した試行のexit 0を正常終了の根拠にはしない。
- OBS本体のWindows executableが担う `RtwqStartup`／`RtwqShutdown` がbridgeホストに欠落していたため、backend生成前の初期化とbackend破棄後の終了を追加した。修正前のカメラ＋WASAPI混在は停止timeout、修正後の保存済み全ソース混在direct IPC試験は `backend.destroy` 完了とbackend exit 0を確認した。`source-libobs`／`audio-facade-libobs`／`transport`／`transport-electron` は成功。ただし終了ログにdouble destroy／private source残存の警告があり、実UI通常終了・反復安定性と合わせて調査を継続する。
- native stderrのローカル診断は `NAIR_OBS_BRIDGE_STDERR_PATH` で明示的に有効化する。Windowsの絶対drive pathに新規ファイルのみ作成し、既存ファイルは上書きせず起動を拒否する。未指定時は従来どおりNUL。Unicode、新規作成、相対path拒否、既存内容保持を `transport` で確認した。ログにはdevice名・設定・ローカルpath等が含まれ得るため外部共有しない。検証後は不要な診断ログを削除する。

### 最小ソース構成の実アプリ受入

- 配布作業より実動作を優先し、bridge opt-in／`mux-core-runtime`／専用プロファイルで色・合成PNG・GDI+テキスト・合成H.264/AAC動画の4入力を同じシーンへ配置した。画面・マイク・カメラのcapture、外部配信、既存配信キーの利用は行っていない。
- 実UIの録画ボタンから開始・停止し、20.466667秒の1280×720 H.264／44.1kHz stereo AAC録画を保存。ffprobeで形式・長さを確認し、ffmpegのdecodeで黄色画像（RGB 253/254/1）、背景（31/31/31）、テキスト領域（104/107/104）、動画領域を確認した。配置は1920×1080主canvasから1280×720出力への縮小を考慮した。合成音声はmean -21.1dB／max -12.0dBで無音ではない。
- 既存色シーンへ切替・最小構成へ復帰後、全output offlineを確認して正常終了（exit 0）。fresh起動でactive scene、4入力、画像320×180／テキスト426×36／動画640×360と設定の復元を確認した。再度実UIで10.1秒録画し、映像・音声形式、mean -21.1dB／max -11.8dB、停止・正常終了（exit 0）を確認した。
- 検証起動はElectronのstdout/stderrを専用ファイルへredirectし、親の標準出力パイプ終了によるEPIPEを避けた。素材・録画・起動ログはsession証跡に保存し、製品コードの変更は不要だった。これは最小構成の局所受入であり、長時間運用、実device capture、外部配信先での受信、配布版の完成を意味しない。

### 起動・終了と設定既定値の追加受入

- `outputs-libobs` に合成赤／緑sourceのフェードとカットの録画画素検証を追加。同期facadeで2秒fadeを開始し、H.264録画の中心領域をRGBへdecodeして赤保持・15frames以上の中間混色・緑保持・混色のない赤へのcutを確認した。既存録画／Replay終了回帰を含め成功（89.72秒、CTest budgetを120秒へ調整後も87.16秒で成功）。対象ESLint／diff check成功。これはbridgeの実描画受入であり、旧OSNとの画素・所要時間の比較や製品UIの完了イベント受入ではない。画面・音声device等のcaptureは使っていない。

- 固定済み製品SDKの分離offline構築を `1187f46a7` に保存。必須24 plugins中22、7 helpers中6を構築し、OpenVR／VST／VST helperをblockedとしてtarget別path・hashを記録した。全SDK `complete=false` を維持。ProductPinned実入力のnode試験9成功・1skip、配布hash回帰24tests、`full-sdk-setup`／`mux-sdk-setup`が成功。詳細な構築条件とprebuilt／ライセンス／x86残件は [配布設計](./obs-bridge-packaging.md) を参照。

- 全SDKの未固定依存の扱い：原配布の来歴を優先し、OpenVR SDK（上流指定はmutable master）とCrashpad（上流URLにchecksumなし）は原配布revision・認証済みhash判明まで構築保留とする。新規推測pinや取得物の実測hashで代替しない。VLCの固定hash不一致archiveも不採用。検証済みprebuiltに含まれる3.0.8 headersによるplugin構築は、VLC本体の再配布受入とは区別する。残りの固定入力が確認できたtargetを構築しても全SDK completeはfalseのままとする。

- 最新統合単体回帰 `pnpm run test:unit:app -- --runInBand app/obs app/store/index.test.ts app/services/core/stateful-service.test.ts` はtypecheckと26 suites／643 tests成功。`source-facade-libobs` の二重初期化拒否と既存locale・設定category保持の追加assertも成功（13.53秒）。拒否後のsource操作とfresh process復元まで同じfixtureで確認した。

- 合成PNGのみを使うslideshowのeditable-list（type 10）を実libobsで検証。日本語パスを含む `{ value: path }` 配列の取得、値のコピー独立性、空リストへの更新と保存、再設定、旧property snapshot保持、source解放後のmodified拒否が `source-facade-libobs` で成功した。外部画像・captureは使っていない。

- `source-facade-libobs` で合成AV／映像のみMP4のduration・非同期seek収束・pause保持・play clock前進・stop後restartの巻戻しとclock前進を確認（13.45秒）。最初は出力から外れたsourceでrestart状態だけがplayingになる固定ffmpeg_sourceの仕様を検出したため、製品の表示中source相当として出力slotへ接続し検証した。非表示sourceのrestartを再生成功と扱わず、既存libobs仕様は変更していない。seek応答は現在clockであり完了通知ではない。

- backend EventQueueのoverflow／publisher false／publisher exceptionで、次requestを待たずbackend限定hard-failure終了を行う。`obs_backend`／`event_queue_test` buildと `event-queue`／`backend-event-failure`（6故障fixture）が成功し、addonへの単発null切断通知・以後request拒否を確認した。故障fixtureは実backendと共通のqueue／終了handlerを使用するが、実libobs callbackへの故障注入、製品UIの自動復元、故障時の録画保存保証は検証していない。
- 固定SDKの `obs_transition_clear` が子transitionの所有参照を解放しない問題を修正した。`source-libobs` で外側clear後の内側transition失効と外部色sourceの生存を確認（8.03秒）。修正後の `mux-sdk-setup`（16.89秒）と `transport-electron`（2.39秒）も成功。ソース構築core／従来runtimeの両modeはSDK担当が追加確認し、baselineを変更していない。
- 上記を統合した22件のCTestを再実行し、outputs／mux drain・stall／RPC／audio／video／displayを含め全件成功。これは自動fixtureの範囲であり、外部配信・画素同等性・installer受入の完了を意味しない。
- ソース構築core runtimeを指定した製品で、専用profileの3シーン・色source・active scene復元、1280×720／H.264＋AAC（44.1kHz）の17.8秒MP4録画、ffmpeg全decode、終了コード0を確認。別processで再起動し同じ3シーン・色source・active sceneをassertして確認した。音声device／画面captureを除外し、録画先はsession専用、共有duckingはfalse。plugins／browser等はbaseline継承のため全SDKソース構築の受入とは区別する。
- 同core製品の再起動後にReplay buffer開始／保存／停止を行い、20.033333秒の1280×720／H.264＋AAC MP4とffmpeg全decode成功を確認。recording／Replay両statusがofflineになった後に正常終了し、終了コード0。配布provenance回帰は `pnpm exec jest --silent --config .\jest.bin-config.js --runInBand --runTestsByPath .\bin\obs-bridge-package.test.js` の24件成功。app用設定ではbinテストを発見しないため、bin専用設定を使用した。

- native addonの通知queue overflowを、正常request応答後にJS側の通知処理を止めて注入した。以後requestを送らなくても切断通知が一度だけ届き、再requestを拒否することをNodeとElectron main／rendererで確認した（`transport`／`transport-electron` 成功）。これはaddon queueの試験であり、backend側EventQueueの無要求時故障通知の検証ではない。

- 2026-10-30: 原典の `InitShutdownSequence` はOBS破棄ではなくcallback worker停止とcrash handler停止であることを確認し、互換facadeへcallback停止を追加した。予約済み・以後の通知と新規購読を停止する一方、正常destroy用のrequestとtransportは維持する。独自backendにcrash handlerはまだ存在しない。`pnpm run test:unit:app -- --runInBand app/obs/bridge-session.test.ts app/obs/lifecycle-facade.test.ts app/obs/compatibility-facade.test.ts app/obs/compatibility-host.test.ts` はtypecheckと4 suites／64 tests成功、変更した4 TSファイルのESLint成功。ServicesManagerとInternalApiClientを直接確認し、子windowの登録サービスのメソッドが同期RPCでmainへ転送されることを確認した。これは子windowでの直接OBS操作を含む製品受入の完了ではない。

- `SetWorkingDirectory` を追加。原典同様にprocess cwdは変更せず、module資源の基準directoryを保持する。backendはspawn時に選択したverified runtimeとの同一性をinit時に検査し、異なるSDKのDLLと資源を混在させない。missing directory・runtime mismatch・正常設定・init後の変更拒否を `source-facade-libobs` で確認（成功、6.95秒）。`obs_backend` buildも成功。
- backend故障または直接destroyで閉じたsessionを `CompatibilityHost` からdetachし、古いfacadeを失効したままfresh backend生成を許可する。spawn中に切断済みのsessionは所有者として登録しない。`pnpm run test:unit:app -- --runInBand app/obs/bridge-session.test.ts app/obs/compatibility-host.test.ts app/obs/lifecycle-facade.test.ts` はtypecheckと3 suites／65 tests成功、対象6 TSファイルのESLint成功。これは自動的なUI状態復元ではなく、再生成できる所有者契約の検証。
- 終了deadline超過をnative transportのmockで注入し、lifecycleからのdestroy失敗時にも通信を一度だけ閉じること、handle失効、予約済み通知の抑止、destroyの再試行禁止を確認した。`pnpm run test:unit:app -- --runInBand app/obs/native-transport.test.ts app/obs/lifecycle-facade.test.ts` はtypecheckと2 suites／40 tests成功、対象ESLint成功。これはJS側の故障処理の検証であり、実SDKの45秒drain超過のfault injectionではない。
- 集約facadeへ `EVideoCodes` と `OBS_API_initAPI`／`OBS_API_destroyOBS_API` を追加。検証済みruntimeを外部から渡し、initの整数結果を検査する。destroyはbackendの正常終了後に通信を閉じ、再実行は無操作とする。SDK mux drainを通常requestの短い期限で打ち切らないよう、native transportのdestroy期限を60秒とした。versionとcrash URLは引数検査のみで、crash reporting連携は未実装。
- Settings既定値を起動時に接続。Windows Videosディレクトリを録画先のdefaultにし、既存ユーザー設定は上書きしない。欠損した両serviceを固定OSN同様のTwitch／空key設定で作成・safe保存する。既存serviceは復元を維持する。これは外部配信の実行ではない。
- `DisableAudioDucking=true` の場合だけ起動時にWindows duckingを無効化し、終了時に当該音声sessionの設定を解除する。失敗は原典同様に起動を阻止しない。Windowsの `UserDuckingPreference` レジストリ値は原典同様に復元しない。共有設定への副作用を避けるため、実CTest fixtureはすべてfalseを明示し、true適用は実試験していない。
- `obs_backend` build、source／集約source-facade／video／audio／settings／outputs／displayの7CTest成功。`pnpm run test:unit:app -- --runInBand app/obs` はtypecheckと15 suites／525 tests成功。変更したJS／TypeScriptの対象ESLint成功。
- 単一backend所有者の `CompatibilityHost` を追加。hostの重複起動拒否、同じ所有者へのconnect、disconnectでの正常終了、fresh processでの再起動を検証した。connectは同じJS所有者内の接続確認であり、別renderer間の通信を実装したものではない。子windowの既存サービスRPCとの製品統合は未完了。
- Replay保存中の停止・正常終了・再起動と、保存先をファイルで塞いだ失敗からの終了を実libobsで確認。完了signalの通知例外でも保存中状態を解除し、writing_error後はSDK mux cleanupも確認する。終了待機は45秒に制限し、超過時は `output_shutdown_timeout` を返して所有権を保持する。以後はisolated backendをhard-closeし、危険な `obs_shutdown` を続行しない。生のsession.closeは保存保証のある正常終了ではない。allocation例外と45秒超過自体のfault injectionは未実施。
- 追加変更後のsource-facade-libobs（所有者経由の起動・終了・fresh再起動）とoutputs-libobs（5ケース）が成功。`pnpm run test:unit:app -- --runInBand app/obs` はtypecheckと16 suites／536 tests成功。
- multi-window共有接続の製品統合、故障復旧、既存UI・保存往復・package・外部配信は引き続き未完了。既定OSN入口は切り替えていない。

## 現時点の結論

**メイン画面同等化は未完了。主要操作の接続・部分試験のPASSを、N Air全体の同等性や通常利用の完成と扱わない。** ユーザーから普通の操作で複数の差異が報告された。未検証だけでなく、明示的な別UI・起動処理の省略・応答方式の差が残っている。差異の総数や完成率は未確定。

目的は、元のN AirのUI・ニコニコ機能・挙動を保ち、OSNのlibobs接続を置換すること。限定版や専用画面を完成形にしない。試験用の安全制約と製品の機能制限を混同しない。

### 方針再評価のチェックポイント（2026-10-28）

現実装は未完成の実験系として保存する。専用コレクション管理・永続モデル・UI分岐を増やす方式は、既存N Airを維持したOSN置換という目的に対して再実装範囲が広すぎるため、継続方針を見直す。

- ユーザー承認の再出発基点は `169ac0e520716b53dabd89c182eddf0a78645583`（最新開発ブランチの取り込み・依存更新済みで、experimentalサービス導入前）。先に挙げた `41457f714` ではなくこちらを用いる。別ブランチでの再出発は未実行。
- 推奨する境界は「既存UI／サービス／保存処理 → N Airが使用するOBS APIの互換アダプター → IPC → native/libobs」。同期呼び出し、オブジェクト寿命、イベント通知の互換性は先に検証し、成立を未確認のまま前提にしない。
- 最初の受入は既存保存経路による生成fixtureの読み込み、共有ソースと配置の編集、保存、OSN再読み込み。専用import／書き戻しだけの成功では代替しない。
- 現在のnative実装・試験は再利用候補として残すが、専用アプリ管理系を一括で新系統へ移さない。通常OSN動作と保存形式を維持できることを確認してから機能範囲を広げる。
- このチェックポイントは完成・全面互換・nativeビルド成功を意味しない。直近の保存関連6 suites／417 testsは成功したが、CMake Toolsの構成失敗により最新C++変更の実行検証と実OSN往復は未実施。

### 再出発前の直接調査結果（基点 `169ac0e52`）

この節はソース調査の結論であり、互換アダプターの実装・実動作受入ではない。失敗したbackground調査の結果を根拠にせず、基点の `git show` とローカルOSN/nativeソースを直接確認した。

#### 確定した置換契約

- [obs-api/index.js](../obs-api/index.js) はOSNのexportを転送する境界。基点のnamespace importをTypeScript ASTで調べると23ファイルから `NodeObs` の35メンバーを参照する。ただしこれは全API数ではない。Input/Scene/Filter/Transition/Fader/Volmeter、Global、IPC、addItems/getSourcesSize、named importのVideo/VideoFactory、各オブジェクトのメソッド・プロパティとenumも対象。コメントや型参照を含む単純な文字列件数を実装進捗に使わない。
- 起動は `IPC.host` と `OBS_API_initAPI` の同期結果で分岐し、InputFactory.create/fromName、Scene.findItem、settings/properties取得も同期値を要求する。既存サービスをPromise化して回避すると変更が再びアプリ全体へ広がる。
- [既存sources保存](../app/services/scene-collections/nodes/sources.ts) は `save()` の後に `settings` を取得する。OSNのSource.Saveは `obs_source_save` を実行するため、単なるキャッシュ返却では同等にならない。共有ソース、フィルター、音声、配置の保存責務は既存N Airへ残す。
- OSNのInput.FromNameは名前検索で一時取得したlibobs参照を解放して既存UIDを返す。Source.Releaseは入力・シーン・transitionで処理が異なり、シーンではitemを除去する。wrapper GC時に一律releaseする設計やreleaseを一律deleteへ変換する設計は不可。factory生成時の所有参照、borrowed wrapper、filterの親への移譲、itemの寿命を区別する必要がある。
- [ObsInput](../app/components/obs/inputs/ObsInput.ts) はpropertiesのcount/first/next/getとbuttonClickedを使い、update後にpropertiesを再取得する。新しいproperties JSONを返すだけでは既存画面の契約を満たさない。
- [SettingsService](../app/services/settings/settings.ts) はカテゴリ、サブカテゴリ、parametersと選択肢をOSNから取得する。これはlibobsの直接APIではなくOSN側で生成する設定schema・適用処理である。配信/録画/リプレイ・encoder・音声/映像設定を含めて置換側で実装する必要があり、今回の大きな残作業の一つ。
- [VideoSettingsService](../app/services/settings-v2/video.ts) はVideoFactoryのcontext、video/legacySettings、destroyを使う。水平出力しか有効でないが、context引数はscene itemとdisplayへ渡るため無視せず既存単一出力の意味を維持する。
- [VideoService](../app/services/video.ts) はElectronのnative window handleをdisplay生成へ渡す。別の画像プレビューへ変更するのではなく、同じwindowへの描画、移動・サイズ・preview座標・ガイド線の互換が必要。
- [ServicesManager](../app/services-manager.ts) は子windowのサービス呼出しをメインwindowへproxyし、子windowのinitを抑止する。各windowが別のlibobsを起動する構成にしない。直importされるruntime enumも統一する。
- source/volmeter/outputのcallback、起動・終了、backend切断時の既存エラー検知も受入対象。通知名だけでなくpayload、順序、解除後の通知停止を確認する。

#### 通信方式の判断

ローカルOSNソースには、C++ addonから同期要求を送り、別受信threadがsemaphoreを起こす実装がある。callback側にはThreadSafeFunctionを使用する。既存の [ExperimentalObsClient](../app/services/experimental-obs-client.ts) はrenderer上のstdoutイベントでPromiseを完了する方式なので、その同じevent loopをブロックして待つだけでは応答を処理できない。

推奨は **同期request/responseと非同期eventを持つ小さなNode-API transport + JS互換facade + 別プロセスnative/libobs**。Node-API transportは通信・プロセス終了検知・event配送へ限定し、N Airのアプリ管理を持たせない。Workerと共有メモリ等のJS同期化方式も原理的な候補ではあるが、大きな応答、shutdown、障害時の待機解除を追加設計する必要があり、今回は第一候補にしない。OSNの無期限待機をそのまま仕様にはせず、期限・切断・遅延応答・再入の扱いを先に定める。

**2026-10-28の調査用限定実証で、Node-APIの同期request／非同期event方式は基点のElectron 44.7.2 renderer上で成立した。** 小応答・4MiB応答、setter直後getter、連続400要求、通知callback内からの同期getter、通知配送、100通知の順序、応答timeout、遅延応答の破棄、backend終了時の待機解除、再接続、close後拒否を確認した。stdinを読まないbackendへの4MiB送信も、100ms期限に対し最終試験では約111.3msで解除し、backend終了は約3.6msで待機解除した。これは性能保証値ではない。Electron 44.5.1でも同じ限定条件は成功した。

実証はsession内の `transport-preflight` に独立したC++ addon、合成Node backend、隔離Electron profileを置き、既存アプリ／native本実装には追加していない。MSVCによる直接addonコンパイル（CMakeプロジェクトではない）と `electron-44.7.2\electron.exe electron.cjs` は **PASS**、正常終了後の該当processは残っていない。古いElectron用Node-API 7 header/import libraryでも、Electron用のdelay-load hookを付ければ動作した。初回は絶対パスのelectron package requireの誤り、次にdelay-load hook欠落でrenderer crashとなったため修正して再試験した。最初の試作には送信詰まりを期限に含めない欠陥があり、送信を別threadへ移しcancel・backend終了で解除する検査を追加して成功した。

この結果は通信の原理成立を示すだけで、製品transport完成ではない。製品では永続送受信thread、要求ID／世代、frame上限、送信を含む単一deadline、破損frame・切断・子process再起動、通知解除／バックプレッシャー、cleanup hookとjoinの競合を受入条件へ固定する。JS同期待機中は通知callbackを実行せず、応答は専用受信threadが処理し、通知はevent loop再開後に順序配送する。callbackからの後続同期呼出しは可能とするが、同じ接続の未完了要求への再入は拒否する。製品化前の詳細ストレス・libobs実callback・配布形態での回帰は後続段階であり、限定実証のPASSを全面移行の承認や全体互換と扱わない。

#### 再利用するもの／持ち込まないもの

| 対象                                                                                              | 判断                                                                                                                                           |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [Engine/Displayとlibobs RAII](../native/n-air-obs/src/obs-bridge.hpp)                             | 再利用候補。名前検索に公開sourceが必要なため、private source/sceneだけの現方式をそのまま採用しない                                             |
| [SDK/runtime生成](../native/n-air-obs/scripts/build-video-sdk.ps1)、plugin runtime取得・既存patch | 再利用候補。OBS `a14a0c90dd99ddc25d3079362bc18f2282560518` とpublic OSN runtimeを固定しているが、配布pluginとの全ABI・機能互換の受入は別途必要 |
| 出力・音声・properties・HWND previewのlibobs操作                                                  | 部品単位で再利用候補。OSNオブジェクト契約へ接続し直し、既存の限定試験を全面受入に流用しない                                                    |
| SceneStore/AudioStoreの専用永続model・file書込、ExperimentalCollections/codec                     | 新構成の通常保存経路へ持ち込まない。既存保存経路を維持するためのfixtures・保持観点だけ再利用                                                   |
| experimentalのUI・service分岐とproperties manager再実装                                           | 一括移植しない。既存N Airを使う                                                                                                                |

過去に取得・コンパイルしたOSNはローカルsessionの `obs-studio-node-0.25.56` checkoutに残り、`build-ninja` 内の `obs_studio_client.node` と `obs64.exe` を確認した。checkout HEADは `77cc08647ac7b3018e5064e7d9bda74f62d5c549`、package.jsonは0.3.99。一方、基点の依存とinstalled packageは配布版0.25.56。追加調査で、このHEADがローカルのtag `0.25.56` と一致し、そのworkflowが `LibOBSVersion: 30.2.4sl41` を指定することを確認した。[配布releaseの説明](https://github.com/n-air-app/native-deps/releases/tag/osn0.25.56) もOSN tag `0.25.56`、Electron 29.4.3、LibOBS 30.2.4sl41を参照する。したがって調査用sourceの対応根拠はdirectory名ではなくtagと配布releaseにある。ただし配布バイナリがそのsourceから再現可能なことまで検証したわけではない。OSNコードを移植する場合は各ファイルのlicense・著作権表示・配布時の義務を先に確認する。今回コードのコピーは行っていない。

#### 型付き契約の棚卸し（追加調査）

基点の `app` / `obs-api` のTypeScriptファイルをgitから読み、installed OSN 0.25.56の型定義とTypeScript checkerで解析した。テストファイルは除外し、型のみのimportは実行契約に数えない。抽出結果は **282種類の宣言メンバー参照、734参照箇所**。enum定数、factory/exportの入口、callbackのpayload、設定のデータフィールドも含むので、282個のnative関数が必要という意味ではない。named importの関数直接呼出しはこの範囲で0件。JavaScriptの起動・package境界、plugin独自IPCは別途直接確認した。限定した `obs` / `obsInput` 等のreceiverに対するanyアクセスの警告は0件だが、任意の動的コード全体の不在証明ではない。

| 分類                | 基点で必要な主な操作・責務                                                                                                                                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 起動・接続          | IPC.host/disconnect、working directory、initのEVideoCodes、終了sequence、locale、出力source、統計と切断エラー                                                                                                           |
| Source/Input/Filter | factory.types/create/fromName、id/name/flags/outputFlags、settings/update/save、properties/configurable、enable/mute/volume/syncOffset、寸法、deinterlace、filter列挙・検索・順序・追加・除去・release、interaction入力 |
| Scene/Item          | create/fromName、source、add/getItems/findItem/moveItem/duplicate、item ID、position/scale/crop/rotation、visible/selected、scaleFilter、blending mode/method、video context、remove/release                            |
| Transition          | create、settings/properties、set/start/getActiveSource、studio duplicateとrelease、Globalの出力source参照                                                                                                               |
| 音声                | fader create/attach、db/deflection/mul、volmeter create/attach、callbackのsourceName/peak、monitoring/audioMixers、音声context reset                                                                                    |
| Properties          | count/first/get/next、name/description/type/value/visible/enabled、number/list/path/text/editable-list詳細、buttonClicked、更新後の再取得                                                                               |
| Video/Display       | VideoFactory.create、video/legacySettingsのgetter/setter、destroy、encoded/skipped frame、HWND displayとsource preview、move/resize、padding/guide/UI、preview offset/size                                              |
| Settings/Output     | カテゴリschema、動画device、saveSettings、映像/音声reset、stream/record/replay開始停止、replay hotkey/最終file、output callbackと解除                                                                                   |
| 実行enum            | 映像・色・range・scale、source flags、deinterlace、blend、property種別、interaction、output/video/IPCエラー。値は既存OSNの値を維持                                                                                      |

`addItems` と `getSourcesSize` はnative独自のbatch機能ではなく、OSNのJS helperがInput.fromName、Scene.add、寸法getterを順次呼ぶ。新facadeでも同じ契約を構成できる。大きなbatch専用modelを追加する必要はない。

settingsは単なるJSON辞書ではない。OSNのgetSettings/saveSettingsはGeneral/Stream/StreamSecond/Output/Audio/Video/Advancedに分岐し、Stream保存ではservice更新、Advanced保存では非配信時のvideo reset・SDR/HDR level適用・monitoring device更新まで行う。基点N AirはStreamSecondを画面から除外する。N Air独自のTranscription/Comment/CommentSpeech/SubStream等は既存サービスの責務であり、nativeへ移し替えない。出力のsimple/advanced、encoder propertyに応じたschema・既存configの適用責務は置換側に残る。

#### 派生libobs・pluginの静的互換性（追加調査）

- OSNのVideo実装は `obs_create_video_info` / `obs_set_video_info` / `obs_video_mix_get`、itemはcanvas setter/getter、displayはrendering canvas/modeを使う。通常のupstream libobsを無条件に採用できる境界ではない。
- 現SDKのpin `a14a0c90dd99ddc25d3079362bc18f2282560518` / `30.2.4sl41` はこの派生APIを公開しており、ローカルOSN SDKのheaderにも同じAPIがある。既存horizontal contextを無視してUI側を変更する必要はない。**OBS系統の更新とOSN置換を同時に行わず、まずこの系統で互換性を固定する。**
- MSVC dumpbinでinstalled OSNのobs.dllと生成runtimeのobs.dllを比較した。exportは双方1793、旧exportの欠落は0。さらに配布plugin DLLのうちobs.dllをimportする27本を照合し、生成obs.dllにないimport symbolは0。これは名前レベルの静的検査であり、struct layout・実行時処理・遅延loadまでのABI受入ではない。
- 27本のうち生成runtimeにないのは `nair-loudness.dll`。残る26本はobs-text以外の25本がinstalled packageとbyte一致し、obs-textは既存font patchによる再生成。動的調査ではloudnessはsource/filterを登録しない独立メーターmoduleであり、先の「旧保存filterから参照され得る」という推測は訂正する。隔離runtimeへinstalled DLLを追加するとmodule loadは成功した。現runtime取得手順はRTVC/substreamを追加するがloudnessを追加しない。必要性とメーター連携を契約調査で区別し、必要なDLLを配布manifestから落とさない。DLLロードの成功を音量通知の互換受入とはしない。
- RTVC/substream/browser/NDIの直接DLL依存では、runtime内とWindows System32で見つからない名前はUCRT API-set名のみだった。API-setはWindows loaderの契約であり、これを物理DLL欠落とは判定しない。VVFX/CEF/NDI等の実行時loadや機能成立はこの検査では未確認。
- [SubStreamService](../app/services/substream/SubStreamService.ts) の旧経路は `NAirSubstream` named pipeへstart/stop/enumEncoderTypes/statusを送る。2026-10-28時点はユーザー指定により必須範囲から除外していたが、その後の明示指定により **既存nair-substream DLLをbackend内実装へ置換する方式を対象へ追加** した。サービス・設定形式は維持し、native選択時は互換facadeから `substream.*` を同期要求する。通常OSNのnamed pipe経路は維持する。
- source whitelistはimage/color/browser/media/slideshow/text、各capture、DeckLink/NDI/LIV/OVR/VLC、process audio、RTVC/Spout。利用可能な型だけを表示する既存挙動を維持するが、「未登録なら隠せば互換」の意味にはしない。登録されるsource/filter/encoder一覧と保存fixtureの型IDをOSN側と比較する。

#### plugin動的調査の一次結果（2026-10-28）

候補とinstalled OSN runtimeを同じ既存backendでロードし、module・source/filter/transition/encoderの登録を比較した。配布plugin 27本の内訳は、module初期化／登録成功22本、環境不足3本（CoreAudio AAC、DeckLink、VLC）、候補DLL欠落1本（loudness）、ユーザー指定の対象外1本（サブ配信）。登録成功を全機能互換とはしない。NDIはsystemに導入済みのNDI 6 runtimeを実際にloadしており、runtime単体完結とはしない。

生成ローカルHTMLのbrowser描画・更新・再起動とCEF子process終了、RTVCの停止設定編集・復元とVVFXロード、生成音／gain filter、停止media復元、cropと各transitionの生成映像は限定成功。初回Node v26の結果は履歴に留め、追補はNode v24.22.1で実行した。動的登録、helper配置、browser、RTVC、generic input、media保存復元、generic effectsの重要成功7 commandsを再確認した。

同一backend binary・同一生成素材で候補とinstalled OSNのlibobsを比較し、二つの初回失敗を分類した。

- media seek位置assertionは**両runtimeで失敗**。候補libobs固有障害ではなく、既存実験backend／runnerとmedia plugin間の非同期seek契約問題。新しいブリッジの原理成立を否定しないが、seekの機能受入は未完了として工程3へ引き継ぐ。単に既存側も失敗したことを修正不要の根拠にしない。
- legacyTransform解除assertionは**古いrunnerの期待との不一致**。現契約の精密変換保持・編集・再読込を検証する調査runnerでは、両runtimeで14ケース成功。これは生成fixtureでの限定受入であり、既存保存の全面互換を保証しない。
- loudnessはsource/filter登録import不在、callback・pipe構造と動的catalogから**独立metering module**と確定。契約担当の中間報告では基点N Airはこの独自連携を使用せず、必要な音量計測はVolmeter／Faderである。基点の使用経路の根拠を全契約表で確定するまでは暫定とし、DLL欠落を通常音量計測の必須障害と混同しない。配布plugin全体を維持する場合の同梱漏れと、使用APIの互換受入を区別する。

この比較によって候補libobs固有の原理障害は見つからなかった。物理デバイス、外部通信、hardware encodeや全plugin機能は製品の受入工程で確認する対象であり、今回の限定成功と区別する。追補証拠はsessionの `osn-preflight-plugin-evidence.json` の `followup` に保存した。

AMF/QSVのhelper起動は当初error 2となったが、隔離コピーしたbackend exeの隣へ `obs-amf-test.exe`／`obs-qsv-test.exe`／`obs-nvenc-test.exe` を配置すると起動エラーが解消した。libobsの `os_get_executable_path_ptr` が実行exe基準でpathを返すため、pluginのcwdやruntime path設定だけでは足りない。backendとhelperを同じ配布ディレクトリに置くことをpackage条件に固定する。hardware encodeの実出力成功を示すものではない。

調査は生成素材と隔離profileのみ。個人データ・認証・物理入力・外部配信を使っていない。loudness補完とhelper配置は調査用コピーのみで、元runtime／製品scriptを変更していない。報告された所有processは全て終了している。

#### 契約調査の保存状態と直接補完（2026-10-28）

契約担当の終了通知を調査完了とは扱わない。保存された `osn-preflight-acceptance.json` は282 member／734 usageの中間表で、全282行が `pending_detail_merge`。個別の戻り値・失敗・寿命・通知・受入根拠を確定した表ではない。最終responseと成立判定の成果物も得られなかったため、この担当への再依頼を終了し、直接補完へ切り替えた。事前調査完了・本実装着手可の判定は保留する。

直接補完では、OSNのvideo/display/outputが使うStreamlabs固有拡張を候補SDKと候補libobsソースで照合した。`obs_create_video_info`／`obs_remove_video_info`／`obs_set_video_info`／`obs_get_video_info_count`、`obs_video_mix_get`／`obs_encoder_set_video_mix`／`obs_get_video_rendering_mode`、`obs_set_video_rendering_canvas`／`obs_get_multiple_rendering`／`obs_set_video_rendering_mode`／`obs_render_texture` は候補に宣言・ソースが存在する。既存の1793 exports比較と合わせ、欠落symbolによる原理障害は見つかっていない。struct ABI・既存画面経由の同等動作は別の受入であり、候補を同時にupstream OBSへ置き換えない。

再利用単位は、(a) settings/configとservice/encoder/output適用を一組、(b) HWND worker・display描画・選択枠と座標処理、(c) handle managerと型別ownership遷移。OSNのsettings保存はconfig書込みだけでなくserviceやencoderを更新するため、単なるJSON cacheへ縮小しない。displayにはcurrentScene／nodeobs_apiへの依存があり、adapterが必要。所有権もFromNameの一時参照解放、sceneのitem除去、inputのremove、transitionのreleaseを区別する。ファイルを丸ごとコピーして終える根拠にはしない。

OSNの該当ソースheaderはGPL-2.0-or-later、LICENSE本文はGPLv2、N AirはGPLv3。再利用時は著作権・license・免責を保持し、変更の告知と日付を記録する。配布binaryに対応するbridge/libobs/pluginの適用対象source、patch、interface定義、build/install scriptをreleaseと対応させて提供する方式を採る。上流URLだけで独自binaryの対応sourceを済ませない。CEF／NDI／VVFX等は個別の再配布条件を棚卸しする。これは実装上の遵守計画であり法的保証ではなく、個別assetの配布表は未完。

基点へのtext検索ではapp／obs-api／main-processにloudness連携は見つからず、通常音量計測は `app/services/audio/audio.ts` のVolmeterFactory／FaderFactory経由。型付き抽出の未解決anyは0だが、動的構築呼出しの不存在証明ではない。TS以外のruntime参照も確認し、`main.js` のplugin一覧取得が `node_modules/obs-studio-node/obs-plugins/64bit` を直接解決する追加境界を発見した。選択backendの共有runtime pathへ集約する変更対象に含める。

callbackの直接読解では、source通知は `{name,width,height,flags}[]`、volmeterは `{sourceName,magnitude,peak,inputPeak}[]`、outputは `{type,signal,code,error,service}`。登録はtrue、解除はundefinedを返す経路を確認した。volmeter登録だけではglobal workerが開始されず、source callback登録による約50msのGlobalQuery workerにmeter配送も結び付いている。新transportでこの暗黙依存を見落とさない。解除時のworker join／TSFN Releaseは既にqueueされたJS通知が届かないことの証明にはならず、購読世代による配送遮断を受入条件とする。outputにはcallback例外時の再送があるため、置換側の例外処理で状態遷移を二重適用しない。

settingsのカテゴリdispatchではGeneral→globalのBasicWindow、Stream／StreamSecond→service保存と成功時update、Output→simple/advanced、Audio／Video→専用保存、Advanced→非配信時video resetとSDR/HDR設定・monitoring更新を確認した。ユーザー除外の独自SubStream pipeとStreamSecondカテゴリは別物であり、カテゴリを勝手に削除しない。parameter別schemaとconfig key・runtime反映の全対応表はまだ未完。

直接補完の根拠・SDK行番号・限界・残件はsessionの `osn-preflight-feasibility.json` に保存した。通信原理とpluginの限定調査は完了したが、個別契約表、settings適用対応、配布asset条件の確定は残る。

#### 本実装を開始する前の判定ゲート

**追加の静的調査で置換境界は具体化したが、事前調査完了・全面置換可能の最終判定はまだ出さない。** 次の残件を調査または限定実証で閉じるまで、新branchで通常機能の再実装を開始しない。

1. 契約棚卸しを全memberの受入表へ落とす。getter/setter、null/失敗、参照寿命、callbackのpayload/解除/順序、settings schemaとconfig保存の対応を固定する。実装件数ではなく各契約の受入条件を持つ。
2. **通信方式の原理成立は限定実証済み**。本移行と分離したElectron 44.7.2 renderer試作で同期大小応答・setter/getter・通知callback内の同期要求・backend終了・送受信deadline・close／再接続を確認し、待機解除とlate response破棄が成立した。未完了要求中の再入は拒否する仕様とし、同JS threadでは同期待機中に通知を実行しない。製品の詳細ストレス・通知解除・cleanup競合は接続境界の受入へ引き継ぐ。
3. 新しいアプリmodelを作らず、候補runtimeでsource/filter/encoder登録と対象pluginの動的依存を確認する。loudness欠落、RTVCの動的runtime、CEF・capture・NDIのprocess前提を調べる。サブ配信は後続のユーザー指定によりbackend内へ統合し、旧DLLのロードを除外する。静的symbol照合だけで受入にしない。
4. 必要なOSN固有settings/display/ownership処理の再実装範囲と再利用可能なlibobs部品を確定し、license・配布source対応を含めて実装開始可否を記録する。限定実証の成果物と未受入項目を本実装の完成扱いにしない。

#### 基点からの変更箇所を集約する条件

基点の `obs-api/index.js` は `window.require('obs-studio-node')` を転送する一箇所で、webpackは `app` と `node_modules` を解決し、既存packageは `obs-api` と `node_modules` を同梱する。したがって、接続選択・互換facadeをこの境界へ置き、Node-API addon／別process exe／runtime配置を専用native領域とpackage設定へ追加する。子windowでは既存ServicesManagerのproxyを維持し、factory呼出しや初期化でbackendをwindowごとに起動しない。

直接 `obs-studio-node` から取り込むruntime enumは、OSN非依存の互換定数へ統一する必要がある。これはimport経路の限定変更または明示的なresolverで集約し、全サービスへのnative分岐追加で回避しない。型だけのimportはruntime依存と区別する。最終的にOSN依存を外す際は宣言もfacade側へ持たせるが、互換受入中は従来OSNモードを残せる構造にする。

許容する既存差分は接続選択、直接runtime importの統一、起動／終了時の障害報告、ビルド／packageへの専用成果物同梱とそのテスト。既存UI・サービス・コレクション保存へのbackend別分岐、新しい通常保存model、子画面専用サービスを必要とした時点で境界を再評価する。packaged exe／DLL／plugin／dataはasar内から直接loadできないため明示的に展開配置し、絶対runtime pathを渡す。runtimeの相対cwd依存や開発PCのnode_modulesを製品の成立条件にしない。

#### 工程と中止条件

0. **事前調査と成立判定**：上記判定ゲートで全契約、OSN固有責務、plugin/runtime、再利用範囲、変更箇所、完成条件を確定する。ソースだけで判断できない点は調査用限定実証で閉じる。成立を左右する未解決事項が残る間は本実装に進まない。
1. **接続境界の実装**：事前調査で採用したtransportとfacadeを実装し、固定済みの同期・通知・ownership契約を回帰試験へ組み込む。事前調査を省略してこの段階で方式を探さない。
2. **通常起動＋既存保存経路**：起動時に必須なsettings/video/音声を接続し、色ソースと共有配置で既存コレクションサービスのOSN→native編集保存→OSN再読み込みを通す。専用import/saveコマンドだけでは合格にしない。
3. **既存編集画面**：source種別、scene/item、folder、filter、properties、audio、transition/studioを契約表ごとに受入する。読めるだけでなく作成・更新・削除・再起動・保存復元を確認する。
4. **出力と固有plugin**：配信、録画、リプレイ、各encoder、browser/RTVC/キャプチャ・外部連携、異常終了を受入する。pluginの登録成功と実映像/音声出力を区別する。
5. **packageと置換完了**：既存N Airへの差分を境界へ集約し、OSN/native双方の回帰、インストール済みpackageでの起動・保存・配信録画・終了を通す。

完了判定は契約表の全必須項目の実動作受入＋保存往復＋package＋差分集約。API参照件数・unit test件数を完成率にしない。現調査で「専用アプリ管理の再実装をやめる境界」は決められるが、通信原理とpluginの限定調査は完了した一方、全instance契約とsettings適用対応・配布条件の固定が残るため、調査完了や完成日数をまだ保証できない。

### 最終構成の必須条件（2026-10-28 ユーザー確認）

- 元のN Airのソースはできるだけ変更せず、バックエンド差異と置換に必要な処理はアダプター／専用サービスへ集約する。
- 受入・機能安定化のための一時的な既存ソース改変は許容する。ただし、その状態を最終構成として固定しない。現段階での一括撤去を優先して受入済み機能を壊さない。
- 安定化後、完成判定の前に既存ソースへの差分を棚卸しし、一時変更の撤去・集約と接続差分の最小化を行う。残す変更は必要性と通常OSN側への影響を明示し、両バックエンドで回帰確認する。
- 機能受入のPASSだけで完了とせず、この構成整理も完了条件に含める。不要依存の削減とは別の必須工程として扱う。

### 既存保存データの互換性（2026-10-28 ユーザー確認）

- OSNの置換は既存N Airの保存形式・コレクション管理を維持することを含む。ユーザーに旧形式のインポートやnative専用形式への移行を要求する構成を最終形としない。
- 既存形式の読み込み時のソース生成、保存時の設定取得を専用アダプターでnativeへ接続する。内部のIPCモデル変換は許容するが、永続形式の変更とは区別する。現在のExperimentalCollectionsと旧形式converterは暫定実装であり、その限定受入を既存形式の直接読み書きの完成と扱わない。
- ソースID、共有参照、配置・フォルダー、フィルター、音声、ホットキー、transition、properties manager設定を保存復元し、未対応・未知のデータを黙って削除・初期化・上書きしない。既存の解像度変更時の配置調整契約も維持する。
- OSN版で保存したデータをnative版で読み込み・編集・保存し、OSN版で再読込する往復互換性を確認する。JSONのバイト一致ではなく、既存形式の意味と設定の保持を確認する。
- 今後はこの永続化境界の整理を優先する。既存の個人データへ直接書き込まず、生成fixtureと承認された設定コピーで検証し、読み込み・保存失敗時の元データ保護を確認してから通常データへ接続する。

10月16日に実施したのはコードと既存受入スクリプトの調査および記録のみ。10月27日はP1の共用画面、P3のメーター応答、P4の起動経路、P5の停止RTVC追加を修正し、限定受入を実施した。P2の単純な色ソース追加では報告を再現できていない。実入力・外部連携・全面同等受入は未完了。

## 既存ファイルの保存セッション接続（進行中）

- [native-collection-session.ts](../app/services/native-collection-session.ts)で、明示的に選択された既存ファイルの元document・元bytes・測定済み実寸・IPC identityを保持する。保存はcodecの意味一致検証と[native-collection-file.ts](../app/services/native-collection-file.ts)の同一内容確認／原子的置換を通す。保存を繰り返しても開いた時点のIPC identityを維持する。個人profileの自動探索は行わない。
- nativeの`collection_snapshot`はscene/resourceとaudioの永続modelを返し、UIのhotkey hold・meter・studio programを保存入力に使わない。既定snappingと精密transformに一致する冗長な実寸だけを専用境界で除き、未知field・表現不能な編集は拒否する。既定値以外のsnappingはまだ既存形式に対応しないため拒否する。
- 暫定の`stageImportWithProbe`で開いた既存形式ファイルを保存セッションへ接続し、`ExperimentalObsService.collectionCommand('save-existing', ...)`から永続IPCを取得して元ファイルへ保存する。通常OSN側のコレクションサービス・UIは変更していない。
- Node 24.22.1の`pnpm run test:unit:app --runInBand --runTestsByPath app\services\native-collection-session.test.ts app\services\experimental-collections.test.ts app\services\experimental-obs.test.ts app\services\native-collection-codec.test.ts app\services\experimental-legacy-converter.test.ts app\services\native-collection-file.test.ts`はPASS（typecheck、6 suites／417 tests、繰り返しtopology保存のidentity回帰を含む）。対象ESLint、`node --check native\n-air-obs\test\collections.mjs`、`git diff --check`もPASS。CMake Toolsは構成失敗、診断なし。native永続snapshotの実行とOSNでの再読込は未検証。
- **読み書き完成ではない。** 保存操作のUI／通常コレクション管理への接続、再起動後の保存セッション復元、scene/resource/filterの追加・削除、nativeの既定値全体の受入、C++ビルドとnative実行、OSN→native編集保存→OSN再読込が残る。現セッションのfile保護は楽観的照合であり、複数プロセス間CASではない。既存形式の読めないデータを上書きしない制約を維持する。

## 2026-10-28 既存保存形式への配置追加・削除・並び替え

- [native-collection-codec.ts](../app/services/native-collection-codec.ts)の専用層で、既存ソースを共有する配置の追加・削除・並び替え・シーン間移動を書き戻す。既存配置IDと共有参照、配置単位のhotkeysを維持し、新規配置には既存IDと衝突しない保存IDを付与する。入力documentとnative snapshotは変更しない。保存後の再読込・再保存でもIDを維持する。
- 再読込で順番に振り直されるIPC IDは、保存IDから対応づけて比較する。後続シーンのfilter ID、nested scene参照、hotkey所有者も含めて検証し、counterだけでなく割当順の違いを永続設定の変更と区別する。未知fieldや実際の設定不一致を無視しない。
- 重複ID、既存resource等とのnative ID衝突、既存配置の保存ID改ざん、未解決参照、削除済み配置へのhotkey、全配置を削除して未参照resourceが残る編集は返却前に拒否する。最後の参照削除に伴うresource削除は次工程であり、現段階では対応完了としない。
- 生成fixtureで共有配置、移動・削除とhotkeys、nested scene、後続scene filter、回転・反転と解像度調整、新規ID衝突回避を検証。Node 24.22.1の`pnpm run test:unit:app --runInBand --runTestsByPath app\services\native-collection-codec.test.ts app\services\experimental-legacy-converter.test.ts` **PASS**（typecheck、2 suites／147 tests）。`pnpm exec eslint app\services\native-collection-codec.ts app\services\native-collection-codec.test.ts` **PASS**。Problemsは両ファイルともエラーなし。初回の型エラーとfixture内の非JSON共有参照を修正して再実行した。
- **実行経路への接続、実OSN再読込は未実施。** source／scene／filterの追加・削除、folder、native snapshot整形、既存collection管理への接続、原子的保存・失敗時保護が残る。今回、元サービス・UIと個人profileには変更・アクセスしていない。

## 2026-10-28 既存保存形式へのホットキー・transition書き戻し

- [native-collection-codec.ts](../app/services/native-collection-codec.ts)の専用層のみを拡張し、general／source／global audio／scene／scene itemのホットキー追加・変更・削除を元のHotkeysNodeへ戻す。native IDを保存bindingsへ混入させず、所有者を既存IDに対応づける。所有者間のリスト順は保存時のgroup順と区別するが、bindingsの内容・順は保持する。未知の所有者、複数scope、未対応actionは拒否する。
- cut/fadeのtransition定義の追加・変更・削除、default切替、scene間connectionを既存TransitionsNode schemaVersion 2へ書き戻す。scene参照は元のIDへ戻し、未変更のtypeV2／propertiesManagerSettingsは保持する。編集時のcut/fade型は旧版が読めるtypeへ保存し、defaultと派生duration／transitionが一致しないsnapshotは拒否する。
- Node 24.22.1の`pnpm run test:unit:app --runInBand --runTestsByPath app\services\native-collection-codec.test.ts app\services\experimental-legacy-converter.test.ts` **PASS**（typecheck、2 suites／136 tests）。`pnpm exec eslint app\services\native-collection-codec.ts app\services\native-collection-codec.test.ts` **PASS**。初回のsource hotkey fixtureに音声を持たない色ソースを使い拒否されたため、対応対象のbrowser fixtureへ修正して再検証した。
- **実行経路への接続と実OSNでの再読込は未実装・未実施。** source／scene／placementのtopology変更、folder、native snapshot整形、既存collection管理への接続、原子的保存が残る。元サービス・UIの変更、個人profileへのアクセスは行っていない。

## 2026-10-28 既存保存形式への書き戻し境界（第一段階）

- [native-collection-codec.ts](../app/services/native-collection-codec.ts)に、副作用のない既存形式の書き戻しを追加。既存RootNodeを複製し、native snapshotの表現可能な変更を反映した後、再読込した内部モデルとの一致を確認する。不一致・未対応編集は返却前に拒否し、元のdocumentとsnapshotは変更しない。OSNのオブジェクト生成、ファイルアクセス、入力・ネットワークアクセスは行わない。
- 生成fixtureで既存IDと共有参照、色のpacked設定、browser/slideshow設定、メディアパス、filter設定、グローバル音声のchannel／負のsyncOffset、既存hotkeys／scene参照、active scene、小数精度のtransformと保存時解像度を保持する往復を確認。変更のないdocumentは省略されていたoptional fieldsも含め構造一致。native割当counterは永続設定へ混入させない。
- Node 24.22.1の`pnpm run test:unit:app --runInBand --runTestsByPath app\services\native-collection-codec.test.ts app\services\experimental-legacy-converter.test.ts` **PASS**（typecheck、2 suites／125 tests）。`pnpm exec eslint app\services\native-collection-codec.ts app\services\native-collection-codec.test.ts` **PASS**。初回の型エラーとimport lintを修正し再実行した。
- **実行経路への接続は未実装。** 現在は同一topologyの表現可能な編集が対象。追加／削除／並び替え、folder、hotkey編集、transition編集などは拒否し、未知設定も既存converterの拒否方針を維持する。unknownの無言削除はしないが、それを対応完了とはしない。既存SceneCollections管理への接続、native snapshot整形、原子的保存・失敗時保護、実OSN再読込の受入を次工程とする。個人profileへ書き込んでいない。

## 2026-10-28 コピー／貼り付け処理の専用層集約

- ClipboardServiceのnative itemコピー・貼り付け、filter snapshotコピー・貼り付け、データ有無判定を[native-clipboard.ts](../app/services/clipboard/native-clipboard.ts)へ移した。サービス側には専用層への接続とstate mutationを残す。backend・依存サービスを遅延取得し、通常OSNのinit／copy／pasteでnative backendを起動しない。
- ACK後だけ選択を更新する契約、貼り付け失敗時の選択維持、明示source IDと現在選択のfilter操作、Error以外の失敗内容の記録を回帰で確認。backend.runの失敗処理とclearの既存契約は変更していない。
- Node 24.22.1の`pnpm run test:unit:app --runInBand --runTestsByPath app\services\clipboard\clipboard.test.ts app\services\selection\selection.native.test.ts app\services\selection\selection.test.ts` **PASS**（typecheck、3 suites／24 tests）。対象3ファイルの`pnpm exec eslint` **PASS**、Problemsエラーなし、`git diff --check` **PASS**。初回の追加テストに型エラーがあり、assertion修正後に再実行した。
- Node 24.22.1の`pnpm run compile` **PASS**。`node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793160970985`）、`node scripts\experimental-obs-ui-test.cjs --legacy --behavior-compare` **PASS**（`1793161029856`）。両版snapshotsの構造一致、両cleanupのalive／listeningPorts空を確認。
- コピー／貼り付け自体の共通メイン画面受入は`node scripts\experimental-obs-ui-test.cjs --main-folder` **PASS**（`1793161271144`）。フォルダー選択のコピー・参照貼り付け・複製貼り付け、独立resource、選択projection、再起動復元を確認し、cleanupはalive／listeningPorts空。behavior-compareだけをClipboardServiceの直接受入とは扱わない。
- 旧専用画面の`node scripts\experimental-obs-ui-test.cjs --clipboard`は **FAIL**（`1793161182220`）。共通メイン画面への移行後もExperimentalPreviewを待つため、コピー試験へ到達する前にタイムアウトした。cleanupはalive／listeningPorts空。この旧試験を成功扱いせず、共通画面のmain-folderを実行した。
- この変更は構成整理であり、nativeのsystem clipboard文字列／ファイル貼り付け、コレクションをまたぐ全操作、実入力・認証・配布版の同等受入は未完了。既存OSNの文字列貼り付けはURL判定からbrowser／textを作成し、ファイル貼り付けはimage／media／HTML／txtとディレクトリーの再帰folder作成を扱う。nativeには読み取り・シーン切替中止・非同期追加の接続が必要で、今回そこを実装済みとはしない。前節で記録した全体単体試験の既存失敗を解消したとは扱わない。

## 2026-10-28 追加候補・選択状態購読の専用層集約

- 追加画面のnative既存ソース候補判定を[native-source-selection.ts](../app/services/sources/native-source-selection.ts)へ移した。論理ソース種別、properties manager、キャラクター種別、versioned source ID、channel 0除外、active scene除外の契約は維持する。
- SelectionServiceのnativeモデル購読を[native-selection-lifecycle.ts](../app/services/selection/native-selection-lifecycle.ts)へ移した。ローカルのフォルダー選択保持、削除済みノードの除去、lastSelectedIdのfallback、シーン切替時の同期、同値時の無通知を4件の専用回帰で固定した。サービス側にはstate mutationとupdated通知のみ残し、OSN選択経路は変更していない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\components\sources\AddSource.vue.test.ts app\services\selection\native-selection-lifecycle.test.ts app\services\selection\selection.native.test.ts app\services\selection\selection.test.ts app\services\clipboard\clipboard.test.ts` **PASS**（typecheck、5 suites／33 tests）。対象6ファイルESLint **PASS**。追加画面とSourceOperationsの別試験も2 suites／32 tests **PASS**。
- VS Code compileタスクは成功したがNode 26で動作していたため、Node 24.22.1の`pnpm run compile`を再実行し **PASS**。その成果物で`node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793160455070`）、`node scripts\experimental-obs-ui-test.cjs --legacy --behavior-compare` **PASS**（`1793160513519`）。生成色で通常追加・シーン/source操作・再起動復元を再確認し、15段階のsnapshotsが構造一致。両cleanupのalive／listeningPortsは空。前節の最新媒体UI2件のcleanupも空を確認した。
- Node 24.22.1の`pnpm run test:unit:app --runInBand` **FAIL**（167 suites／2,200 tests PASS、2 suites／15 tests FAIL、2 todo）。失敗は今回未変更のDisplayテストでpreview callbackへ描画contextを渡していない1件と、SceneCollectionsテストからWindowsService経由で未変換のModeratorConfirmDialog.vueを読み込む14件。今回変更した選択購読・追加候補の試験は全体実行でもPASS。これらの既存テスト障害を今回の集約で解消したとは扱わない。
- 残存する同期createSource呼出しは、今回追跡した通常追加、コピー／複製、音声設定ではnative専用経路に迂回している。全公開API・全呼出しの到達性を網羅したという意味ではなく、同期APIの一括非同期化は行わない。実入力・認証・ニコニコ連携、長時間負荷、配布版、全既存差分の集約は引き続き未完了。

## 2026-10-28 nativeソース状態購読の専用層集約

- SourcesService内のnative source projection・差分判定・replay保存イベントを専用[native-source-lifecycle.ts](../app/services/sources/native-source-lifecycle.ts)へ集約した。state公開後にremoved／added／updatedを通知する順序、同値時の無通知、保持済みモデル参照の更新、main window限定接続を維持。RTVC・共通sourceイベントの接続はサービス側に残す。新しいサービス登録やOSN経路の変更はない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\app\app.test.ts app\services\crash-reporter.test.ts app\services\sources\sources.native.test.ts app\services\sources\sources.test.ts app\services\source-operations.test.ts` **PASS**（typecheck、5 suites／77 tests）。replayの共有resourceを1回だけ更新し、不完全イベントを無視する回帰試験も追加。対象9ファイルESLint **PASS**。Node 24.22.1の`pnpm run compile` **PASS**。
- 集約後の`node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793159871902`）、`node scripts\experimental-obs-ui-test.cjs --legacy --behavior-compare` **PASS**（`1793159930438`）。生成色の通常追加／プロパティ画面、シーン・source操作、再起動復元を確認し、両版15段階のsnapshotsを構造比較して完全一致。cleanupは両版alive／listeningPorts空。実RTVC入力・replay出力の全面受入ではない。
- source購読集約後の媒体UIも`node scripts\experimental-obs-ui-test.cjs --media-audio-controls` **PASS**（`1793160083253`）、`node scripts\experimental-obs-ui-test.cjs --legacy --media-audio-controls` **PASS**（`1793160140717`）。生成WAVの4操作・seek・音声信号・再起動復元を両版で再確認。
- 媒体判定集約後の起動終了回帰も`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --startup-only` **PASS**（`1793159695016`）、`node scripts\experimental-transitions-ui.cjs --legacy --startup-only` **PASS**（`1793159744439`）。全キャッシュ削除の実再起動は未実施。

## 2026-10-28 終了時保存抑止と媒体操作の専用層集約

- native終了時の最終`flushAll()`も、既存の`skipSavingOnShutdown`に従わせた。全キャッシュ削除の再起動だけ保存を省略し、通常・cache・cookieでは維持する。進行中の書込みの全面キャンセルや、実ファイル削除の受入を意味しない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\app\app.test.ts` **PASS**（typecheck、11 tests）。実relaunchメソッドの4条件と引数再構成・終了時flush有無を確認。初回はremote fixtureにrelaunch／getPathが不足して失敗し、fixture修正後に再実行。対象2ファイルESLint **PASS**。
- SourcesServiceのnative媒体検索・状態取得・4操作・seek検証を専用[native-media.ts](../app/services/sources/native-media.ts)へ移し、SourceOperationsの媒体capability判定も共用化した。resource IDからplacement IDへの変換、unknown_media_source、操作とseekの検証順、未取得時の寸法fallbackを維持する。SourceOperationsのstale_source・停止済みsource拒否・next／previousは既存契約のまま残す。OSN側の媒体操作実装は変更していない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\sources\sources.native.test.ts app\services\sources\sources.test.ts app\services\source-operations.test.ts` **PASS**（typecheck、3 suites／60 tests）。共有resourceのplacement削除後の再検索と、OSN媒体APIからnativeサービスを取得しないことも回帰試験で固定した。対象5ファイルESLintはimport順を自動修正後 **PASS**。backend側のcontrol／seekも同じcapability判定へ集約し、`pnpm run test:unit:app --runInBand --runTestsByPath app\services\experimental-obs.test.ts --testNamePattern media` **PASS**（8 tests、176 skipped）。対象backendファイルESLint **PASS**。
- Node 24.22.1で`pnpm run compile` **PASS**。最終ビルドの`node scripts\experimental-obs-ui-test.cjs --media-audio-controls` **PASS**（`1793159551257`）、`node scripts\experimental-obs-ui-test.cjs --legacy --media-audio-controls` **PASS**（`1793159608705`）。隔離profile・生成WAVで4操作・再生中／停止中／一時停止中seek・通常プロパティボタン・共通音声信号・再起動復元を確認。実入力・外部送信・全媒体pluginの同等性は未検証。全既存サービスの差分集約は未完了。

## 2026-10-28 クラッシュ状態記録の共通起動・終了を復帰

- `CrashReporterService`の配信状態取得のみ専用`crash-streaming-state.ts`へ集約。OSN側は従来のlive／offline、native側はstreamingEventsのstarted／stoppedを使用し、開始中・再接続中・停止中・errorだけでは状態を切り替えない。native側でOSNのStreamingServiceを取得しない。既に配信中の場合の初期反映、購読の置換、起動途中の購読未設定でも終了可能な処理を追加した。
- AppServiceのnative側にもbeginStartup／endStartup／beginShutdown／endShutdownを復帰。独立cleanupのいずれかが失敗した場合はclean_exitを記録せず、shutdownCompleteは引き続き送信する。正常終了を誤って記録しないための限定変更であり、終了失敗原因の全面診断やクラッシュ検出精度の全面受入ではない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\app\app.test.ts app\services\crash-reporter.test.ts` **PASS**（typecheck、2 suites／12 tests）。native OSN未取得、配信開始／再接続／停止、購読解除、既存配信の初期反映、旧未正常終了のcrash記録、cleanup失敗時に正常終了を記録しないことを確認。初回はmock matcherの型競合でtypecheck失敗し、mock.callsの件数確認へ修正して再実行。対象5ファイルESLint、runnerの`node --check` **PASS**。
- Node 24.22.1で`pnpm run compile` **PASS**。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --startup-only` **PASS**（`1793156569065`）、`node scripts\experimental-transitions-ui.cjs --legacy --startup-only` **PASS**（`1793156621800`）。新規隔離プロファイルで両版の文字起こし無効・client未開始と、実appStateファイルの起動後idle／終了後clean_exitを確認。両cleanupのalive／listeningPortsは空。実配信・プロセスクラッシュ注入・実マイク認識は実施していない。

## 2026-10-28 共通文字起こしサービスの起動・終了を復帰

- native起動でも共通`TranscriptionService`をeager initし、native終了時はbackend停止前に`shutdown()`する。文字起こし自体の実装や通常OSN経路は変更しない。既存プロファイルで有効かつモデル・入力条件が揃う場合は従来の共通サービスとして認識を開始し得るため、今回の試験は新規隔離プロファイルの無効状態に限定した。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\app\app.test.ts app\services\transcription\transcription.test.ts app\services\transcription\transcription-source.test.ts` **PASS**（typecheck、3 suites／63 tests）。native／OSNの起動順、backend初期化失敗時の共通処理、文字起こし停止例外後の独立cleanupを確認。appの対象2ファイルESLint、runnerの`node --check`、`git diff --check` **PASS**。runner全体ESLintには追加箇所以外の既存22指摘があり、全体PASSとはしない。
- Node 24.22.1で`pnpm run compile` **PASS**。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --startup-only` **PASS**（`1793156299222`）、`node scripts\experimental-transitions-ui.cjs --legacy --startup-only` **PASS**（`1793156352656`）。試験からserviceを初期化する前に`hasInstance`を確認し、両版ともenabled=false／activeStatus=disabled／client未開始と通常終了を確認。両cleanupのalive／listeningPortsは空。実マイク取り込み・認識精度・有効設定復元・文字起こしソースの全面受入は未検証。クラッシュ状態記録の省略はこの修正では残る。

## 2026-10-28 Mixerのbackend固有ライフサイクル集約

- `Mixer.vue.ts`からbackend選択・service保持・polling停止handle・mounted／beforeUnmountの実装を撤去。専用`native-audio-polling-lifecycle.ts`の`useNativeAudioPolling()`をsetupから接続する形へ集約した。50ms逐次polling・開始／停止タイミングは維持。通常OSN側ではnative serviceを取得せず、pollingも開始しない。全既存ソースの集約完了ではない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\components\studio\Mixer.vue.test.ts app\services\audio\native-audio-polling.test.ts app\services\audio\native-audio-polling-lifecycle.test.ts` **PASS**（typecheck、3 suites／12 tests）。既存の周期・遅延・失敗回復テストを専用polling側へ移し、mount前の未開始・通常OSN側のservice未取得・unmount後の遅延応答・停止handleの独立性を確認。初回はmockの差替え順が誤り独立性テストのみ失敗し、fixtureを修正して再実行。対象5ファイルのESLint **PASS**。
- 既存VS Code compile taskはNode 26.12.1で実行されたため検証結果に採用せず、PATHをNode 24.22.1へ設定して`pnpm run compile`を再実行し **PASS**。
- 同ビルドで`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline --meter-stereo` **PASS**（`1793155505427`）、`node scripts\experimental-transitions-ui.cjs --legacy --meter-baseline --meter-stereo` **PASS**（`1793155598055`）。隔離profile・生成stereo WAV・monitoring off・実機不使用で、両版2ch・左右約20dB差・短音3/3・mute／unmute・holdを確認。sample間隔中央値／P95／最大はnative 50.2／55.4／59.9ms、OSN 62.7／63.9／68.0ms。無負荷の短い試験であり、負荷下の性能改善や時間的同等性達成の根拠とはしない。両cleanupのalive／listeningPortsは空。

## 2026-10-28 音声のみ・非ループ素材の追加受入

- ログイン不要の共用runnerへ `--media-audio-controls`（生成10秒・48kHz・880Hz PCM WAV、loopあり）と `--media-once-controls`（生成MP4、loopなし）を追加。既存 `--media-controls`／`--sound-detector` はループMP4のまま。隔離プロファイル・offline testの通常main構造を使用し、実入力・monitoring・個人認証・外部配信は行わない。
- `node scripts\experimental-obs-ui-test.cjs --legacy --media-audio-controls` **PASS**（`1793148816683`）、専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --media-audio-controls` **PASS**（`1793148878492`）。同じ共通サービスの状態取得・seek・pause／play／stop／restart、通常プロパティ4ボタン、別PID復元後の設定・UI操作を確認。初回と再起動後、AudioServiceの共通volmeter streamで3サンプル以上かつpeak > -40dBを確認（発音・周波数分析や物理出力の試験ではない）。WAVの共通API上の寸法は両版とも0×0。一時停止中seek後の取得位置は0ms、停止中seek後は85msだった。
- `node scripts\experimental-obs-ui-test.cjs --legacy --media-once-controls` **PASS**（`1793149050055`）、専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --media-once-controls` **PASS**（`1793149121399`）。上記共通操作・通常UI・設定復元・音声信号に加え、再起動後の非ループ動画を8500msへseekし9000ms超まで進行、終端待ち後の位置保持、restartで先頭から再開を確認。映像終端の画素やOBSの終了通知そのものの受入ではない。
- 停止中6000msへのseek後にplayし、1秒後も位置が進まないことを両版で確認（MP4の先行観測 `1793148458945`／`1793148526200` はいずれも33msのまま）。WAV・非ループMP4でも同じ「playでは停止継続、restartで再開」の限定挙動をassert化。全形式の一般契約や停止中seek位置の保存を保証しない。
- 非ループ先行試験はOSNが既定値falseを設定JSONに持たず、undefinedとfalseの比較で失敗。OBS既定値を考慮したassertへ修正し再試験した。製品コードは変更しない。
- 最終共用runnerで既存 `node scripts\experimental-obs-ui-test.cjs --legacy --media-controls` **PASS**（`1793149219206`）、専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --media-controls` **PASS**（`1793149287148`）と `node scripts\experimental-obs-ui-test.cjs --sound-detector` **PASS**（`1793149351937`）。ループMP4・設定復元・信号検査、音声検出とメーター画素の回帰を確認。各cleanup空。
- 対象runnerのESLint、`node --check`、`git diff --check` **PASS**。最終WAV／非ループ両版のcleanupでalive／ports／listeningPortsは空。

## 2026-10-28 共通メディア操作の通常UI受入

- Node 24.22.1、隔離プロファイル、生成した10秒・320×180・880HzのループMP4で実施。`NODE_ENV=test`／`NAIR_OFFLINE_TEST=1`の通常main構造を使用し、実入力・monitoring・個人認証・外部配信は行わない。
- `node scripts\experimental-obs-ui-test.cjs --legacy --media-controls` **PASS**（OSN `1793147964996`）、専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --media-controls` **PASS**（native `1793148031110`）。通常ソース追加・プロパティ子画面で同じ4ボタン（play／pause／restart／stop）を確認し、UIによる一時停止中の位置保持、再生再開、停止中の位置保持、先頭からの再開を検証。別PIDで再起動後、resource ID・ファイルパス・loop設定・寸法の復元とプロパティ画面のrestart操作を確認。
- 共通サービス経由で再生中seekに加え、一時停止中4000msへのseek後のplay進行と、停止中6000msへのseekを観測。一時停止中／停止中のseek後の取得位置は両版とも約33ms（assertは0以上200ms未満）。一時停止中の指定位置はplay後の4300～6000msへの進行で確認。停止中seekの指定位置からのplay再開や他形式・非loop素材の同等性は未検証であり、停止中seekが即座に位置へ反映されるとはしない。前回の追加直後state 4／time 33msの原因まで確定したわけではない。
- 先行するUI試験はWebdriverIOの要素一覧mapを通常配列と扱って失敗。別の再起動試験はrunnerのrestart自体が終了操作を含むのにcloseを先行して失敗。いずれもrunnerを修正して再実行し、製品コードは変更しない。
- 共用runner変更後の専用runtime指定 `node scripts\experimental-obs-ui-test.cjs --sound-detector` **PASS**（`1793148120958`）。追加メディアUI操作後も、発声／無音／ミュート／解除、設定保存・別PID復元・再有効化、子画面メーター画素の受入を通過。cleanup空。
- `pnpm exec eslint scripts\sound-detector-ui.cjs`、`node --check scripts\sound-detector-ui.cjs`、対象の `git diff --check` **PASS**。最終両版のcleanupを確認し、alive／ports／listeningPortsは空。生成素材の限定受入であり、全メディア形式・全UI・応答時間の全面同等化を示すものではない。

## 2026-10-27 通常メイン画面の追加回帰

専用runtimeを明示し、隔離した新規プロファイル、生成素材のみで実施。個人認証・実マイク・音声monitoring・外部配信は使用しない。ただし下記は`NODE_ENV=test`と`NAIR_OFFLINE_TEST`を解除する通常起動試験であり、ネットワーク遮断試験ではない。

```powershell
$env:NAIR_OBS_RUNTIME = (Resolve-Path native\n-air-obs\build\video-sdk-runtime).Path
node scripts\experimental-obs-ui-test.cjs --main-audio
```

- 初回（`1793090090673`）はログイン案内でタイムアウトし、ミキサー検証には未到達。P4で通常オンボーディングを復旧した一方、runnerが初回案内を処理していなかった。製品側で案内を消さず、runnerが通常の「後でセットアップをする」をクリックするよう修正。finallyのWebDriver解放も5秒で有界化した。
- 再試験（`1793090215220`）**PASS**。元ミキサー／canvasの生成音、ミュート／解除、音量0／1・連続キー、詳細音声画面の音量／同期offset、生成global toneのプロパティ、global／scene間のフィルターコピー、非表示／全再表示と音声設定不変を確認。素材を削除後、通常起動で再起動し保存sceneの復元、正常終了を確認。`cleanup.json`は残留process／待受portとも空。

追加回帰（同じ専用runtime指定）:

- `node scripts\experimental-obs-ui-test.cjs --main-folder` **PASS**（`1793090302474`）。生成色によるフォルダー操作と再起動復元。
- `node scripts\experimental-obs-ui-test.cjs --main-rendering` **PASS**（`1793090354533`）。元context menu、描画enum値、locked placementとprojection、再起動復元。
- `node scripts\experimental-obs-ui-test.cjs --main-transfer` **PASS**（`1793090408109`）。生成色のグループ、シーン間copy／move／duplicate、元ungroup menu、再起動復元。上記3件とも終了後の残留process／待受portなし。
- `node scripts\experimental-obs-ui-test.cjs --main-source-types` **PASS**（`1793090529366`）。既存の設定専用helperを単独実行できる入口を追加。14種類を`executionApproved:false`で追加し、停止状態と通常プロパティ画面の存在・代表設定編集を確認。機器名／ID／値は証跡へ残さず、実captureなし。削除後の再起動復元、残留process／待受portなし。RTVCはこの14種類に含まれず、P5の別試験で扱う。
- `node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793090675844`）。生成色の追加・設定・transform・共有／独立参照・シーン操作・再起動復元。初回は初回案内未処理で失敗し、runnerの案内処理を共通化して再実行した。
- `node scripts\experimental-obs-ui-test.cjs --legacy --behavior-compare` **FAIL**（`1793090734667`）。再起動前の操作は進むが、再起動後はfixtureの2シーンへ戻り、Comparisonシーンが空になる。通常版保存先には1019 bytesの元JSONと5711 bytesの更新済みtmpが残っていた。終了ログはshutdownCompleteまで記録され、cleanupは残留なし。原因は未確定であり、両版の全手順比較PASSとはしない。既存FileManagerの`flushAll`には配列を`await`する実装と、locked時に待たずreturnする経路があり、保存終了待ちを次の切り分け候補とする。この時点では未修正だった（後続の保存待ち修正と再受入は下記）。

保存待ちの修正・再受入:

- 共通FileManagerで全flushを`Promise.all`で待ち、同一ファイルの進行中Promiseを共有するよう修正。再試行は同じPromise内で完了させる。書き込み中の更新・複数ファイル・失敗後の再試行を終了待ち試験に追加。容量不足の通知／再試行打ち切りは維持。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\file-manager.test.ts` **PASS**（型検査＋7 tests）。対象2ファイルのESLint **PASS**。
- VS Codeのcompile taskはNode 26で成功したがengine範囲外の警告があったため、Node 24.22.1のPATHで`pnpm run compile:ci`を再実行して **PASS**。
- `node scripts\experimental-obs-ui-test.cjs --legacy --behavior-compare` **PASS**（`1793091052980`）。先行失敗の再起動保存を含む全手順が成功。
- 専用runtime指定の`node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793091118620`）。両版の`main-behavior-comparison.json`を`assert.deepEqual`で照合し、全15段階のsnapshotが一致。cleanupのalive／ports／listeningPortsは両版とも空。
- 保存終了待ちのコード上の欠陥と修正後の再現試験成功を確認した。ただし、先行失敗についてOSのI/O時系列を採取したわけではなく、すべての保存失敗原因を解消したとはしない。15段階は生成色の限定状態比較であり、全UI・実入力・外部連携の全面受入ではない。

最新の `pnpm run build:nair-obs` **PASS**。native cwd、runtimeをPATHへ追加した `build\nair-public-properties-test.exe build\video-sdk-runtime` **PASS**（成功文言も合成metadata sourceの実態に修正）。先行するroot cwdからの実行は`unsafe_property_path`で失敗したため、規定cwdで再実行した。

この結果は生成素材による通常画面の回帰範囲に限定し、実入力・ニコニコ実連携や全体同等性の完成判定には用いない。

## 2026-10-27 同期・周期補正後の追加回帰

- native cwdの `node test\generic-effects.mjs build\video-sdk-runtime` **PASS**（`generic-effects-1793095900039`）。さらに通常シーン切り替えを追加した同コマンドも **PASS**（`generic-effects-1793096038949`）。全8種類でスタジオ側と通常切り替えの最終画素、設定編集・再起動復元を確認。通常切り替えの先行試験はフェード中の画素を取得して失敗した。`transitioning` はスタジオモード用の通知であり通常切り替えではfalseになるため、通常側の受入は期限内に期待画素へ到達することを条件にした。通常切り替えの完了通知や中間映像・所要時間の同等性を確認したとはしない。
- `node scripts\experimental-transitions-ui.cjs --dedicated-runtime` **PASS**（`1793096088612`）、`node scripts\experimental-transitions-ui.cjs --legacy --transitions` **PASS**（`1793096280736`）。通常トランジション設定画面で同じ順序の8候補、種類別の代表設定編集・再表示、既定選択、接続の重複警告と先頭削除後の昇格、削除・保存復元を再確認。native側のみ不正durationのrollbackも検査。両版cleanupのalive／listeningPortsは空。先行する `--legacy` 単独実行（`1793096184839`）は起動・終了のみPASSで、トランジション受入には含めない。

- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --normal-main` **PASS**（`1793096413838`）。通常起動で元TreeView、単一／Ctrl複数選択、lock／表示、シーン作成・切り替え、元ソース追加画面、停止14種プロパティ、生成音ミキサー、editor、folder／group／transfer、描画設定を一連で確認し、正常終了・再起動後のscene／source復元を確認。fixture作成や一部context-menu handlerの呼出しはservice操作を含み、全操作が実クリックの試験とはしない。cleanupのalive／ports／listeningPortsは空。
- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --browser-interaction` **PASS**（`1793096587195`）。生成ローカルHTMLを用い、元Interact menuのhandler→通常子画面→mouse／wheel／keyのDOM event→libobs出力の7段階の画素一致、子画面終了と正常終了・再起動復元を確認。物理入力とdesktop上の表示は未検証。cleanupのalive／ports／listeningPortsは空。
- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --deinterlacing` **PASS**（`1793096672580`）。生成動画で通常context menuの9方式・2走査順のhandler、チェック状態、native値、再起動後の投影値を確認。実ポップアップ選択・効果の画素比較は未検証。cleanupのalive／ports／listeningPortsは空。
- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --sound-detector` **PASS**（画素差分・復元一致assert固定後の最終`1793112648150`、先行`1793112493892`）。通常メインのソース追加→通常mediaプロパティへ生成880Hz動画を登録（file欄はDOM change event）。音声検出設定子画面で選択、発声／音量0の無音／muteの信号なし／解除回復、詳細の一時停止設定、有効状態・sourceId・詳細設定の新プロセス復元と再有効化後の検出を確認。子画面メーターのcanvas一点は発声 `[2,115,52,255]`→OFF `[3,42,34,255]`→復元後発声 `[2,115,52,255]`。scene item・音量・mute操作の一部と状態観測はservice経由。実読み上げ、実入力、monitoring、OSNとの同条件比較、物理画面への提示時刻は未検証。初期試験`1793112272471`は再起動未検査、追加試験は折りたたみ詳細を開かず候補探索に失敗し、runnerを修正して成功した。製品コードは変更しない。関連 `pnpm run test:unit:app --runInBand --runTestsByPath app\services\sound-detector\sound-detector.test.ts app\services\sound-detector\sound-detector.experimental.test.ts` **PASS**（typecheck＋2 suites／44 tests）。対象ESLint、`node --check`、`git diff --check` **PASS**、最終cleanupのalive／ports／listeningPortsは空。
- 音声検出runnerを共通SourcesService／AudioService経由へ変更した先行native試験は、`SourcesService.controlMedia`がOSN入力へアクセスして失敗した。共通メディアAPI（対応判定・状態取得・再生制御・seek）へnative分岐を追加し、resource IDからplacement IDへ解決するよう修正。`pnpm run test:unit:app --runInBand --runTestsByPath app\services\sources\sources.native.test.ts app\services\sources\sources.test.ts` **PASS**（typecheck＋2 suites／34 tests）。VS Code compile taskはNode 26で成功したがengine範囲外のため、Node 24.22.1で `pnpm run compile:ci` **PASS**。共通経路の `node scripts\experimental-obs-ui-test.cjs --sound-detector` **PASS**（`1793113010155`、生成素材の検出・画素・新プロセス復元、cleanup空）。全メディア操作を追加した最終画面試験も **PASS**（`1793113523482`）。生成mediaの寸法・時間取得、再生開始後のseek、pause中の位置保持、play後の進行、stop→restartを共通サービス経由で確認。先行拡張試験では追加直後のmediaがstate 4／time 33msでseek待機に失敗し、明示restartと時間進行待ちをfixtureへ追加した。この失敗の原因や終了／停止中seekの同等性は未確定。別の先行試験では復元メーターの赤channelが1だけ異なり厳密一致assertで失敗したため、各channelの差2以内かつOFFからの緑channel差50超を条件とした（物理表示や時間応答の受入ではない）。対象ESLint **PASS**、最終cleanup空。
- `node scripts\experimental-obs-ui-test.cjs --legacy --sound-detector` は同条件比較 **未完了**。初回`1793113069420`はlegacy dispatch漏れにより起動・終了だけで終わったため、音声検出PASSとはしない。dispatch修正後は通常media追加とscene item操作まで進んだが、未ログインのコメント読み上げ設定には音声検出UIが表示されず待機timeoutで失敗。個人認証やログイン状態の偽装は行わず、OSNとの音声検出画面比較は保留する。両実行のcleanupは空。全メディア操作追加後の`1793113600937`でも同じログイン制約で音声検出UIへ未到達だが、そこまでの共通メディア操作の証跡は保存できた。
- ログイン不要の共通メディア操作を独立した `--media-controls` 入口に分離。`node scripts\experimental-obs-ui-test.cjs --legacy --media-controls` **PASS**（OSN `1793113686564`）、専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --media-controls` **PASS**（native `1793113740872`）。通常ソース追加UIの生成mediaで、同一の状態取得・再生中seek・pause中位置保持・play再開・stop→restart条件を確認。両版ともcleanup空。全メディア形式・停止中seek・中間画素や時間応答の同等性は未検証。
- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --video-settings` **PASS**（`1793096854842`）。現在の通常メイン画面からnative分岐の設定子画面を開き、Video／Audio／Output／Advancedの入力・選択、カテゴリ間のdraft保持、不正値拒否、保存失敗からの回復、新しいアプリプロセスでの復元を確認。生成動画・音源で手動／時間／サイズの録画分割、各ファイルの映像・音声streamと全デコードも確認。素材追加はservice経由であり、ソース追加UIの試験ではない。設定画面にはnative専用分岐が残り、OSN版との全項目・表示・操作の同等性や生成音の周波数／中間映像の比較は未検証。cleanupのalive／ports／listeningPortsは空。変更したrunnerの `node --check`、対象ESLint、`git diff --check` **PASS**。出力内容のassertを強化した再試験も **PASS**（`1793097292342`）。全6分割ファイルで設定解像度（320×180／1280×720）、30000/1001 FPS、44.1kHzモノラルの2音声トラック、両トラックの880Hz音と動画の動き・全デコードを確認し、cleanupも空。先行する強化試験は第2トラック無音で失敗した。fixtureのソースが第1トラックのみへルーティングされていたため、service操作でmask 3を明示し、素材切替時に前ソースをミュートした。ソースのルーティングUI受入やOSNとの比較を確認したとはしない。
- native cwdの `node test\fixed-transition.mjs build\video-sdk-runtime` **PASS**（`fixed-transition-1793096672554`）。1.2秒の生成stingerを設定duration 50ms／5000msで再生し、いずれも約1.65秒で終了・期待画素へ到達、再生中のscene追加拒否を確認。これは設定durationでなくpluginの固定時間に従うことの限定契約試験で、通常切替のOSN時間比較ではない。
- 最終同期実装で専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --behavior-compare` **PASS**（`1793095778425`）。OSN baseline（`1793091052980`）との15段階の `snapshots` を `assert.deepEqual` で照合し一致。証跡全体はbackend識別子が意図的に異なるため、比較対象は操作状態snapshotとする。cleanupのalive／ports／listeningPortsは空。

- 関連6 suites（experimental-obs、file-manager、native-audio-meter、audio.parity、Mixer、MixerVolmeter）の `pnpm run test:unit:app --runInBand --runTestsByPath` **PASS**（型検査＋220 tests）。対象ESLint、runnerの `node --check`、`git diff --check` **PASS**。
- 専用runtime指定の `node scripts\experimental-obs-ui-test.cjs --main-audio` **PASS**（`1793094727288`）。上記通常音声UIの回帰と保存・再起動を再確認し、cleanupのalive／ports／listeningPortsは空。
- `node scripts\experimental-obs-ui-test.cjs --stream-replay` **PASS**（専用runtime指定、`1793095120535`）、`node scripts\experimental-obs-ui-test.cjs --legacy --stream-replay` **PASS**（`1793095253927`）。生成動画＋880Hz音源を通常ソース追加画面から追加し、127.0.0.1だけで配信。両版4回の配信と4回のリプレイ保存、切断・再接続、接続失敗後の再試行、連続保存、新しいアプリプロセスでの再実行を確認。各出力の映像・音声stream、全デコード、生成音と動画の動きを検査。nativeの早期保存失敗→回復を確認した一方、OSNは即時保存を成功通知するため同じ失敗条件の比較とはしない。両版の残留process／待受portなし。
- 配信試験の先行実行（`1793094809339`）は初回案内、次の実行（`1793094934108`）は廃止済みExperimentalPreview待ちで停止し、配信処理に未到達。runnerの初回案内処理をnativeの各試験入口へ広げ、配信・録画は通常シェルと通常ソース追加画面へ接続した。製品の初回案内は変更しない。
- `node scripts\experimental-obs-ui-test.cjs --recording` **PASS**（専用runtime指定、`1793095577685`）、`node scripts\experimental-obs-ui-test.cjs --legacy --recording` **PASS**（`1793095656959`）。通常録画ボタンで生成動画・880Hz音を録画し、確定event順、音声と動画の動き、再開始、失敗後の回復、別プロセスでの復元を確認。受入後にnative 6 files／OSN 4 filesをFFmpegで全デコードし **PASS**。runnerにも以後の全デコードassertを追加。nativeはMKV→MP4変更、指定directory／filenameの保存・復元も確認。設定はservice経由であり、形式・保存先の設定画面操作自体の受入ではない。nativeの失敗fixtureは保存後のdirectoryを自分のsentinel fileへ置換し、録画開始時に拒否・sentinel非変更を確認。先行試験（`1793095482086`）は設定保存時のdirectory検証で拒否され、録画開始時の失敗回復には未到達だった。最終両版のcleanupはalive／ports／listeningPortsすべて空。

配信・録画試験は `NODE_ENV=test`／`NAIR_OFFLINE_TEST=1` の隔離プロファイルを使用。実入力・monitoring・個人認証・ニコニコ実連携・外部配信・配布版・長時間運転は受入対象外であり、全体完成とは扱わない。

## 優先して再現・修正する4件

| ID  | ユーザー報告                     | コードから確認したこと                                                                                                                                                                                                                                                                                                                                       | 状態・次の確認                                                                                                                                                                                                                                                                                                       |
| --- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | シーン切り替えのUIが違う         | [SceneTransitions.vue](../app/components/settings/SceneTransitions.vue)の独自フォームを撤去し、通常のModalLayout・タブ・一覧・編集画面を共用。[操作adapter](../app/services/transition-settings-operations.ts)でOSN／nativeを分離。カット／フェードの追加プロパティなしは空schemaとして返す                                                                  | **設定画面の限定受入PASS、P1全体は未完。** native／OSNでCRUD・既定・接続・閉じる、8種類の候補順、slide方向の編集・再表示、[SceneSelector](../app/components/studio/SceneSelector.vue)のHelpTip表示を確認。重複接続の追加・後続警告・先頭削除も両経路で確認。全種類の追加プロパティ・シーン一覧での切替と実映像は残る |
| P2  | ソース追加でシーン切り替えが出る | [SourceSelector](../app/components/studio/SourceSelector.vue.ts)の追加はSourcesShowcaseを開く。[SourcesShowcase](../app/components/sources/SourcesShowcase.vue.ts)はnativeSourceCatalogを使い、[source-catalog](../app/services/sources/source-catalog.ts)にはscene参照候補もある。ただしscene候補は通常版でも条件付きで表示され、これだけでは原因にならない | **報告あり、原因未確定。** 候補名の誤表示、余計な候補、誤った子画面への遷移を区別。新規／既存ソース、シーン1件／複数件、直前にトランジション設定を開いた場合を再現。画面を見ずに「scene候補が原因」と断定しない                                                                                                      |
| P3  | 音声メーターが遅すぎる           | [Mixer](../app/components/studio/Mixer.vue.ts)の300ms待機を通信込み50ms周期へ変更。[pollAudio](../app/services/experimental-obs.ts)はbusy中もmeterのみ適用し、編集・削除等の永続状態は保護。通常版[AudioService](../app/services/audio/audio.ts)のcallback経路は維持                                                                                         | **修正・生成音での限定実測PASS。** 更新間隔・短音・無音復帰・busy・IPC途絶・holdを確認。OSN同条件の生成音baselineと左右別音量は確認済み。時間挙動差、実入力・高負荷比較は残る                                                                                                                                        |
| P4  | ニコニコ関連が全部消えている     | [AppService.load](../app/services/app/app.ts)のnative初期化後早期returnを撤去。[WindowSizeService](../app/services/window-size.ts)の固定状態を撤去しログイン／番組購読を復旧。[Main](../app/components/windows/Main.vue.ts)の実UserService参照を維持                                                                                                         | **起動・状態処理の復旧と限定受入済み。** ログイン導線は表示確認。個人認証・番組・コメント・外部配信の実連携は未実施                                                                                                                                                                                                  |

音声は表示速度だけでなく、[MixerVolmeter](../app/components/studio/MixerVolmeter.vue.ts)の到着100回基準holdを5秒基準へ変更した。nativeの空sample／非active／IPC途絶時の無音表示も限定試験済み。実入力や全負荷条件で古い画面を残さない保証とは区別する。

## 2026-10-27 P1設定画面の限定受入

- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\transition-settings-operations.test.ts app\services\experimental-obs.test.ts` **PASS**（typecheck、2 suites／181 tests）。snapshot baseline不一致による古い編集の拒否、接続indexの対象不一致拒否、OSN非参照を含む。
- 変更したTS／Vueの `pnpm exec eslint` **PASS**、`pnpm run build:nair-obs` **PASS**。アプリ資産も `pnpm run compile` で更新して検証。
- `node scripts\experimental-transitions-ui.cjs` **PASS**（`1793082146077`）。隔離・生成fixtureで設定歯車→通常タブ→名前／種類／時間編集→既定→接続追加／削除→トランジション削除→終了を実操作。無効durationの状態不変、native保存内容、参照接続の削除も確認。
- `node scripts\experimental-transitions-ui.cjs --legacy --transitions` **PASS**（`1793082207282`）。通常OSN経路の同じ画面操作を回帰確認。個人設定・実配信・実マイクは使用しない。
- native cwdで `node test\generic-effects.mjs build\video-sdk-runtime` **PASS**。cut／fadeの空schema、未知transitionの拒否、slideの方向schema・描画・保存復元を確認。UI試験のruntimeは `node_modules\obs-studio-node` であり、専用runtimeとのUI比較受入までは行っていない。

同日の追加修正・受入:

- nativeの候補を通常N Airの許可種類・順序に限定し、ShuffleTransition等の余分な候補を除外。SceneSelectorのHelpTip非表示分岐も撤去。OSN追加プロパティの保存後にフォームを再取得し、表示が変更前の値へ戻る共用化時の更新漏れを修正。
- nativeの同一from/to接続拒否を撤去し、通常版と同じ先頭一致優先・後続警告に変更。不正な参照の拒否と接続schemaは維持。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\services\transition-settings-operations.test.ts app\services\experimental-obs.test.ts app\components\settings\TransitionSettings.vue.test.ts` **PASS**（typecheck、3 suites／183 tests）。変更TS／Vueのlint、`pnpm run compile`、`pnpm run build:nair-obs`も **PASS**。
- `node scripts\experimental-transitions-ui.cjs` **PASS**（`1793085421780`）、`node scripts\experimental-transitions-ui.cjs --legacy --transitions` **PASS**（`1793085489205`）。両経路の8種類の候補順・HelpTip表示、slide方向の変更と編集画面再表示、重複接続追加・後続警告・先頭削除後の警告解除を確認。終了後の残留process／待受portなし。
- native cwdで `node test\generic-effects.mjs build\video-sdk-runtime` **PASS**（`generic-effects-1793085562829`）。重複接続の保存・新process復元・先頭一致優先、非一致時の既定slide、不正な参照の保存不変を確認。cut直後のACKでは遷移終了とは限らないため、先頭優先試験は300ms後の状態を1500msのslideと区別する。

追加受入（専用runtime）:

- `node scripts\experimental-transitions-ui.cjs --dedicated-runtime` **PASS**（`1793086759391`）。全8種類の編集画面を再表示し、swipe／slide方向、カラーフェードの切替点、ワイプ画像、生成stingerパス／切替点、motion加速度の変更を確認。通常シーン一覧のクリックで生成青／赤映像の中心pixelを確認し、全8種類の設定をアプリ再起動後に復元。入力はDOMのinput／changeイベントで行い、物理キーボード入力の安定性までは判定しない。
- `node scripts\experimental-transitions-ui.cjs --legacy --transitions` **PASS**（`1793086291103`）。同じ全8種類の設定編集・再表示を通常OSNで回帰確認。
- native cwdで `node test\generic-effects.mjs build\video-sdk-runtime` **PASS**（`generic-effects-1793085977588`）。全8種類のstudio切替完了・到達映像pixel・設定の新process復元を確認。生成stingerのみ使用し、実ファイル・実音声出力は使用しない。
- 有効なワイプ画像変更が `invalid_property_option` になる不具合を修正。検証schemaも実sourceから取得し、source固有候補を表示schemaと一致させた。候補外画像の拒否と保存内容不変も確認。

- 同一runnerの通常版比較: `node scripts\experimental-transitions-ui.cjs --legacy --transitions` **PASS**（`1793089292921`）。全8種類の代表追加プロパティ変更・編集画面再表示、接続CRUDを確認。専用runtimeも `node scripts\experimental-transitions-ui.cjs --dedicated-runtime` **PASS**（`1793089403204`）で再確認。どちらも正常終了・残留process／portなし。通常版の本試験は切替途中の映像画素や再起動復元を検証しない。

残件: 全種類での通常シーン一覧切替中の映像推移、各追加プロパティの全組合せが必要。専用runtimeの代表設定・切替到達pixel・再起動復元は確認済みだが、効果曲線と全組合せの保証やP1全体の合格とは扱わない。

## 2026-10-27 P2～P4の追加確認

- P2: `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog` **PASS**（`1793087032289`）。ソース追加＋→通常SourcesShowcase→色候補→名前入力→追加→モデル反映を実操作。2シーン時のscene参照候補も確認。
- P2追加: `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog --source-after-transitions` **PASS**（`1793087758428`）、`node scripts\experimental-transitions-ui.cjs --legacy --transitions --source-dialog --source-after-transitions` **PASS**（`1793088100024`）。両版でトランジション設定画面を開閉した直後に通常ソース追加を確認。この条件でも「シーン切り替えが出る」報告は再現せず。1シーン・既存参照の追加結果は次項に記載。通常版の初回試験はnative用モデル観測を誤用して失敗したため、SourcesServiceで観測するようrunnerを修正して再実行した。
- P2・1シーン追加: `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog --single-scene --existing-source --source-after-transitions` **PASS**（`1793088353323`）、`node scripts\experimental-transitions-ui.cjs --legacy --transitions --source-dialog --single-scene --existing-source --source-after-transitions` **PASS**（`1793088594272`）。両版で1シーン時のscene候補非表示、トランジション設定画面開閉後の新規色追加、生成色の既存共有参照追加を実UI確認。通常版の空1シーンfixtureは自動プリセット導入で実機sourceが生成され安全assertに失敗した（`1793088404382`）。実入力開始の有無は未確認であり、安全比較結果には採用せず、機器情報を含み得るログ等は削除した。生成色とscene itemを事前配置して防止。再試験`1793088458189`は操作PASS後の終了待ちが滞留したため後処理の合格には採用しない。WebDriver session解放待ちを5秒に制限し、最終再試験でexit code 0・残留process／portなしを確認。初期runnerの1シーン画面待機と既存色選択の誤りも修正した。報告全条件の再現／解決とは扱わない。2シーンでの既存色共有参照も `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog --existing-source --source-after-transitions` **PASS**（`1793088768362`）、`node scripts\experimental-transitions-ui.cjs --legacy --transitions --source-dialog --existing-source --source-after-transitions` **PASS**（`1793088820393`）。
- P3: pollingを通信込み50ms周期・single flightへ変更。busy中はmeterのみを適用し永続設定を保護。peak holdを到着回数から5秒へ、IPC途絶時は500msで無音表示へ変更。`node native\n-air-obs\test\audio-meter-contract.mjs native\n-air-obs\build\video-sdk-runtime` と `node .local\nair-obs\p3-meter\validate-ui.cjs` **PASS**。生成トーン・隔離profileでUI描画更新中央値52.1ms／P95 69.5ms、180ms短音57.6ms、無音37.2ms、停止27.3ms、IPC停止時539.4msで無音表示。約952msのbusy編集中も17samples、永続設定不変、5秒hold消去・復旧を確認。証跡 `p3-meter\1793087182682`。OSN同条件baseline・実入力との比較は残る。
- P3・同条件baseline: `node scripts\experimental-transitions-ui.cjs --legacy --meter-baseline` **PASS**（`1793089110831`）、`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline` **PASS**（`1793089176644`）。同じ生成440Hz／48kHz／2ch WAVをffmpeg_sourceとして使用し、monitoring off・実機不使用。通常版／nativeのsample間隔中央値50.9／51.7ms、P95 51.6／66.3ms、最大52.0／67.8ms。mute／unmute操作から描画関数まで通常版256.3～282.1／98.2～100.5ms、native40.8～46.7／27.2～61.7ms。要求180ms短音は実操作間隔181.8～182.6／187.4～193.6msで、両版3/3検出。短音のsignal到達52.8～59.4／21.0～40.2ms、mute後無音285.9～334.7／39.4～57.3ms、5秒hold消去を確認。nativeでは間隔P95の増加とmute時の時間挙動差が残るため、完全な時間的同等性の合格とはしない。双方とも今回修正後の共通MixerVolmeterを使用し、未変更リリース版との比較ではない。renderer内のsample／描画関数の時刻であり、音声入力時刻や画素の実表示時刻は測定しない。高負荷・長時間・実入力は残る。
- P3・左右別音量: `node scripts\experimental-transitions-ui.cjs --legacy --meter-baseline --meter-stereo` **PASS**（`1793089677477`）、`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline --meter-stereo` **PASS**（`1793089743357`）。生成440Hz／880Hz、左右20dB差の48kHz／2ch WAVで、sample差の中央値19.984／19.992dB、2チャンネルの異なる値が描画関数へ到達することを確認。sample間隔中央値50.8／52.1ms、P95 51.4／66.9ms。要求180ms短音は両版3/3検出、5秒hold消去、monitoring off、正常終了・残留process／portなし。この試験だけでは実画素の左右表示や実入力・高負荷の受入ではない。追加の同コマンド再試験も通常版 **PASS**（`1793089895972`）／専用runtime **PASS**（`1793089961575`）。左右レベル境界の中間x=236でcanvasを読み、左RGBA `[2,115,52,255]`／右背景 `[3,42,34,255]` が両版で一致することを確認。正常終了・残留process／portなし。canvas backing storeの一点比較であり、画面への実提示時刻は測定しない。
- P3・連続編集負荷: `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline --meter-stereo --meter-stress` **限定PASS**（`1793091946896`）、`node scripts\experimental-transitions-ui.cjs --legacy --meter-baseline --meter-stereo --meter-stress` **限定PASS**（`1793092133834`）。左右20dB差・振幅変調の生成音をmonitoring offで再生し、生成色の位置を約50ms毎に2分間変更、終了後に元transformへ復元。native／OSNで2109／2264回の編集、2124／2362 samples、1413／1426回の描画関数呼出し。負荷区間sample間隔の中央値55.8／50.8ms、P95 67.1／51.8ms、P99 70.7／52.9ms、最大192.4／57.3ms。nativeのみ100ms超7回（150ms超5回）があり、応答性同等の合格ではない。両版3/3の180ms要求短音と5秒hold消去は確認、残留process／待受portなし。初回はWebDriverの通信期限で失敗し240秒へ延長。一定音の先行試験は描画キャッシュにより負荷中draws=0だったため変調音へ変更。音声専用sourceの位置変更はnativeで`invalid_native_scene_item_transform`となったため、視覚編集の対象を生成色へそろえて両版を再試験した。2分間のservice経由の限定負荷であり、実ポインター操作・実提示時刻・長時間／高負荷全面受入とはしない。
- P3・renderer遅延の切り分け: 上記native負荷コマンドへpoll所要時間・20msタイマー・モデル同期所要時間を採取する計測を追加し **限定PASS**（`1793092408733`／`1793092670315`）。後者のpoll P50／P95／最大は3.6／15.1／156.1ms、モデル同期は1.1／2.0／5.9ms、タイマー最大172.1ms、sample最大225.5ms。大きなsample間隔にrendererタイマー停止も伴うため、通信だけを原因とは断定しない。追加の `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline --meter-stereo --meter-stress --meter-gc-trace` は **限定PASS**（`1793092872208`）、タイマー最大157.5ms、sample最大194.4ms。`--meter-gc-trace`は診断用JS flagと精密ヒープ計測を有効化するため通常条件の性能判定には使わない。採取されたGCログはmain processのみで、renderer GC原因の排除／確定には使えない。モデル同期最大6.3msも、同期外のVue watch・描画・GCの全コストを含む値ではない。これら3試験は残留process／待受portなし。原因と改善は未確定。
- P3・部分モデル同期への修正: 修正前のCPU採取付き同負荷試験は **限定PASS**（`1793093090510`）、sample最大200.2ms／20msタイマー最大178ms。45秒renderer CPU samplingでVueのdeep watch `traverse`自己時間合計約4164ms、GC約571ms、連続GC sample区間最大133.5msを観測。sampling結果であり、厳密なGCイベントとsample遅延の時刻照合や単一原因の確定ではない。ownerModel全体のdeep watch／全量コピーを項目単位の部分同期へ変更し、メーターのみmicrotaskでまとめる。操作状態は子画面RPCの同期mutation採取を維持するため `flush: 'sync'` とする。全項目を非同期でまとめた先行版はmainのbusy解除が子画面に反映されずトランジション追加で失敗したため不採用（`1793093650468`ほか）。修正版は `pnpm run test:unit:app --runInBand --runTestsByPath app\services\experimental-obs.test.ts` **PASS**（typecheck／182 tests）、対象ESLintと `pnpm run compile:ci` **PASS**。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime` **PASS**（`1793093934900`）で全8種類の編集・接続CRUD・再起動復元を再確認。同負荷コマンドの修正版試験は操作assert **限定PASS**（`1793094033361`）、2000 edits／1999 samples／1417 draws、sample中央値60.2ms／P95 65.5ms／最大90.5ms、タイマー最大48.4ms、PATCH_MODEL所要時間P50 0.8ms／P95 1.5ms／最大3.7ms。修正前から最大遅延の縮小を観測したが、OSNの中央値50.8ms／最大57.3msと同等ではなく、長時間・大規模sceneの性能受入も未完了。初期部分同期版の数値（`1793093385093`）は子画面回帰を含むため最終版の受入根拠に使わない。
- P3・poll周期の累積ずれを補正: 毎回の実開始時刻ではなく次回期限を50msずつ進め、rendererタイマー遅延が周期に蓄積しないよう修正。IPCが期限を超えると現在時刻へ戻し、single flightとunmount後の停止を維持。`pnpm run test:unit:app --runInBand --runTestsByPath app\components\studio\Mixer.vue.test.ts` **PASS**（typecheck／7 tests）、対象ESLintと `pnpm run compile:ci` **PASS**。同じassetsの2分間生成音・連続編集負荷はnative **限定PASS**（`1793094301405`）、OSN **限定PASS**（`1793094489914`）。native／OSNのsamples 2400／2360、中央値53.7／50.8ms、P95 65.9／51.9ms、最大100.6／61.4ms、タイマー最大46.5／21.8ms。nativeは前版の1999 samplesから周期の累積ずれが減ったが、最大間隔まで一律に改善したわけではなく、OSNとの時間的同等性は未達。両版で短音3/3、5秒hold消去、monitoring offと正常終了を確認。`1793094033361`／`1793093934900`は残留process／待受portなしを確認済み。
- P3・同値モデル更新を抑制（10月28日）: `audio`／`media`／`sourceAudio`／`sourceStatus`が前回と同値なら参照を維持し、不要なdeep watch・モデル同期を避ける。変化した値は従来どおり反映し、`audioSamples`は毎回更新する。IPC要求別の所要時間計測をrunnerへ追加。同負荷コマンドの修正前 **限定PASS**（`1793150189344`）、IPC計測追加後・製品修正前 **限定PASS**（`1793150434881`）、修正後 **限定PASS**（`1793150701966`）。計測付き前後でpoll P50／P95は6.2／10.7ms→2.4／7.2ms、20msタイマーP95／最大は28.5／45.7ms→25.4／41.8ms。ただしsample間隔中央値／P95／最大は53.7／64.8／93.1ms→55.1／66.0／86.0msで、間隔まで一律改善したとは言えず、時間的同等性は未達。各一回の試験であり、全改善をこの変更だけに帰属させない。修正後は2400 samples／1424 draws、短音3/3、mute／unmute・左右差・hold・monitoring offを確認。`pnpm run test:unit:app --runInBand --runTestsByPath app\services\experimental-obs.test.ts app\components\studio\Mixer.vue.test.ts` **PASS**（typecheck／190 tests）、`pnpm run compile` **PASS**。`node scripts\experimental-obs-ui-test.cjs --media-controls` **PASS**（`1793150906310`）、`--media-once-controls` **PASS**（`1793150970258`）でメディア状態・seek・終端・通常プロパティ操作・別PID復元を再確認。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime` **PASS**（`1793151048116`）で全8種類の編集・接続・復元を再確認。runnerの `node --check` **PASS**。runner全体のESLintは既存の未使用変数・書式等で **FAIL**（初回23件のうち追加計測ブロックの書式1件は修正、既存22件は対象外）。変更したservice／testの `pnpm exec eslint` と `git diff --check` **PASS**。上記試験は正常終了、cleanup証跡で残留process／待受portなしを確認。
- P3・Nodeタイマーによる周期比較（10月28日）: native pollの待機をブラウザーではなくNodeのタイマーへ変更。`pnpm run test:unit:app --runInBand --runTestsByPath app\components\studio\Mixer.vue.test.ts` **PASS**（typecheck／7 tests）、対象ESLint **PASS**。`pnpm run compile` は初回import順序で **FAIL**、ESLintで順序修正後 **PASS**。同負荷コマンドのnative初回／再測定 **限定PASS**（`1793151447620`／`1793151636872`）、OSN比較 **限定PASS**（`1793151819358`）。native再測定／OSNの負荷中sample間隔中央値50.7／50.8ms、P95 63.8／51.8ms、最大86.9／55.5ms、samples 2400／2362、draws 1423／1423。nativeのpoll開始間隔中央値は同値抑制後54.1msから2回とも50.0msへ縮小したが、audio_status要求P95は再測定で22.8msへ増えた。15ms以上のaudio_status要求392件すべてで先行sources_transform要求の処理区間と重なりを観測した（renderer側要求計測でありnative処理時間の直接計測ではない）。短音3/3・左右差・mute／unmute・hold・monitoring offを確認、全3試験のcleanupは残留process／待受portなし。時間的同等性は未達。runnerにpoll開始間隔の分布出力を追加し `node --check scripts\experimental-transitions-ui.cjs` **PASS**。
- P3・nativeの不要なdisplay再接続待ちを抑制（10月28日）: backendは各要求への返答後、次の要求を読む前にpreview thread上の再接続完了を同期で待っていた。display対象を置換しない `audio_status`／`performance`／`sources_transform` はこの再接続を省略する。保存の順序・原子性は変更しない。`pnpm run build:nair-obs` **PASS**、同負荷コマンド **限定PASS**（`1793152116908`）。sample中央値50.4ms／P95 63.8ms／最大82.0ms、2400 samples／1997 edits／1423 draws、audio_status要求P95 15.6ms、poll P95 17.8ms。直前試験から要求待ちの縮小は観測したがsample P95は変わらず、時間的同等性は未達。15ms以上の音声要求139件のうち138件で先行transform要求との重なりを観測。短音3/3・左右差・mute／unmute・hold・monitoring off・正常終了とcleanup空を確認。描画契約試験に、transform後の画面移動・復帰と音声／性能poll後も描画が続く検証を追加。`node test\display-contract.mjs build\video-sdk-runtime`（cwd: `native\n-air-obs`）は初回、移動後背景の期待値を黒にしたテストで **FAIL**。既存の指定背景色 `[31,34,45]` に期待値を修正後 **PASS**（`display-contract-1793152319485`）。製品の描画コードや背景色は変更していない。
- P3・同期スナップショットの深い監視を削減（10月28日）: CPU診断では同期コピーを適用する際のVue深走査が大きな負荷を占めた。共通Vuexのstrict検査や制御同期を無効化せず、専用サービスの `SYNC_MODEL`／`PATCH_MODEL` 内で複製済みオブジェクトを `markRaw` にする。所有側モデルは引き続きreactive、同期先はtop-level置換で通知する。IPC復元時にも同じmutationで適用する。strictモード・nested consumer通知・旧snapshot非変更・IPC相当の複製復元を追加検証し、`pnpm run test:unit:app --runInBand app\services\experimental-obs.test.ts app\components\studio\Mixer.vue.test.ts` **PASS**（typecheck／2 suites／191 tests）、`pnpm run compile` **PASS**。修正前再測定は **限定PASS**（`1793152387587`、CPU採取付き、sample P95 63.4ms／最大120.4ms）。修正後の同生成音・2分編集負荷コマンドは **限定PASS**（`1793152600880`、1960 edits／2401 samples／1421 draws、sample中央値50.1ms／P95 60.9ms／最大77.7ms、poll開始P95 55.3ms、audio_status要求P95 14.3ms）。短音3/3・左右約20dB差・mute／unmute・hold・monitoring off・cleanup空を確認。改善傾向はあるが修正前はCPU採取付きであり厳密な効果量は断定しない。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --transitions` **PASS**（`1793152791888`、生成8種類の実UI CRUD／default／connections／rollback／再起動復元、子画面の制御同期を含む、cleanup空）。対象サービス／テストのESLint **PASS**。CPU採取なしの再測定も **限定PASS**（`1793152886591`、1951 edits／2400 samples／1418 draws、sample中央値49.9ms／P95 61.1ms／最大76.5ms、poll開始P95 54.2ms、audio_status要求P95 12.7ms、短音3/3・mute／unmute・左右差・monitoring off・cleanup空）。OSNの既存P95 51.8msには未達。実機・長時間・時間的同等性の受入は未完了。
- P3・プレビュー要求の到着時起床: nativeのプレビュー専用threadの固定5ms sleepを、要求queueの条件変数通知で中断できるwaitへ変更。要求の同期完了・FIFO・Win32 message処理・無要求時の5ms timeoutによる定期巡回は維持し、shutdownでも停止通知を送る。描画更新や保存を省略せず、N Air共通コードは変更しない。`pnpm run build:nair-obs` **PASS**、`node native\n-air-obs\test\display-contract.mjs native\n-air-obs\build\video-sdk-runtime` **PASS**（`display-contract-1793153384693`、変更前から存在する描画・validation・寿命契約）。同契約に32件の連続要求・idle後の再作成・displayを保持したshutdownを追加し、同コマンド **PASS**（`display-contract-1793153566635`）。`node scripts\experimental-transitions-ui.cjs --dedicated-runtime --meter-baseline --meter-stereo --meter-stress` **限定PASS**（`1793153408034`、1961 edits／2400 samples／1423 draws、sample中央値50.0ms／P95 61.2ms／最大75.1ms、poll開始P95 56.6ms、display_update中央値2.3ms／P95 13.9ms、audio_status P95 11.8ms、短音3/3・左右約20dB差・mute／unmute・hold・monitoring off・cleanup空）。直前の固定sleep版ではdisplay_update中央値6.8msだったが、メーターsampleのP95は61.6msから61.2msに留まる。到着待ちの改善が性能同等性を意味するとは扱わず、OSNのP95 51.8msには未達。再測定（`1793153577377`）は実行セッションの中断でsummary／cleanupが生成されず、結果なしとして除外する。中断後に試験runner・対象portの残留がないことを別途確認した。新規profileで同コマンドを再実行し **限定PASS**（`1793154072742`、1995 edits／2400 samples／1419 draws、sample中央値51.1ms／P95 63.6ms／最大86.4ms、poll開始P95 59.7ms、display_update中央値3.2ms／P95 18.9ms、audio_status P95 19.4ms、短音3/3・左右約20dB差・mute／unmute・hold・monitoring off・cleanup空）。プレビュー要求中央値は固定sleep版より小さいが、再測定ではsample P95が悪化したため、メーター周期の一貫した改善は実証できていない。追加のサイズ変更・非表示中のframe停止と再表示・全面遮蔽中のframe停止と遮蔽解除を同描画契約へ追加し、ビルド済みの到着時起床版で同コマンド **PASS**（`display-contract-1793154362901`）。同値resize／enableの抑制案はVS Code CMake Toolsの構成失敗（diagnosticsなし）でビルド検証できなかったためコードを取り戻し、不採用とした。追加テストを同値抑制案の検証結果とは扱わない。
- 元ソース集約・メーター周期: `Mixer` 内の周期計算・Node timer・例外処理・single flightの逐次実行・停止処理を `services/audio/native-audio-polling.ts` へ移した。コンポーネントには開始／停止の接続のみ残し、既定OSN経路のpollingは引き続き開始しない。`pnpm run test:unit:app --runInBand app\services\audio\native-audio-polling.test.ts app\components\studio\Mixer.vue.test.ts app\services\experimental-obs.test.ts` **PASS**（typecheck／3 suites／194 tests）。pending reply中の停止・繰り返し停止・同期例外後の復旧・新lifecycle開始を専用ヘルパーのテストでも確認。対象4ファイルのESLintと `pnpm run compile` **PASS**。集約後の同生成音・2分編集負荷コマンドも **限定PASS**（`1793153142248`、1955 edits／2400 samples／1423 draws、sample中央値50.1ms／P95 61.6ms／最大72.6ms、poll開始P95 54.4ms、短音3/3・左右約20dB差・mute／unmute・hold・monitoring off・cleanup空）。周期挙動は集約前の再測定に近いが、OSN同等の受入ではない。これは集約の一部分であり、元N Air側に残る全backend分岐の整理完了を意味しない。
- P4: native初期化後の早期returnを撤去し、ユーザー／番組・patch notes・情報・API・protocol初期化を共用。WindowSizeServiceの未ログイン／閉パネル固定を撤去し購読を復旧。初回onboardingはOSN importのみskip。`pnpm run compile` **PASS**、専用runtime UI試験で初回ログイン導線を確認。個人認証・番組・コメント・外部配信は未実施。

表中のP3／P4の旧コード説明は修正前の原因記録。現在は修正・限定受入済みであり、全面受入済みではない。

## 追加報告: ボイスチェンジャーを登録できない（P5）

2026-10-16、ユーザーから報告。**pluginとして認識され、ソース選択の候補には表示されるが、追加できない。** ボイスチェンジャーは音声フィルターではなく`nair-rtvc-source`（[表示名](../app/i18n/ja-JP/source-props.json)）である。10月27日に追加時の `properties_unavailable` を実画面再現し修正した。停止追加・専用設定画面は限定受入PASS、実変換と通常OSN比較は未完了。

- 公開OSN base archiveにはroot postinstallで追加するRTVC／oneMKL／substreamが含まれなかった。専用runtime生成に公開Releaseの固定asset取得・SHA256検証・配置を追加。これは以前の候補表示報告とは別の構築上の欠落。`pnpm run build:nair-obs:runtime` **PASS**。
- plugin 1.0.5のproperty factoryはinstanceなしだとnullを返す。安全なprivate metadata instanceを作り、device=-1とplugin既定latencyを渡すことで初期Updateのcapture開始を避ける。選択中のsettingsはinstanceへupdateせずschemaの評価にだけ使用。タグ1.0.5のcreate／Init／Update経路を確認。
- `pnpm run build:nair-obs`、native cwdの `build\nair-public-properties-test.exe build\video-sdk-runtime` **PASS**。合成RTVC factoryでdevice=-1・既定latency・選択settings非適用・probe参照解放を検証。
- native cwdの `node test\rtvc-properties-contract.mjs build\video-sdk-runtime` **PASS**。実pluginで停止追加、schema反復取得、gain／voice編集、候補外拒否と保存不変、再起動復元、削除を確認。実capture／monitoringは開始しない。
- `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog --rtvc` **PASS**（`1793087494821`）。main／child両方で試験用停止指定を適用し、通常ソース候補→新規追加→通常RTVCプリセット画面と初期化後の停止状態を確認。通常追加の実行指定自体は変更していない。
- `node scripts\experimental-transitions-ui.cjs --dedicated-runtime --source-dialog --rtvc --rtvc-edit` **PASS**（`1793088012372`）。停止状態を維持したまま実UIでプリセット変更→完了→設定画面再表示→別プリセット変更→キャンセル復元を確認。機器選択・音声プレビューは操作しない。初回runnerは子windowの再利用を除外し、次のrunnerは設定値を誤ったモデルfieldから読んで失敗した。いずれも製品不具合とは扱わず、観測を修正して再実行した。
- runtime再生成後の `node test\rtvc-properties-contract.mjs build\video-sdk-runtime` とrootの `pnpm run test:nair-obs` **PASS**。変更に関連する10 suites／388 tests／12 snapshots、`pnpm run typecheck`、変更TS／Vueの `pnpm exec eslint` も **PASS**。
- その前のUI試験ではchild側wrapperだけではmain RPCへ停止指定が伝わらず、有効状態で追加されていた。強化した停止assertがこの問題を検出。これらの試験は実マイク不使用の証拠から除外し、停止指定修正後の結果のみを採用する。個人機器名／IDを証跡へ残さない。

[ソースカタログ](../app/services/sources/source-catalog.ts)はnativeに`nair-rtvc-source`が登録されている場合だけ候補に入れる。[SourcesShowcase](../app/components/sources/SourcesShowcase.vue.ts)には同一シーン上1件の条件があり、[AddSource](../app/components/sources/AddSource.vue.ts)には既存RTVCソースがある場合に新規追加を抑止する条件がある。ユーザーの追加説明により候補表示は確認済み。報告時の原因をplugin未登録とは扱わない。今回再現した追加失敗は、停止source設定検証時のinstanceなしproperty取得が原因。停止追加・モデル反映・通常専用画面までは確認し、実変換の動作確認とは区別する。

次回は通常版と置換版で、候補表示→追加／既存参照→RtvcSourceProperties→音声入力・モデル／ボイス設定→変換→ミキサー出力→保存・再起動→削除・資源解放を比較する。backendの登録種別、pluginのロード・依存DLL／モデル配置、追加時のエラー、設定保存の各境界を追う。複数シーン／既存参照／新規追加制限も通常版と照合し、製品上の制限を勝手に緩和しない。実マイク入力や変換音声の発音は事前確認し、個人音声や機器情報を証跡に残さない。

**N Air固有機能として必須ゲートに追加する。** NDI、N Voiceキャラクター、自動文字起こし、リプレイなども「候補・フォームがある」だけで接続完了にしない。

## 2026-10-27 公開取得からのクリーン構築再検証

N Airのnode_modulesを含まない別directoryへnativeソースだけをコピーし、外部SDK／base runtime／Visual Studio指定を除去して `scripts\setup.ps1` **PASS**。公開asset取得・ハッシュ検証から追加RTVC／oneMKL／substreamを含むruntime、SDK、backend全ターゲットを生成した。同じPCの導入済みnativeツールを使った試験であり、新規PCの環境導入や配布版の受入ではない。

コピー先cwdで `scripts\smoke.ps1` **PASS**、`node test\rtvc-properties-contract.mjs <生成runtimeの絶対パス>` **PASS**、`node test\performance-lifecycle-contract.mjs build\video-sdk-runtime` **PASS**。生成映像、停止RTVC編集・復元・削除、2プロセスの映像設定変更・短時間ローカル録画・終了・再起動を確認。後者の証跡は `clean-setup-1793089500\build\performance-lifecycle-contract-1793089821748`。runtimeをPATHへ追加した `build\nair-public-properties-test.exe <生成runtimeの絶対パス>` も **PASS**。

最初の後続smoke呼出しはexe引数欠落で失敗し、次の直接呼出しは相対runtime指定でencoderを発見できなかった。標準入口はruntimeを絶対パスへ解決して成功したため、これらをsetup失敗とは扱わない。C++契約exeの初回直接呼出しもruntime DLL探索用PATH不足で起動に失敗し、PATH指定後に成功した。引数・起動環境の誤りを隠さず、製品不具合や全体完成の根拠と混同しない。直接smoke入口でもexe／runtime引数を絶対パスへ解決するよう修正し、現native cwdの `node test\smoke.mjs build\nair-obs-backend.exe build\video-sdk-runtime` **PASS**。

コピー先cwdの `node test\recording-contract.mjs build\video-sdk-runtime` **PASS**（`recording-contract-1793090019793`）。生成色のローカル録画で失敗後の再試行、既存file非上書き、重複開始拒否、停止／shutdown時の確定event順、H.264 stream検出とFFmpeg全fileデコードを確認。実音声・外部配信・配布版は使用しない。

## 既存の検証が見逃した理由

- 同じコンポーネント名・data-test属性があるだけでは、レイアウト・候補・操作・画面遷移が同じとは言えない。
- 同一操作比較の15段階snapshotは状態比較。一部操作をservice経由で行い、全画面・全候補・全マウス操作を比較していない。
- [main-studio-audio-ui.cjs](../scripts/main-studio-audio-ui.cjs)は最大20秒の収束待機とメーターの非ゼロ画素を確認する。300ms刻みでもPASSになり、応答性の試験ではない。生成メディアの準備はservice APIで行う。
- [experimental-obs-ui-test.cjs](../scripts/experimental-obs-ui-test.cjs)は通常main以外でNAIR_OFFLINE_TESTを設定する。未設定の通常main試験であってもニコニコへの実ログイン・番組・コメント受入にはならない。
- 生成色・停止入力・mock transportは機能境界の回帰試験として有用だが、通常プロファイル・実入力・ネットワーク連携の代替にはならない。
- ドラッグのACKモデル到達時間、音声API応答、最終状態の一致を、実映像／メーターの表示遅延と呼ばない。
- native側の簡易画面や迂回処理を正とした試験だけを増やすと、仕様差を固定してしまう。

## 今後の検証手順

### 1. 比較条件と記録をそろえる

- 通常OSN版を基準とし、同じappコミット・ビルド・画面サイズ・DPI・言語・テーマ・同等の初期データで両版を比較。両版の起動環境を記録する。
- 通常版は`pnpm start`、置換版は`pnpm start:nair-obs`。NAIR_CACHE_DIRは版ごとに別の検証用rootを指定する。nair-clientをroot指定に含めない。必要なら`pnpm run compile`で最新資産を作る。
- 生成fixtureから始め、次に承認された通常設定コピーを使用。既存の個人プロファイルを削除・初期化しない。Cookiesや認証データを検証用コピーへ無断転用しない。
- 比較項目ごとに「未確認／報告あり／再現済み／修正済み・未受入／同一条件で一致」を記録。証跡にはapp/nativeコミット、正確なコマンドと結果、起動条件、実UIかservice操作か、実入力かmockかを付ける。
- スクリーンショットは生成素材・匿名fixtureを優先。機器名・ID・コメント・ログイン情報・URL・配信キー・実カメラ映像などを公開文書／コミットへ入れない。

### 2. 実UIを入口にして差分を見る

- 起動直後のメイン画面全体、サイドバー、右パネル、下部操作、シーン・ソース・ミキサーを一覧化し、通常版にある／ない要素を対照する。
- シーン設定歯車→通常タブ→編集→完了まで、ソース追加＋→全候補→選択→新規／既存→プロパティ→完了までを実クリックでたどる。子画面のcomponentName、タイトル、選択sourceType、表示候補・順序・有効状態、開閉後の状態を照合する。
- 全ソース追加候補を正常な通常版から採取して比較。scene参照とtransition種別を区別し、backendの登録種別一覧だけを正解にしない。ソース種別ごとに正しいプロパティ画面か確認する。
- スクリーンショットとDOM両方を使う。nativeプレビュー／メーターは表示画素も検査し、DOMの存在やモデル一致だけでPASSにしない。動的領域だけを明示してマスクし、画面全体を除外しない。
- service APIはfixture準備と状態観測に限定する。実UIを通していない操作は別の契約試験として報告。Electron native menuを捕捉してclick handlerを呼ぶ試験は、メニュー項目・選択状態・実popup操作の全面受入とは区別する。

### 3. 音声・映像の時間的な同等性を測る

- 決定的な音量段差・短いburst・左右別の生成音を両版で使用。通常速度で繰り返し、上昇／無音復帰／mute／unmute／ピーク保持を比較する。
- backendサンプル、renderer受信、canvas描画を別々の時点として計測。異なるプロセスの時計は同期・変換せず直接引かない。描画呼び出しと実表示も区別する。
- サンプル間隔のp50/p95/最大、入力段差から表示までのp50/p95/最大、欠落burst率、peak hold実時間、チャンネル数を記録。期待値と許容差はOSN版の同条件baselineから定義し、現nativeが通る値に合わせない。
- シーン切替・ソース追加・連続drag・プロパティ編集の最中も測る。busyによるメーター停止、操作キュー待ち、負荷下の蓄積を検出する。
- 同じ実音声入力での追加比較とmonitoring実出力は別項目。入力・出力機器の使用や発音は事前確認し、録音・配信を無断で開始しない。
- ドラッグも実ポインター→表示枠／映像を時系列比較。最終位置・ACK時間だけの合格に戻さない。

### 4. ニコニコ機能を独立した必須ゲートにする

- 未ログイン時のログイン導線、ログイン後のパネル表示、開閉・compact切替、ログアウト、再起動復元を両版で比較する。
- 番組取得・作成／選択・情報表示／更新、コメント接続・受信・投稿、読み上げ（N Voice／VOICEVOX）、N Air固有ソースとの連携を項目別に確認する。通常版で利用可能な機能一覧を基準にし、省略しない。
- 配信先設定と番組状態、配信開始／停止／再接続・終了処理の連携を照合する。まず匿名fixture／mockで契約試験、次に承認されたアカウント・テスト番組で実連携を確認する。
- 実ログイン・番組作成・コメント投稿・配信開始など外部に影響する操作は、アカウントと対象をユーザーに確認してから行う。認証情報をログ・fixtureに残さない。mock／offlineのPASSを実連携のPASSとしない。
- 初期化の早期return、OSN参照回避、WindowSizeService状態固定を棚卸しし、「backend依存だけを置換する処理」と「製品機能を停止する暫定処理」を分離する。早期returnの単純削除で未起動OSNへアクセスしないよう、依存を追って修正する。

### 5. 再起動・実機・継続操作まで広げる

- 共有参照、独立複製、グループ／入れ子、複数コレクション、各ソースの動的設定・フィルター・ホットキーを同じUI操作で比較し、正常終了・再起動後も照合する。
- 実機接続／切断・既定デバイス変更・設定候補更新、音声・プレビュー同時負荷、長時間運転を別の受入項目にする。実行時間と条件を報告する。
- 開発起動の合格と配布／インストール版の合格を分離する。native runtime・plugin・保存先・終了処理を配布版でも確認する。

## 安定化後の構築方針: OSN依存の解消と本家OBSへの移行

以下は2026-10-19にユーザーと確認した将来方針の履歴であり、現行の供給元・構築手順ではない。旧portable／mux SDK／本家全ソース構築経路は廃止済みで、現行bridgeは公式prebuilt OBS 30.2.3のみを使用する。当時の方針は、**まず当時の構成で、N Airの全機能が正しく安定して動く状態を確立し、本家への移行や不要機能の削減を同等化修正と同時に進めない**というものだった。実UI・応答性・実入力・ニコニコ連携・保存復元・配布版の各ゲートを満たすまではOSN配布物をruntimeの取得元として利用することを許容し、起動・smoke成功だけを移行開始の根拠にしないとした。

### 目標と対象範囲

- 目標はOSNの全機能を再現する互換実装ではなく、N Airに必要な機能を持つ専用backendとする。
- 本家OBSのソースと依存物をバージョン固定で取得し、**本家ソースへN Air用パッチを当てずにビルド**する。必要なruntimeとSDKを構成し、OSN公開archiveおよびStreamlabs派生ソースへの依存を解消する。
- 必要なAPI・挙動の差は、n-air-obsの制御・互換処理または独自プラグインで吸収する。RTVC・サブストリーム等のN Air独自プラグインや、NDI・Spout等の外部プラグインは別途管理し、OSNを残す理由と混同しない。
- 本家の公開APIだけでは維持できない必須動作が判明した場合は、制約と代替設計を示して判断する。本家へのパッチ適用やN Airの機能削減へ無断で方針変更しない。無改造で全機能を維持できることは、現時点では未実証。

### OSN都合の制御を整理する基準

- Streamlabs側に差分があることや、N Airから拡張APIを呼んでいることだけで、移植必須と判断しない。OSNの仕様に合わせるためだけの初期設定・制御と、利用者が必要とする製品動作を分離する。
- N Airで使わない機能は移植しない。本家の通常APIで同じ動作になる制御は置き換え、必要な独自処理だけをn-air-obsに残す。
- 現状の映像設定は横画面1つで、配信／録画のソース表示は両方trueとしている。複数canvas・配信／録画別表示の拡張API呼び出しは、独自機能の再実装ではなく、不要な依存を外せるか確認する候補とする。削除可否はプレビュー・シーン復元・録画／配信の実動作で検証する。
- メディア情報取得・キャッシュ、カスタムフォント、映像変換、出力処理等も、現状の実装方式ではなくN Airに必要な動作を基準に代替を検討する。

### 将来の実施順と受入

1. 現構成の同等化と安定化を完了し、再現可能な機能別baselineを保存する。
2. OSN都合の制御・派生APIへの依存を棚卸しし、不要／本家APIで代替／独自実装が必要／未確認に分類する。挙動を変えない整理から段階的に実施する。
3. 別の検証構成で本家の無改造ビルドからruntime・SDKを用意し、backendと必要なプラグインを対応SDKでビルドする。ABI差があるため、既存DLLへの単純な差し替えを移行と扱わない。
4. 同等化時と同じ機能別ゲートで比較し、プラグインのロード・依存DLL・補助exe・データ・配布物も確認する。未実施・残存差を明記し、機能退行があれば既定構成を切り替えない。

### 本家33.0.1の並列検証構成（当時の実装・検証履歴、廃止済み）

- 当時はStreamlabs版をメインとし、旧`native:setup`とportable構成を保持していた。本家検証用の旧`native:setup:upstream`は別の入力・ビルド先を準備し、成功したsetupだけが選択情報を保存して、`native:compile` / `native:start` / `native:test` がその選択を共通に利用する構成だった。これらの旧供給経路は廃止済みで、現行`native:setup`は公式prebuilt OBS 30.2.3を選択する。
- 本家の取得・入力検証とbackendのAPI適合は実装中。2026-11-02、本家のconfigure・native全ビルド・公式runtimeのinstallとファイル検証が成功。libobs data配置、safe loaderのDLL検索、frontend専用の`frontend-tools`による初期化クラッシュを修正済み。32bit helperの共有build先への並列書込みも依存順で直列化した。CMake Tools経由の`runtime-layout` / `upstream-adapter` / `transport` / `audio-facade-libobs`が成功。`settings-libobs`は4件中3件成功し、残りと`video-facade-libobs`は追加canvas未対応で失敗。`source-libobs`は試験素材生成用の`ffmpeg.exe`欠落で失敗し、合格とは扱わない。
- rendererのruntime検証に本家配置・固定identityとDLL/helper hashの検証を追加し、従来forkの検証を保持。`pnpm run test:unit:app --runInBand app\obs\runtime-owner.test.ts`（typecheck含む）は8件成功、対象ESLintとWebpack compileも成功。分離プロファイルで実アプリのmain／onboardingと本家backend起動まで進んだ。最初の起動で不足したプレビュー用font/overflow PNGは固定OSN sourceから資産だけを検証取得し、ライセンスとともにinstallへ組み込んだ。再ビルドと`preview-resources`回帰は成功し、再起動ではDisplay生成時のエラーが消え、N Airウィンドウと本家backendの応答を確認した。実際の素材を使ったプレビュー表示・録画／配信・終了・配布版の受入は未完了で、移行完了ではない。
- 本家adapterでは追加canvas、配信／録画別の表示、silent scene preview、キャッシュ、カスタムフォント、replay開始／保存に未対応のガードがある。必須動作は独自adapter／pluginで補う必要があり、機能削減の承認や受入済みとは扱わない。
- 当時の変更を適用した旧Streamlabs portable構成でCMake Tools全ビルドと`video-facade-libobs` / `settings-libobs` / `substream-libobs` / `outputs-transition-libobs` が成功した。これは廃止済み構成の履歴であり、現行公式prebuilt構成の受入結果ではない。FPS保存試験は最初に失敗し、その後の再実行では成功したが、最初の原因は未確定。保存失敗時に成功を返さない修正を追加した。一時的な保存失敗そのものの解消とは扱わない。

## 修正時の試験の積み上げ

1. 4件の最小再現を先に確立し、OSNの正しいUI／出力を期待値にした失敗する回帰試験を追加する。
2. 対象の単体試験は`pnpm run test:unit:app --runInBand --runTestsByPath <対象test>`（typecheckを含む）で実施し、関連lintを実施する。
3. 既存UI受入（`--normal-main`、`--main-audio`、両版`--behavior-compare`等）を回帰として実行する。ただしそれらだけで今回の4件を合格にしない。
4. 同じ実UI手順・見た目・応答の新しい両版比較を実施する。現runnerの`--legacy`がすべてのnative試験モードで使えると仮定せず、必要な共通シナリオを追加する。
5. 実連携・実機・配布版で未実施なら「未実施」と残す。過去のPASSを現修正コミットのPASSに流用しない。

## 2026-10-28 再出発前の事前調査状況

承認済み基点 `169ac0e520716b53dabd89c182eddf0a78645583` から、既存N Airの変更を接続境界へ集約して再出発するための調査。現時点では本実装・ブランチ切替は行っていない。以前の実験の限定PASSは、この再出発案の受入済み証拠には数えない。

- 方針: 既存N Air → OSN互換JS facade → 同期通信addon → 別processのnative/libobs。UI・サービス・保存形式は極力維持し、まず固定したStreamlabs派生libobsを利用する。本家OBS移行は同時に行わない。
- 通信: Electron rendererで同期応答、callback内の同期getter、backend死亡、期限超過、再接続等の限定試験を実施。原理上の阻害要因は未発見。ただし製品実装と全機能の成立を保証するものではない。
- plugin: 27件を分類（ロード22、環境不足3、候補欠落1、対象外1）。素材による限定試験であり、実機・配布版の互換受入ではない。
- 契約表: 282項目／734使用箇所。保存済み分類は静的契約87、payload形状34、export alias21、詳細ソース監査140、詳細反映待ち0。件数を完成率には換算しない。置換実装の受入試験は全項目未実施。
- IPC・初期化・出力・display・callback・exportの42項目に続き、残る設定API4項目（カテゴリ取得・設定取得・映像デバイス取得・設定保存）の証拠・受入条件を契約表へ保存した。設定取得の動的schema、型変換、保存先、service／encoder／outputへの反映時期、出力稼働中の制限、既存N Air側の呼出順まで追跡した。
- 配布物ごとの再配布条件・notice・対応ソース一覧は、製品配布前の別ゲートとして扱い、今回の技術的な成立判断・実装開始の完了条件には含めない。開発PCでDLLをロードできることと、製品に再配布できることは区別する。
- サブ配信は当初対象外だったが、後続のユーザー指定でbackend統合方式を対象へ追加した。既存のStreamSecond設定と通常OSN経路は維持する。

### backend内サブ配信の限定受入

- `native/obs-bridge/src/substream.*` が独立した `rtmp_output` / `rtmp_custom` と映像・音声encoderを所有する。`obs_get_video()` と音声mixer 0へ接続し、vertical用の既存output index 1を流用しない。backendのmodule loaderは `nair-substream.dll` を大文字小文字を区別せず除外する。
- 同期要求は `substream.enumEncoderTypes` / `start` / `stop` / `status`。列挙はexact encoder ID、開始はexact ID優先で旧 `h264` / `aac` aliasも受理する。不正引数は `invalid_argument`、運用上の開始失敗は `{error: string}`、成功は `{result: 'OK'}`。既存output/service/video/audio設定objectを渡す。
- signal状態はmutexで保護する。停止は最大45秒のforce-stop排水後にcallbackをdisconnectしてreleaseする。期限超過は所有権を保持して `output_shutdown_timeout` を返し、backend processの強制終了を要求する。`backend.destroy` はSubstreamと既存Outputsの排水に同じ45秒deadlineを渡し、45秒ずつの逐次加算を防ぐ（transportの60秒期限には残りの終了処理用marginを確保）。呼出側はstart（前回出力の排水を含む）/stopに60秒のtransport期限を必要とする。映像・音声resetやcanvas削除はpending中も拒否し、libobs終了より先にサブ配信を停止する。
- CMakeToolsの `obs_backend` ビルドと `substream-libobs` CTestで、localhost接続拒否・RTMP handshake停滞・alias/exact ID・不正要求・再試行・主配信失敗からの独立・同時録画の映像/音声・pending時reset/削除拒否・終了と新process再起動を検証した。実サーバ・実キーは使用していない。RTMP成功配信・再接続・hardware encoder・実サービス互換は未受入。
- 履歴: この検証当時のactive buildは `native/obs-bridge/build` で、旧`build-portable`への再選択・再ビルド・CTest再実行を配布前の残件としていた。旧portable binaryには自動反映されなかった。この再選択手順は廃止済み。現行は `native:setup` 成功時に選択される `obs-bridge-official`／`native/obs-bridge/build-official-30.2.3-ninja` を使用し、`native:compile` でbuildとstageを更新、`native:test` で既存buildを検証、`pnpm start` で検証済みstageから起動する。旧検証結果は現行構成の再検証を代替しない。

### 設定API・保存・runtime反映の調査結果

固定OSN 0.25.56の `obs-studio-client/source/nodeobs_settings.cpp`、`obs-studio-server/source/nodeobs_settings.cpp`・`nodeobs_configManager.cpp`・`nodeobs_service.cpp`・`osn-video.cpp` と承認済み基点の呼出側を照合した。以下はソース上の契約であり、置換実装の動作確認結果ではない。

| 対象             | 維持すべき契約・反映経路                                                                                                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 設定取得         | カテゴリ一覧は固定順の同期配列。設定は通常 `{data, type}`、subcategory／parameter／型付き候補／visible・enabled・maskedを保持する。候補はconfigと実service・encoder・outputのpropertiesから生成するため、静的なキー値キャッシュでは代替できない。未知カテゴリは `[]`、空のHotkeysは `{}` が旧実装の戻り値。                                |
| 映像デバイス     | 同期の `{description, id}[]`。WindowsのIDはFriendlyNameとDevicePathを組み合わせ、表示名と同一視しない。                                                                                                                                                                                                                                    |
| 保存形式         | `global.ini`／`basic.ini`、配信serviceのJSON、`streamEncoder.json`／`recordEncoder.json`のキー・型・defaults・移行処理を維持する。旧IPCのbinary表現は内部仕様なので置き換えられる。同期saveのJS戻り値は `undefined` で、boolやPromiseではない。旧保存経路にはディスク失敗を警告のみ／未確認とする箇所があり、ACKを永続化成功と混同しない。 |
| Simple／Advanced | Mode変更時はModeだけ保存してreturnし、取得し直したschemaで次の保存を行う。Advancedはconfig項目とplugin encoder項目を分け、encoder変更ならdefaults適用・再生成、同一ならupdateし、JSONも保存する。条件付き項目の順序を保持する。                                                                                                            |
| 稼働中の制限     | Output取得は配信・録画・replay中に無効表示。Advanced保存は配信中のstream部分、録画中のrecord部分を個別にskipするが、audio track／replay保存は別経路。UI無効表示とnative側guardは同じではない。active encoderと録画／replay共有encoderを不用意に再生成しない。                                                                              |
| 音声             | SampleRate／ChannelSetupは保存のみで、schemaも再起動が必要と明記する。startup／明示resetでconfigを読み `obs_reset_audio2` へ反映。N Air独自の音声device/source設定はnative保存前に別処理する。                                                                                                                                             |
| 映像             | 解像度・縮小方式・FPSをconfigへ保存。FPS種別変更も種別だけ先に保存する分岐がある。既存N Airのsave→store更新→`refrectLegacy`→context.video設定という順序を維持し、backend内の早期resetを追加しない。context setterは寸法整列・接続中outputの停止処理・色設定・video levelsを扱う。                                                          |
| 配信             | service保存後にnative serviceをoutputへbind。開始時にencoder・service・output設定を再反映し、bitrate／codec／rescale、再接続・遅延・network設定を適用する。開始成功は同期戻り値でなくoutput signalで判定する。                                                                                                                             |
| 録画／replay     | 開始時にoutputを作成し、保存先・形式・filename・分割・時間／容量を反映する。録画品質によるstream encoder共有、複数rendering、6音声trackのbitmask→連続output index、replay共有寿命を維持する。Custom FFmpegとlosslessは別のoutput設定経路。                                                                                                 |
| Advanced特例     | replayのrendering mode、monitoring device、AdvVideoの色設定と全context、source cache更新には保存時の副作用がある。単なるconfig書込では不足する。                                                                                                                                                                                           |

**判定: 承認済み範囲の技術的な事前調査は完了し、実装開始可。** 固定したStreamlabs派生libobsを使う構成について、実装開始を阻む未解決の原理的問題は見つかっていない。これは「全機能の置換が実証済み」「同等化が完了」という判定ではない。実機依存plugin、性能、実配信・録画、保存互換、配布版の成立は実装後の受入で確認する。配布条件の整理は製品配布前の別ゲートとする。

工程ごとの完了条件:

1. **通信・facade:** 同期戻り値・例外・export identity、callback内同期getter、期限超過／backend死亡、古いhandle・eventの遮断、複数windowでのbackend共有を確認する。
2. **native object・display:** source／scene／transition／filterの操作・寿命と実HWND描画を元版と比較する。必要pluginの欠落を機能削除で隠さない。
3. **設定・output:** schemaと保存→再取得→再起動、Mode／FPS切替、稼働中制限、配信／録画／replayの共有encoderとsignalを実出力で確認する。
4. **N Air統合:** UI・サービス・保存モデルを維持し、変更を接続境界へ集約する。既存ソース・音声・映像・ニコニコ機能をOSN版と比較する。
5. **製品受入:** 実機依存plugin・性能・終了・既存profile・packageを確認する。未実施をPASSにせず、説明できない退行が残る間は既定backendを切り替えない。

詳細契約表と成立判断はセッション成果物 `osn-preflight-acceptance.json`／`osn-preflight-feasibility.json` に保存した。282項目の一意性・734使用箇所・詳細反映待ち0・置換受入全項目未実施・両成果物の分類一致を検証済み。調査完了時点では本実装・ブランチ切替・commit・pushは行っていない。

### 再実装ブランチへの切替

2026-10-28、承認済み基点 `169ac0e520716b53dabd89c182eddf0a78645583` から `feature/nair-obs-bridge` を作成した。旧実装と調査完了記録は `feature/nair-obs-backend`（`154d8a2f4`）に保存し、新ブランチにはこの調査記録だけを引き継いだ。上記の旧native実装に関する動作記録は参考資料であり、新ブランチでの実装・受入結果ではない。既存のローカルVS Code設定変更は保持し、コミット対象から除外した。

### 新実装: 同期通信sessionの基盤

[BridgeSession](../app/obs/bridge-session.ts) と[契約テスト](../app/obs/bridge-session.test.ts)を追加した。既存の `obs-api`、UI、サービス、保存モデル、既定OSN経路は変更していない。

- request/replyをprotocol version・session・連番で照合する。戻り値は同期の型付き値で、Promiseや不正payloadは拒否する。backend操作エラーは同期例外として返し、通信失敗／期限超過／応答不整合はsessionを閉じ、暗黙retryしない。
- handleは発行session・型・解放状態を検証する。backend死亡後や別sessionのhandle、複製した偽handleを拒否する。これはfacadeのobject identityやnative参照countの実装ではない。
- eventは同期replyの後にmicrotaskで配送し、callback内の同期getterを許容する。古いsession、解除済み購読、close後の配送を遮断し、callback例外は他のcallback配送を中断しない。
- transportは注入interfaceのみ。実native addonの期限管理・IPC framing・backend共有、OSN互換facade、libobs backendはまだ未実装。テストのdisconnect／timeoutは模擬であり、実processの死亡・ハング試験ではない。内部のnull戻り値から公開APIのvoidへの変換などもfacade側で今後実装する。

検証: `pnpm run test:unit:app --runInBand app\obs\bridge-session.test.ts` **PASS**（typecheck、1 suite／31 tests）、`pnpm exec eslint app\obs\bridge-session.ts app\obs\bridge-session.test.ts` **PASS**、`git diff --check` **PASS**。この結果で282項目の置換受入statusは変更しない。

### 新実装: native transport adapter

[NativeBridgeTransport](../app/obs/native-transport.ts)を追加した。addonの `create(executable, argv, eventCallback)`／同期 `request(body, deadlineMs)`／`close()` をsession interfaceへ接続する。argvをshell commandへ連結せず、実行ファイル・引数のNULと期限値を検証する。JSON不正、backend切断、native例外は接続を閉じる。close後のeventを遮断し、addon生成中に切断通知が来た場合も返された接続を解放する。既定経路には接続していない。

`pnpm run test:unit:app --runInBand app\obs\bridge-session.test.ts app\obs\native-transport.test.ts` **PASS**（typecheck、2 suites／50 tests）。対象adapter2ファイルのESLint **PASS**。このテストはaddon mockによる検証であり、実process・native addon・libobsの受入ではない。

### 新実装: Windows同期通信addon（通信基盤の限定受入済み）

[native/obs-bridge](../native/obs-bridge/)に通信本体と実process試験を追加した。接続ごとの専用pipe・reader／writer thread・job objectを使用し、sequence／length framing、16 MiB上限、同期reply、TSFN経由event、期限超過後の接続破棄、明示closeと環境終了時cleanupを実装する。eventは件数と総byte数を制限し、overflowは切断する。CreateProcessWのargv quotingと継承handle制限を使用する。これは実装状態の記録であり、動作保証ではない。

実process試験はUnicode／NUL／大きなpayload、接続分離、Windows引数、callback内同期request、backend死亡、不正sequence／length、読み取り停止によるwrite stall、event overflow、明示close、worker環境終了を対象とする。

検証: `node --check native\\obs-bridge\\tests\\backend.cjs` と `node --check native\\obs-bridge\\tests\\transport.test.cjs` **PASS**。CMake Toolsのbuildは **FAIL（Unable to configure the project）**、診断toolには追加診断なし。ユーザー承認後にローカルCMake設定を新addonへ切り替えたが、再試行も **FAIL（No usable generator found）**。追加のdebugログで `no kit selected` を確認した。以前成功したビルドはMSVC 14.44＋Ninjaであり、同じ環境をローカルの `CMakeUserPresets.json` に保存した（commit対象外）。CMake Toolsはpresetのschema検証・展開に成功し、presetモードのdriver初期化まで進んだが、buildは `No configure preset is active for this CMake project` で停止している。ユーザーの選択完了報告後も対象projectのログには `No preset selected. Abort configure` が残っており、選択状態の反映は未確認。環境修復の承認後、CMake拡張の保存状態に当該repositoryの選択値が存在しないことを確認し、変更前の3キーをsession内へバックアップしてconfigure/build/test preset名のみを修復した。他projectの値は変更していない。保存値の保持は確認済みだが、実行中の拡張は依然preset未選択で、修復値の読み込みとbuild成功は未確認。コンパイラ不足やソースのコンパイルエラーとは判定しない。また、異常切断通知を登録する前に同期requestが終了してTSFNを解放するraceを防ぐため、停止状態と切断通知の登録を同じlock内に変更した（実行未検証）。公開Node 24.22.1 SDKのheaders／x64 node.libを作業用session directoryに取得済み。native build／CTest／Electron実行は未実施で、282契約の受入statusは変更しない。

#### 2026-10-29 環境復旧後の実行結果

上記のCMake設定失敗と「未実施」は復旧前の履歴。選択状態の修復後、VS Code再起動でpresetが反映された。MSVC 14.44＋Ninja、公開Node 24.22.1 SDKによりCMake Tools build **PASS**（`transport.cpp`／`delay_load.cpp`のcompile、`obs_bridge.node` link）。既存OSNのバイナリや試作addonはコピーしていない。

- CMake Tools CTest `transport` **PASS**。実Node backendとのUnicode／NUL／空／4 MiB・100連続要求、接続分離、argv、通知順序、callback内同期request、異常6種、明示close、callback内close、worker cleanupを検証。libobs backendではない。
- CMake Tools CTest `transport-electron` **PASS**。Electron 44.7.2のmain／renderer双方で同じaddonをロードし、Unicode／NUL／4 MiB、通知callback内同期request、通知順序、timeout後の不可逆close／切断通知1回を確認。隔離一時profileを使い、試験後に削除する。CMakeの任意cache変数 `ELECTRON_EXECUTABLE` を指定するとこの試験を登録する。
- Electron試験runnerの初回は `require.main === module` が成立せず入口が実行されなかった。`process.type === 'browser'` へ修正後にmain／rendererとも成功。製品の起動経路は変更していない。
- `pnpm run test:unit:app --runInBand app\obs\bridge-session.test.ts app\obs\native-transport.test.ts` **PASS**（typecheck、2 suites／50 tests）。

- 対象TypeScript／CJS 8ファイルの `pnpm exec eslint` **PASS**、`git diff --check`／`git diff --cached --check` **PASS**。手動試験の隔離profileも削除済み。

通信基盤の成立を確認したが、OSN互換facade・libobs操作・既存N Air統合は未実装であり、282契約の置換受入statusや既定OSN経路は変更しない。

### 新実装: Input facadeと実libobsバックエンド（限定受入）

[Source facade](../app/obs/source-facade.ts)と[別プロセスbackend](../native/obs-bridge/src/backend.cpp)を追加した。同期getter／setter、InputFactoryのcreate／fromName／types、update／save／remove／releaseを固定libobsに接続する。種別IDとbridge UIDを分離し、取得ごとのwrapper、共有native source、lookupからのreleaseも旧OSNに合わせる。syncOffsetは `{sec,nsec}`、typesは文字列配列。settings更新はlibobsのmergeを使用する。

- native registryは作成時の所有refとweak refを分離する。input remove／releaseで作成refを解放し、scene等が保持している間は同じUIDで参照可能、最後のref解放後は `invalid_reference` となる。
- libobsログはstderr、stdoutはframed reply専用。指定runtimeのplugin directoryのみロードする。`JSON_INCLUDE_DIR` はメーターsnapshotを識別するaddonのみの構築でも必須。加えて `OBS_SDK_ROOT` を指定するとbackendをbuildし、`OBS_RUNTIME_DIR`で実libobs試験を有効にする。絶対ローカルSDKパスはcommit対象外presetにのみ保存する。
- CMake Tools build **PASS**。SDK headerの匿名structについてMSVC C4201警告あり。アプリ固有のcompile errorなし。
- CMake Tools CTest `source-libobs` **PASS**。実生成color sourceのcreate／lookup／rename／settings merge／save／mute／remove／release、operation error後の継続を検証。Sceneのcreate／lookup／一覧／item追加・位置・列挙・削除、scene保持中と最後のitem削除後のinput寿命、scene release後のitem失効も限定確認。
- CMake Tools CTest `source-facade-libobs` **PASS**。[統合試験](../native/obs-bridge/tests/source-facade.test.cjs)でfacade → BridgeSession → NativeBridgeTransport → addon → 実libobsを接続。同期戻り値、別wrapperからの同source参照、設定往復、負のsyncOffset、borrowed release、古いnative参照／session終了後の拒否を確認。テスト時のTS transpileは実行用であり、型検査の代わりにはしない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\obs\bridge-session.test.ts app\obs\native-transport.test.ts app\obs\source-facade.test.ts` **PASS**（typecheck、3 suites／103 tests）。追加実libobs試験2ファイルのESLint **PASS**。

### 新実装: Scene／SceneItem facade（コア実統合受入）

[Scene facade](../app/obs/scene-facade.ts)のcreate／lookup／列挙／add／getItems、source共有、scene／item参照、位置／scale／rotation／alignment／bounds／crop／scaleFilter／blending／transformInfo、並び順、remove／releaseを実libobsへ接続した。`getItems`とitem moveはbottom-first、scene moveItemはtop-first、orderItemsはOSN同様にID配列をそのままlibobsへ渡すためenum結果は逆順となる。無効な並び順配列は変更前に拒否する。

- facade単体59 testsとtypecheck／対象ESLint **PASS**。
- CMake Tools buildとCTest全4種（transport／source-libobs／source-facade-libobs／transport-electron）**PASS**。拡張後のsource-facade-libobsも **PASS**。Scene facade経由でUnicode名、source寿命、transformInfo／crop／blending往復、各順序規則、item削除／scene解放を確認した。
- backend.destroy後に同じプロセスでpluginを再ロードするとWindows access violation（3221225477）が発生することを、addonを通さない直接framing試験でも確認。停止後のbackend.initは `restart_required` で明示拒否し、新backendプロセスで初期化する境界を定義した。破棄後の操作拒否／繰り返しdestroyを実試験で確認した。session再接続による製品側再起動処理は今後の統合対象。
- transformInfoは固定OSNが使う旧libobs get/set_infoに合わせており、MSVC C4996警告がある。新APIへ変更して意味が変わらないことは未確認。

Sceneの全契約（追加options等）、filters／properties／media／audio／display／settings／outputs／multi-windowと既存N Air統合は未完了。実capture・配信・認証情報は使っていない。既定OSN経路は変更せず、282契約全体の受入完了とは扱わない。

### 新実装: Filterと音声・映像初期化（限定実統合受入）

[Source facade](../app/obs/source-facade.ts)のFilterFactoryとfilter操作を[backend](../native/obs-bridge/src/backend.cpp)へ接続した。生成／types／名前検索／列挙／追加／明示detach／順序／settings更新を実libobsで検証した。Filter.releaseは固定OSN同様に親からdetachしない。作成所有refのみ解放しwrapper UIDを保持するため、親が保持中は参照可能、最後の保持refをdetachすると `invalid_reference` となる。removeはwrapperを無効化する。

- 音声／映像初期化前に対応Filterを生成するとlibobs内部でクラッシュし得るため、未初期化は `not_initialized` で拒否する。内部足場APIの `backend.resetAudio`／`backend.resetVideo` を追加した。公開Video互換APIの限定実統合受入は次節に記録する。
- 映像初期化の失敗はshaderの相対 `#include` のパス解決によるものだった。libobsへ登録するdata検索パスをforward slash＋末尾separatorへ正規化し、default／opaque effectsが生成できることと初期化結果0を直接診断で確認した。pluginのbinary／dataパスもlibobs内部のmodule名抽出に合わせて同じ区切りへ正規化する。Windowsの外部ファイル操作パスは変更しない。graphics_moduleには静的文字列を渡し、libobsが保存するpointerの寿命を維持する。
- 旧ローカルruntimeとSDKのobs.dll hashは一致しなかった。固定SDK `30.2.4sl41` のDLL／data／plugins／補助exeからローカルruntimeを構成し直し、CMakeの実試験cache／CTest環境がそのruntimeを参照することを確認した。絶対パス／生成runtimeはcommit対象外。SDKにないgraphics-offsets補助exeのcapture経路は未検証。
- CMake Tools build **PASS**、固定SDK runtimeでCTest全4種（transport／source-libobs／source-facade-libobs／transport-electron）**PASS**。映像設定の連続reset／不正fps拒否後の正常reset、speaker enumの未定義値拒否、映像Filterのfacade経由生成／親保持中release／detach後失効も追加実試験で **PASS**。架空device IDの音声入力と生成color sourceだけを使用し、実capture・配信・認証情報は使っていない。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\obs\bridge-session.test.ts app\obs\native-transport.test.ts app\obs\source-facade.test.ts app\obs\filter-facade.test.ts app\obs\scene-facade.test.ts` **PASS**（typecheck、5 suites／207 tests）。対象TypeScriptとnative試験CJSの `pnpm exec eslint`、`git diff --check`／`git diff --cached --check` **PASS**。

### 新実装: Videoとlegacy設定（限定実統合受入）

[Video facade](../app/obs/video-facade.ts)から[backend](../native/obs-bridge/src/backend.cpp)のcanvas生成／取得／設定／破棄／frame統計と、既存形式の `basic.ini` `[Video]` へ接続した。`Video`／`VideoFactory` alias、instance getter cache、legacy global getter、uint32変換と破棄後の再転送を固定OSNに合わせる。

- createはモニター解像度から初期値を設定し、video setterで初期化する。FPSのゼロ補正、出力幅4／高さ2への切捨て、`[AdvVideo]` のformat／colorspace／range適用を実装した。成功時だけ `[Video]` の `SdrWhiteLevel`（default 300）／`HdrNominalPeakLevel`（default 1000）をlibobsへ適用する。
- 複数canvasのFPSは独立ではない。固定libobsの `obs_init_video_mix` は補助canvasのFPSをmain canvasに揃える。初回試験の1/1期待に対する30/1はこのSDK挙動であり、主canvasの0/0→1/1を別途確認し、補助canvasはmain FPSを期待する回帰試験に修正した。
- legacyの11フィールドを既存key名で保存する。FPSCommon／FPSInt／分数の分岐、format／scale／色設定変換と未知値fallbackを固定OSNへ合わせる。旧OSNでFullもPARTIALとして取得される非対称を互換のため保持する。
- CMake Tools build **PASS**、CTest `video-facade-libobs` **PASS**。複数canvas／正規化／cache／legacy設定書込／frame統計／破棄／shutdownを実libobsで確認した。同じ設定directoryで新processを起動してlegacy全11フィールドの復元、保存済みAdvVideoの適用、sRGB／HDR／Fullの非対称、FPSCommon variants／FPSInt、未知値fallbackも追加実試験で **PASS**。
- runtime helperをbackend exe隣へCMakeで配置し、直接stderr診断でAMF／QSV helper起動警告が解消したこととD3D11初期化 **PASS**／正常終了を確認した。SDKにない `get-graphics-offsets32.exe` のcapture経路は未受入。Spout補助DLLをmoduleとして開く警告等も残る。
- 6 suites／232 testsとtypecheckの直前試験は **PASS**。対象TypeScript／native CJSの `pnpm exec eslint` **PASS**。追加試験後のCMake Tools buildと全5CTest（transport／source-libobs／source-facade-libobs／video-facade-libobs／transport-electron）、Video CJS lint、`git diff --check`／`git diff --cached --check`はすべて **PASS**。

outputsの接続停止とcanvas再設定の連動はoutputs実装時に接続する必要がある。Scene追加options／display／properties／media／transitions／audio meter／Video以外のsettings／outputs／multi-window／既存N Air統合／packageは引き続き未完了。既定OSN経路は切り替えていない。

### Audio／Scene拡張の実装中検証

- Faderのcreate／get／set／attach／detach／destroyをnative側へ接続した。attach成功時はnull応答、libobsが拒否した場合はエラーを返す。
- 実libobsの`source-libobs`で、無音時の負の無限大、source volumeとの双方向同期、detach、破棄後の参照拒否を確認した。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\obs\bridge-session.test.ts app\obs\native-transport.test.ts app\obs\source-facade.test.ts app\obs\filter-facade.test.ts app\obs\scene-facade.test.ts app\obs\video-facade.test.ts app\obs\audio-facade.test.ts`：型チェックと7スイート・275テストが成功。
- Scene追加時のtransform／canvas指定と、SceneItemのcanvas／配信表示／録画表示をnative側へ接続した。無効canvasは追加前に拒否し、canvas破棄前には全追跡itemから非所有参照を解除する。nullの公開canvas setterは固定OSNと同じく非対応。canvas未指定・破棄後のgetterは`invalid_reference`を返し、無効wrapperを生成しない。
- `source-facade-libobs`は成功。transform往復、複数sceneのcanvas再割当と破棄、無効参照時の非変更、配信／録画表示を実libobsで確認した。
- Volmeterのnativeイベント配送を接続した。専用publisherが50ms周期で最新snapshotを配信し、reply／eventは同じ出力mutexでframe単位に直列化する。音声callbackはsnapshot更新のみで、JSON生成やpipe書込みを行わない。終了時はpublisherの同期I/Oを取り消し、join後にcallbackとsource弱参照を解放する。
- `backend.init`は固定OSN同様に音声contextを初期化する。既存`basic.ini`のSampleRate／ChannelSetupを用い、既定は44100Hz／Stereo。音声Filterを未初期化エラーとする旧試験を更新し、`source-libobs`は成功した。
- 生成ステレオPCM WAVをffmpeg sourceで再生し、有限・非無音のmagnitude／peak／inputPeak、EOF後のstale silence、muteとWASAPI例外、再attach時のsnapshot初期化、callback取消／destroy／disconnectを`audio-facade-libobs`で確認した。固定OSNも300ms超のstale時はmuteを一時的に無効扱いにしてsilenceを配信するため、この挙動を維持する。空local_fileへの変更は再生停止にならないため、停止試験にはEOFを使用する。
- 更新後のCMake Tools buildは成功。Source facade fixtureのproperties依存漏れを修正後、全6CTest（Audio／Source直接／Source facade／Video／Node通信／Electron通信）はすべて成功。global設定の低遅延buffering連動も残っており、Audio全体の完了とはしない。

### Sourceプロパティの限定受入

- 同期properties取得／modified／clickedをnativeへ接続した。型別metadataとsettings値を返し、groupの再帰flatten、ColorAlphaのColor扱い、FrameRateの文字列List化を固定OSNへ合わせる。取得後にsource settingsをupdateする既存挙動も維持する。font／editable-listの一時libobs参照はRAIIで解放する。
- 実libobsの`source-libobs`／`source-facade-libobs`で、color／integer／gain float／ffmpeg path・list・bool・text／text_gdiplus font、property列挙と検索、更新後refreshと旧snapshot維持、modifiedによるvisibility切替、save、存在しないpropertyの拒否と非変更、release後の参照拒否を確認した。
- `pnpm run test:unit:app --runInBand --runTestsByPath app\obs\bridge-session.test.ts app\obs\native-transport.test.ts app\obs\source-facade.test.ts app\obs\source-properties.test.ts app\obs\filter-facade.test.ts app\obs\scene-facade.test.ts app\obs\video-facade.test.ts app\obs\audio-facade.test.ts`：typecheckと8スイート・308テスト成功。
- 実sourceでのeditable-list／frame-rate／capture、groupが存在するfixture、外部UIを起動しない成功button callbackは未受入。既存N Airのプロパティ画面・保存往復は製品統合時に検証する。Source全体や既定OSN切替の完了とはしない。

### Sourceメディア操作の限定受入

- Inputのseek／getDuration／getMediaState／play／pause／restart／stopを同期native経路へ接続した。seek setterはNumber変換後に小数を切り捨て、JSONで精度を保てるsafe integer範囲を通信前に検証する。nativeはset_time後のget_timeを返し、要求時刻そのものを返す実装にはしない。
- 生成した2秒の映像・音声MP4を用い、`source-libobs`／`source-facade-libobs`でduration、再生、一時停止、シーク後の時刻安定、停止、再開、release後の参照拒否を確認した。映像contextの初期化が必要で、シーク完了は非同期のため状態と実時刻を期限付きで待機する。非メディアsourceの操作はlibobsのno-op／0応答を維持する。
- CMake Tools build成功、全6CTest成功。`pnpm run test:unit:app --runInBand --runTestsByPath app\obs\bridge-session.test.ts app\obs\native-transport.test.ts app\obs\source-facade.test.ts app\obs\source-properties.test.ts app\obs\filter-facade.test.ts app\obs\scene-facade.test.ts app\obs\video-facade.test.ts app\obs\audio-facade.test.ts`はtypecheckと8スイート・349テスト成功。関連facade／テストとnative CJSのESLint、差分空白チェックも成功。
- native試験の一時メディア削除は、Windowsでbackend終了直後にファイルが開かれている場合に備えて再試行する。Audio試験はcleanupエラーと元の試験エラーを両方保持し、finally内throwを除去した。
- 既存N Airのメディア操作画面、Source interaction／transition、製品統合は未受入。全体完成や既定OSN切替を意味しない。

### Transitionの限定受入

- Transition factoryのtypes／create／createPrivate／fromNameと、set／start／clear／getActiveSource、共通Source属性・設定・propertiesを同期native経路へ接続した。durationは固定OSNのuint32変換を維持し、公開factoryのhotkeys引数は固定client同様に転送しない。空のactive sourceは公開facadeで`invalid_reference`とする。
- `source-libobs`／`source-facade-libobs`でcutとfadeの生成、Input／Scene／scene.sourceの切替先指定、active sourceの型別wrapper、private検索対象外、設定更新と保存、保持中のrelease、private sourceの失効、remove後のwrapper拒否を確認した。Transitionのreleaseは固定server同様にremoveを呼ばず、Inputのrelease挙動は変更しない。
- CMake Tools build成功、全6CTest成功。`pnpm run test:unit:app --runInBand --testPathPatterns=app/obs`はtypecheckと9スイート・399テスト成功。関連4ファイルのESLintと差分空白チェックも成功。最初のpnpm引数に余分な`--`を付けた試行はテスト未検出で失敗し、上記の正しい形式で再実行した。
- active sourceの選択は確認したが、fadeの実映像描画・時間経過・完了イベントは未受入。Transitionを他のTransitionに保持させるfixtureはclearと所有参照解放後も公開検索に残るため、破棄完了を断定しない。未保持private Transitionの解放・失効は確認済み。複雑interaction／load、Globalの多態wrapper、既存UI・出力・保存往復は引き続き未受入で、既定OSN経路は切り替えない。

### Globalの出力接続と共通属性の限定受入

- getOutputSource／setOutputSourceをnativeへ接続し、Input／Scene／Transitionを型別wrapperとして返す。空出力とFilter型の取得は固定client同様にundefinedとし、null／undefined指定で出力を解除する。channelは公開facadeでuint32変換し、nativeではMAX_CHANNELS以上を変更前に拒否する。Foreign／forged／removeで失効したwrapperは通信前に拒否する。
- localeの取得・更新、ソース型のoutput flags、laggedFrames／totalFramesを接続した。映像統計は映像未初期化時に明示エラーとし、libobsへ無効なcontextでアクセスしない。
- `source-facade-libobs`でInput／Scene／scene.sourceの出力往復、channel0へのTransition保持、creation reference解放後の取得、null解除、不正channelの拒否と非変更、locale往復、flagsと映像統計を確認した。追加fixtureが先に解放したFilterを参照して失敗したため、独立した生存Filterへ修正して再実行成功。
- CMake Tools build成功。初回全6CTestは成功、共通属性追加後は上記fixtureだけ失敗し、修正後のfocused CTestは成功。`pnpm run test:unit:app --runInBand --testPathPatterns=app/obs`はtypecheckと10スイート・424テスト成功。対象3ファイルのESLintも成功。nullable型のテストfixtureを修正し、import順は既存ESLint autofixで整えた。
- Global接続は実libobs受入済みだが、fadeの画素・所要時間・完了イベント、既存UI、録画／配信／保存往復は未受入。既定OSN経路は切り替えていない。

### Input interaction／load／private作成の限定受入

- Inputのload、mouse click／move／wheel、focus、key clickを同期native経路へ接続した。整数は固定clientの32bit変換を維持し、座標はlibobsのsigned表現、wheelはsigned delta、キー文字列はUTF-8で送る。nativeは範囲、不明action、不正mouse button、Input以外を呼出前に拒否する。
- private Input作成と公開Input作成時hotkeys転送を接続した。private sourceは公開名前検索に出ないことを確認した。getPublicSources／callHandler／複製等はまだ明示未対応。
- CMake Tools build成功。interaction追加後の全6CTest成功。private／hotkeys追加後は`source-facade-libobs`成功。`pnpm run test:unit:app --runInBand --testPathPatterns=app/obs/source-facade`はtypecheckと97テスト成功。対象ESLint成功。
- 初回native buildは固定SDKのkey textがmutable pointerのため失敗し、所有文字列のdataを呼出期間だけ渡す形へ修正して成功。並行作成中のDisplay／Settings test型エラーは担当側で修正後、typecheck成功。
- native fixtureは非interaction色ソースで安全な呼出と非変更を確認したもの。ブラウザソースの実入力・フォーカス・日本語キー動作は未受入であり、製品のinteraction完成とはしない。

### Settings基礎の実libobs統合受入

- General／Audio／Videoと映像デバイス列挙をbackendへ接続した。basic.ini／global.iniはbackendが所有し、画面解像度一覧と実libobsの出力稼働状態を取得metadataへ渡す。configはdefault登録のみで既存ユーザー値を上書きしない。
- `settings-libobs`でGeneralのSnapDistance、AudioのSampleRateの更新・保存・別backendプロセスでの復元、Video metadata、映像デバイス一覧の形、不正保存引数の拒否と既存値非変更、shutdown後の取得拒否を確認した。保存はconfig更新のみで、稼働中の映像／音声resetを自動で行わない。
- CMake Tools build成功、新規`settings-libobs`成功、全7CTest成功。Global fixtureも未初期化映像統計、不正channel、未知source指定時の既存出力非変更を追加して成功した。Inputのcommit hook後はtypecheckと97テスト成功。
- Stream／StreamSecond／Output／Advancedのschema・出力サービス／encoder JSON接続は引き続き実装中。Display／Outputsはnative moduleを受領した段階で、まだbackend統合・実録画・製品UI受入は完了していない。既定OSN経路は切り替えない。

## 完了判定と引き継ぎルール

- P1～P5について実UIで再現→修正→OSN比較受入まで完了し、ユーザー報告との対応を記録する。
- 元版の必須画面・候補・操作・ニコニコ機能がそろい、暫定的な機能停止や専用UIが残っていないことを確認する。
- 状態／見た目／応答性／実入力・外部連携／保存復元／配布版を別々のゲートとして管理する。承認された仕様差以外が残る場合は同等化完了と呼ばない。
- 修正していないものを、謝罪や「認識した」という説明だけで解決済みにしない。試験PASS数や操作snapshot数を完成率に換算しない。
- 今後の作業開始時はこのメモの最新ステータスを読む。旧実装ブランチの同等化記録や過去の「統合受入完了」は限定範囲の履歴であり、このブランチの全体完了を意味しない。
