# OSN 置換の設計・性能レビュー

設計レビュー基準日: 2026-11-10。以下の「現在」「未commit」や性能値は各記録時点を指します。
日付付きの実装・検証履歴であり、現在の操作手順ではありません。
現行手順は [開発者ガイド](development.md#ビルド起動検証の手順)、
最新の成功結果と残件は [検証計画](nair-obs-validation-plan.md#最新の検証結果2026-11-18) を参照してください。
性能比較・全機能同等性の受入完了を宣言するものではありません。

## 1. 目的と現在の判定

目的は **既存 N Air の機能・保存データ・操作性・性能を維持し、OSN パッケージへの依存を置き換えること**。
公式 OBS を起動できること、依存名が消えること、個別試験が通ることだけでは完了ではない。

現在は依存撤去と接続を実装した段階。ユーザーから起動・終了の大幅な遅延が報告され、
通信単体でも不要な待機を実測しているため、置換の受入は未完了とする。
性能後退を「別プロセスだから」「安全な検証だから」で正当化しない。

既存 UI・サービス・保存モデルを維持する `CLAUDE.md` の方針に沿い、
まず置換境界の問題を直す。別 UI、機能削除、サービス全体の非同期化で隠さない。

## 2. 責務を分ける

| 責務                                       | 現在の担当                         | 見直しの条件                                           |
| ------------------------------------------ | ---------------------------------- | ------------------------------------------------------ |
| UI、ニコニコ機能、コレクション保存         | 既存アプリサービス                 | 別の永続モデルを backend に作らない                    |
| 同期 API、型・enum、オブジェクト寿命       | `obs-api` と `app/obs/` の facade  | 戻り値だけでなく所有権、通知順序、保存副作用を維持     |
| 同期通信、イベント、切断                   | `obs_bridge.node`、`BridgeSession` | 固定ポーリング遅延を除き、deadline・切断時の解除を維持 |
| OBS 初期化、settings schema、出力、preview | `obs_backend.exe` と libobs        | libobs への単純転送では済まない OSN のホスト責務を確認 |
| VST ホスト                                 | 公式 `obs-vst` と Qt host          | libobs の採用と別の依存選択として評価                  |
| runtime、plugin、helper の供給・配置       | setup/build/package/stage          | 通常起動に取得・構築を持ち込まず、検証の責務を明確化   |
| キー、色取得、font、crash                  | Windows addon、WPF/JS、監視・dump  | OBS 核心とは別に回帰・負荷を評価                       |

RTVC・oneMKL・Spout helper はアプリ側で用意する資産であり、
OSN から供給するものとして扱わない。

## 3. 確認済みの問題・コスト

### A. 受信待機による約10ms/RPCの遅延（修正優先度: 最優先）

修正前の [`backend-protocol.cpp`](../native/obs-bridge/src/backend-protocol.cpp) の `Read()` は、
`PeekNamedPipe` で入力がなければ `MsgWaitForMultipleObjectsEx(0, nullptr, 10, ...)` で待つ。
パイプ到着は直接の起床条件でない。返信後の次の要求でも待機し得る。

修正前ビルドの addon/backend に対し、OBS 初期化・デバイス取得なしで100回直列要求を実測した。
backend 側は未知操作に対するエラー応答、対照は同じ addon から Node echo への要求である。

| 経路                 | 100回合計 |  中央値 |     p95 |
| -------------------- | --------: | ------: | ------: |
| addon → Node echo    |    5.31ms |  0.04ms |  0.13ms |
| addon → 公式 backend | 1045.75ms | 10.40ms | 11.12ms |

これは OSN との比較ではなく、現在の通信経路の診断である。
起動ログの約21秒の区間や終了時間全体を、この計測だけで帰属しない。
ただし、OBS 処理なしでも発生する追加遅延は確認済みで、置換実装側の改善対象である。

固定待機を1msへ縮めたり busy spin に変えたりするのではなく、入力到着で起床する構造にする。
部分 frame、EOF、イベント配送、終了、Qt/Windows の所有スレッド処理を維持する。

### B. 常時有効の不要な診断処理（修正優先度: 高）

修正前の [`AudioService.init()`](../app/services/audio/audio.ts) の `DEBUG` ブロックは、
音声ソース変更後にログ用の `getDevices()` を無条件実行する。
入力・出力の WASAPI ソースを一時作成し、properties 取得後に release する。
単なる文字列出力ではない。通常動作から削除し、必要なら明示的な診断経路へ分離する。
所要時間および起動の21秒区間への寄与は未測定。

backend の libobs ログ handler もレベルを無視して stderr へ出力する。
通常製品はローカルログ出力先を設定するが、毎 RPC のログ・毎行の物理 flush は確認していない。
ログレベル・量・保存範囲は見直すが、計測なしに主因としない。

### C. 大量の細粒度同期 RPC（修正優先度: 高）

- source/item の getter は個別 RPC。復元・保存・編集時の直列呼び出しが RTT を増幅する。
- [`reconcileNodeOrderWithObs()`](../app/services/scenes/scene.ts) は各 item について全件列挙し、
  比較ごとに RPC の `id` を読むため、最悪で二次的に要求数が増える。
- [`SceneItem.setSettings()`](../app/services/scenes/scene-item.ts) は一操作内でも item の検索を繰り返す。
- [`getSourcesSize()`](../app/obs/compatibility-helpers.ts) は名前検索と寸法・flags を個別取得する。

まず一操作内での wrapper 再利用と snapshot/batch 化を検討する。
通知がない属性を恒久キャッシュして stale 値を返す方法は採らない。
旧 OSN にも逐次 helper があったため、呼び出し数すべてを新規回帰とは断定しない。

### D. 検証と初期化のコスト（要分解計測）

- 通常の stage 再利用起動にも launcher、runtime owner、session 作成時の全資産 hash 検証がある。
- `source.properties` は列挙だけでなく `UpdateSource()` と変更通知を実行する。
- font 更新の条件付き同期待機、module 初期化、出力 drain、plugin 破棄も独立した測定対象。

重い input/Git/archive の検証は stage 更新時の経路であり、通常の stage 再利用と混同しない。
安全な検証を無効化して速くするのではなく、各信頼境界と再検証の必要性を設計する。

## 4. 設計判断を再評価するが、原因と断定しない

### Qt / VST

VST 規格は Qt を要求しない。公式 `obs-vst` が Qt に依存する。
この実装は編集画面だけでなく `QObject`、非同期破棄、ファイル・ハッシュ処理にも Qt を使う。
「画面を開かなければ Qt を外せる」とは言えない。

Qt 採用の費用は module 初期化時間、常駐メモリ、配布サイズと保守範囲で評価する。
現時点では Qt 自体が体感遅延の主因という実測はない。
Qt 非依存ホストへの置換は独立課題とし、DSP、旧保存状態、editor resize、所有スレッド、
破棄の互換性とライセンスを確認する。イベント処理だけ削除して現ホストを壊さない。

### プロセス境界 / 公式 prebuilt

[旧 OSN の調査記録](./nair-obs-validation-plan.md)にも別 native server への同期通信がある。
別プロセス化自体を今回の新規負荷、あるいは必ず誤りだったと扱わない。
現 addon → Node 対照の速さも、境界だけが約10ms遅延の理由でないことを示す。

公式 prebuilt 採用は OBS 本体の構築範囲を減らす判断であり、
最小 runtime、全 plugin 互換、低負荷の証明ではない。
必要 module と資産の範囲は確認するが、性能改善を口実に既存機能を黙って削らない。

## 5. 修正・検証の順序

1. **測定点を固定**：起動・終了の段階時間、RPC件数/合計時間を取得。
   機密の引数・設定・デバイス名は記録しない。現 build と実際の stage を区別する。
2. **明確な無駄を修正**：受信の到着通知化、音声 DEBUG 列挙の削除。
   通信試験に latency 回帰を追加し、idle の CPU 増加でも代償を払わない。
3. **細粒度操作を改善**：検索再利用、順序操作と属性取得の batch 化。
   寿命、読み書き順序、通知、保存結果を変えない。
4. **残る負荷を帰属**：検証、module/source 初期化、properties、保存、破棄を個別評価。
   Qt/VST、supplier、境界の大変更はこの結果と互換性監査を基に別々に判断する。
5. **実利用と配布を受入**：同一条件の比較、繰り返し起動/終了、編集、録画/配信、
   新 package を確認。単体 PASS を実利用の同等性へ読み替えない。

## 6. 受け入れ条件

- **性能**：同一PC・同一の生成 fixture・同等の機能/設定で OSN 比較を行う。
  空、小規模、多数 source/filter の構成、cold/warm、複数回の中央値/p95/最大を区別する。
  起動は操作可能まで、終了は保存・backend終了・子process消滅まで測る。
  開発版と配布版、Electron/OBSの版の差を記録する。
- **資源**：アプリ/backend/子process全体の CPU、メモリ、idle負荷、編集時のUI停止時間、
  描画/encode遅延を比較。起動時間だけを改善して常駐負荷を増やさない。
- **互換性**：既存保存データ、共有 source/filter/item の寿命、通知順序、properties、
  settings、preview、音声、録画/Replay/配信の実結果を確認する。
- **故障と終了**：EOF、部分 frame、詰まった送信、切断、通知中の後続同期要求、
  timeout時の解除、正常終了時の保存とprocess残存なしを維持する。
- **判断**：明確な性能後退は未合格。許容値は baseline のばらつきを測って決め、
  現在の遅い値を基準にしない。例外は根拠とユーザー判断を明示し、黙って緩めない。

現在、同条件の OSN baseline は未取得。旧バイナリは隔離・権限確認のうえで比較にのみ使い、
通常起動の fallback や依存再導入にはしない。比較未実施を「同等」としない。
個人profileを旧版で開かず、記録/配信/機器アクセスは同意された範囲に限定する。

開発用 runtime の配布禁止、来歴の検証、改変拒否は維持する。厳密検証済みの公式パッケージは配布可能とする。

## 7. 改善の実装・検証状況（2026-11-10）

### 実装済み

- 受信専用 thread と上限64KiBの単一slotを導入し、入力到着eventで所有threadを起こす。
  要求dispatch・OBS・Qt処理は所有threadのまま。idle時の10ms待機はイベント処理用であり、
  入力到着はその満了を待たない。EOFと停止時の同期read取消も実装した。
- 音声変更後の常時DEBUG列挙を削除。明示的なデバイス取得機能は維持した。
- `SceneItem.setSettings()` 内のwrapperを再利用。複合設定では検索RPCを最大12回削減する。
  setter順序、値の正規化、選択解除、state更新・通知は維持した。
- scene順序調整で、既に正しいindexのitemには移動要求を送らない。
  item不存在・範囲外の報告は維持。全件batch化や恒久cacheはまだ行っていない。

### 確認済み

- TypeScript/Vue型検査、変更したアプリファイルのESLint、native試験JavaScriptの構文検査が成功。
- アプリ全単体試験：141 suite、2169 test、25 snapshotが成功（2 todo）。
  診断列挙の不実行、検索1回での複合設定、順序変更とno-opの回帰試験を含む。
- 開発用Webpack compileが成功。Sentry token未設定のためrelease作成・sourcemap uploadは未実行。

### native反映と実測

- preset選択・VS付属CMakeパス設定後、旧inputs/buildを
  `.local/compile-environment-preserved-20261110-155240` に保存して正規setupを実行。
  CMake Toolsによるnative buildが成功した。
- `native:start -RefreshStage -CheckOnly` が成功（57.4秒）。新backendとWindows addonを
  通常起動用stageへ反映済み。個人profileは開いていない。
- stage内のaddon/backendでOBS初期化なしの100回直列通信を実測：合計6.03ms、
  中央値0.06ms、p95 0.09ms。修正前の合計1045.75ms、中央値10.40msに対し、
  固定待機が除かれたことを確認。OSN比較や製品起動時間の測定ではない。

### 未確認

- 追加した受信遅延回帰、64KiBを超えるframe、stdinを開いたままの不正JSONによる自然終了、
  Qt部分frame試験の更新は、native実行未確認。中央値5ms未満の回帰条件は旧10ms待機の検出用で、
  OSNとの同等性や製品性能の許容値ではない。
- idle CPU、製品の起動・終了時間、OSN比較は未測定。
  製品runtime/E2E、新packageの受入も未実施。追加の全体試験は回していない。

## 8. OSN との差分の再検証（2026-11-10、bd1bb61e7）

### 条件と境界

- 元の作業フォルダーで既存の公式stageを使用。機器、利用者profile、録画・配信にはアクセスしない。
- stageのmanifestを検証後、OBSを初期化せず未知operationを送信した。
  Node echoは同じaddonを使う通信対照であり、OSNではない。
- 検証時間は5回、RPCは20回warmup後の1000回直列要求を3組測定。
  OSキャッシュを消していないためcold-start計測ではない。
- renderer検証は現行TypeScriptをメモリ上でCommonJSへ変換し、実際の
  `validateBridgePackage` / `validateBridgeRuntime` をNode 26で呼んだ。
  import境界のみ隔離し、ファイル読み込み・SHA256は実処理。Electron内の計測ではない。

### 性能の実測

| 対象                      | 結果                                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------------------- |
| stage全資産検証           | 2164ファイル、936,207,375 bytes。5回: 806.05 / 758.92 / 769.82 / 762.57 / 746.96ms、中央値762.57ms |
| renderer側package検証     | 5回: 817.23 / 766.71 / 783.75 / 786.86 / 783.27ms、中央値783.75ms                                  |
| renderer側runtime追加検証 | 16.00〜18.72ms、中央値16.81ms                                                                      |
| addonロード               | 2.61ms                                                                                             |
| Node echo定常RPC          | 各1000回、中央値0.040〜0.050ms、p95 0.080〜0.089ms                                                 |
| OBS初期化前backend定常RPC | 各1000回、中央値0.045〜0.049ms、p95 0.069〜0.097ms、合計49.07〜57.05ms                             |
| backend初回要求           | 25.45〜37.15ms（process作成時間2.31〜5.81msは別）                                                  |

**確定した残存コストは、通常起動内の重複した同期資産検証。**
`native/obs-bridge/scripts/obs-bridge-package.js` のlauncher検証に加え、
`app/obs/runtime-owner.ts` はowner作成時とsession作成時にpackage/runtime検証を繰り返す。
今回の中央値から、rendererの2組だけで約1.60秒、launcher分も含め約2.36秒相当の
検証作業になる。ただしこれは別々の関数測定の合算見積もりで、製品起動の実測値ではない。
rendererの同期実行はUI停止要因でもある。検証削除やreceipt改変で回避しない。

固定10ms/RPCは現在のstageでも観測されない。残るシーン順序調整では、
`scene.ts` のitemごとの再列挙と、`scene-facade.ts` のRPCである`id` getterが組み合わさり、
整列済みN件でもN回の列挙とN(N+1)/2回のID取得を行う構造が残る。
50件なら少なくとも1325要求、100件なら5150要求となる（scene取得などは別）。
これは構造上の件数であり、実シーンの時間・OSN比は未測定。

### 通常UIから到達する互換性不足（修正前の監査時点）

| 優先度 | 差分                                 | 根拠と影響                                                                                                                                                                                                    |
| ------ | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1     | スタジオモードのシーン複製未実装     | `transitions.ts` の開始・切替が `Scene.duplicate()` を呼ぶが、`scene-facade.ts` は常に `not_implemented`。旧OSN経路を残す履歴commit `67f8b57d9` でも同じUIがduplicateを呼んでいた。通常の開始経路が成立しない |
| P1     | シーン指定previewを拒否              | `SceneSelector.vue.ts` のシーンprojectorとfilter画面はscene IDをdisplayへ渡す。`displays.cpp` → `obs-adapter.hpp` がscene型を `unsupported_feature` にする。通常inputのpreview／メイン出力projectorとは別     |
| P2     | 予算管理付き動画cacheなし            | `fileCaching` はfalse固定・無効、`caching:true` を拒否。旧設定を含むsource作成も拒否され得る。実際の保存データの頻度・復元結果は未確認                                                                        |
| P2     | 旧VST chunkの復元未保証              | `chunk_data_v3` 等は保持するがstockのchunkへ変換しない。DLLロード／DSP試験成功は旧preset復元を証明しない                                                                                                      |
| P2     | 独立canvas／配信・録画別表示maskなし | 2つ目のcanvasとfalseの個別maskは拒否。rendering mode setterはno-op、mixは共通。API意味論の差は確定、現行通常UIへの全到達性は未確認                                                                            |

mockがnative側の拒否条件を再現していない場合がある。
特にdisplay facadeのscene要求送信試験は、実際のscene preview成功を保証しない。
「明示的に未実装を拒否する試験PASS」と「旧機能の互換性PASS」を混同しない。

### 今回実行した検証と残る穴

- CMake Tools: `transport` 2.58秒、`upstream-adapter` 0.04秒で成功。
  adapter試験はlibobs関数をstub化しており、独立canvas、mask、cache、scene previewの
  **拒否**を確認するもの。表示・機器・出力の試験ではない。
- Jest: scene facade / display facade / compatibility helpers / performance facadeの
  4 suite、139 testが成功。native拒否経路のUI受入ではない。
- 正常な製品終了、OBS初期化・module起動、idle負荷、source数別編集負荷、録画・配信、
  新package、旧VST状態、OSN同条件比較は今回未実施。
  RPC benchmarkの`close()`は強制終了側なので、正常終了時間として扱わない。
- 保存されたOSN 0.25.56のaddon/backendは外部の証跡フォルダーに存在するが、
  対応Electron ABI・資産来歴・旧起動経路を確認していない。現製品へ再導入・起動していない。
  過去の別backendによる15段階比較や音声メーター結果は、現在の公式bridgeの受入へ転用しない。

結論: **通信の固定待機は解消したが、性能・機能のOSN同等性は未達。**
先にP1の2経路を修復し、重複検証と大量RPCを段階計測したうえで、
確認済みの旧OSN fixtureと同条件で起動・編集・正常終了を比較する必要がある。

## 9. 通常機能の修復（2026-11-10、未commit）

### 実装と影響範囲

- `Scene.duplicate` を公式 `obs_scene_duplicate` に接続し、4種類の複製modeを検証する。
  libobsが内部生成したchild/filterはweak-onlyで登録する。
  公開Copyは通常inputを複製するが、nested sceneやDO_NOT_DUPLICATE sourceなどは共有する
  stock仕様であり、完全な独立graph cloneではない。
- nested scene itemのsource descriptorをinput facadeで扱えるようにした。
- `scene.release` はbridgeのitem handleとcreation referenceだけを解放し、scene内容を削除しない。
  transition/displayが保持するsceneを破壊しない。登録途中の例外ではregistryをrollbackし、
  所有参照を二重解放しない。イベント障害後もscene releaseのcleanupを許可する。
- scene指定previewの一律拒否を撤廃し、既存displayのAUX showingと直接描画を使う。
  main audio activationや配信outputへの接続は追加しない。
  forkのbackstage MAIN_VIEW activationと同一ではなく、activate依存のmedia再起動は別途確認が必要。

### 確認した結果

- native backend/adapterのビルド成功。関連Jest 2 suite / 87 test成功、対象ESLint成功。
- `source-libobs` 1.99秒: 参照複製とinput複製の差、設定の独立性、scene filterの複製、
  不正mode拒否、transition保持中のcreation reference解放と最終破棄を確認。
- `outputs-transition-libobs` 7.06秒: synthetic sceneのCopyをfadeの旧sceneにし、
  `transition.start`直後にreleaseしても、録画の中間赤/緑画素が維持されることを確認。
  cutの非混合画素も確認。個人の機器・配信先は使用しない。
- `display-libobs` 2.57秒: 実Electron HWNDで非出力sceneのpreviewを2つ作成し、
  scene/childのshowing=true・active=false、配信output不変、filter更新、複数display解放、
  scene creation reference解放後の内容維持と終了を確認。
  **preview画素の取得・色検証はしていない**ため、見た目の受入完了とは扱わない。
- `upstream-adapter` 0.06秒成功。既存の`outputs-dll-pixels-libobs`も43.68秒で成功。
- N Air Webpack本体compile成功。`pnpm start --refresh-stage --check-only`成功し、
  起動用stageへ反映済み。ただしこの確認では製品Electronを起動しない。

### 製品UIでの確認

- 隔離profile `.local/ui-acceptance-20261110` で通常の `pnpm start` を実行。
  CDP経由で実Vue UIを操作し、初回案内をスキップ、カラーソース追加・プロパティー完了、
  スタジオモード開始・反映の繰り返し・終了を確認した。
  操作後のUI表示は30/30 FPS、フレームドロップ0。OSNとの性能比較ではない。
- 現在のシーンを指定してprojectorとfilter画面が開くことを確認した。
  この2画面は製品のnamed-pipe APIからUIと同じserviceを呼び出して開いたもので、
  ネイティブコンテキストメニューのクリック確認ではない。
  filter追加ダイアログの表示とキャンセルも確認したが、filter適用は未確認。
- デスクトップ画素取得は別ウィンドウの重なりを含み、preview描画の確証を得られなかった。
  **projector/filter/studio previewの見た目は受入済みとしない。**
- filter追加時に `mask_filter_v2` / `color_filter_v2` などの
  `not found in available types` 警告を確認した。
  旧UIの候補定義とbridgeの列挙の整合性を調査する必要があり、
  警告だけから全filterが利用不能とは断定しない。
- UIの閉じるボタンからshutdown完了・storage flush・ランチャー終了を確認。
  終了後にElectron/obs_backendプロセスは残っていない。強制終了は行っていない。

### 残る受け入れ条件

全filter種類の適用互換性、nested scene・group・
activate依存mediaの挙動、新package、旧保存データ、OSN同条件性能比較は未確認。
P1の拒否経路は修復したが、製品全体の移行完了とはしない。
cache/VST状態/独立canvas/maskの差とrelease gateは変更していない。

### filter候補の修正と追加UI検証

- 警告の原因はOBSの登録済み一覧とアプリの追加用ホワイトリストの差であり、DLL欠落ではなかった。
  新規追加のmask/color/color-key/sharpness/chroma-key/noise-suppressを現行 `_v2` IDに変更。
  掲載対象外の登録済みfilterに対する誤警告と重複列挙を除去した。
  保存済み旧IDの生成・復元経路は変更しない。対象Jest 4 test・ESLint・本体compile成功。
- 製品UIの追加リストで新版IDを確認し、シーンへ `color_filter_v2` を追加した。
  filter画面の輝度入力を0→-1→0と変更し、同じpreview点でRGB
  (255,255,255)→(0,0,0)→(255,255,255)を取得した。
  入力直後は描画がまだ更新されない場合があり、更新後の値を確認した。
- 確認用ウィンドウを前面にしてWin32の実ウィンドウ位置から画素を取得。
  RDP環境のWin32 DPI倍率2.0とElectronの倍率2.4は異なるため、DOM座標変換には後者を使用した。
  projectorで白色ソースと黒色背景、studioのpreview/live両方で白色ソースと黒色背景を確認した。
  これは合成カラーソースの特定点検証であり、全描画機能の受入ではない。
- 通常終了後、同じ隔離profileで再起動し、`color_filter_v2` のID・enabled・設定が
  復元され、色補正のプロパティーUIが開くことを確認。再度UIから通常終了した。
  配信・録画は開始していない。以前の画素取得未完了／filter警告の記述は修正前の結果である。

### コレクション破棄時の参照互換性（2026-11-11、対象範囲を再整理）

- 今回の目的は置換前の互換性の確保であり、既存N Airの不具合全般の修正ではない。
  作成失敗のトランザクション、部分復元用コレクション、保存待機・再試行の改善は撤回した。
  保存・復旧方針と警告文は元の挙動を維持する。
- 初期Cutが出力0に保持され、古いsceneを参照したまま残る問題を修正した。
  コレクション破棄時は出力・登録済み・studio transitionのscene参照を先に空にし、
  出力0を切断してstudio所有物を解放した後でscene/sourceを破棄する。
  同一保存IDの再生成でOBSが名前を重複回避し、scene/source登録が食い違う原因だった。
- 撤回前の隔離profileでは作成失敗を2回連続させ、元のscene/source IDとfilterが復元されること、
  復元エラーと失敗したmanifest entryが残らないことを確認した。
  保存・通常終了・同profile再起動後もIDとfilter設定が一致した。
  DOM/stateを確認しスクリーンショットは保存したが、その画像の視覚評価はしていない。
- 撤回前のコレクション／transitionの関連Jest 2 suite、42 testと対象ESLintが成功した。
  この結果は撤回後の復旧方針の受入証跡ではなく、全種類の旧保存データや
  複雑なnested/shared graphを網羅した結果でもない。

### 互換性確保に不要な改善の撤回（2026-11-11）

- シーン複製のフォルダー階層保持、コピー先フォルダー指定、保存ノードの一般的な
  Promiseエラー伝播、FileManagerの保存待機・読み込み再試行の拡張を元に戻した。
- OBSインポートは元の5音声枠、ブラウザーのshutdown設定、処理順と未対応項目の
  無視を維持する。音声設定・フィルター適用範囲の拡張と追加の失敗方針は撤回し、
  版付き型IDと保存済みフィルター型の認識だけを残した。
- クリップボードの退避対象シーン変更と3段階のソース再構成は撤回した。
  Electronの非同期clipboard対応とフィルターの参照・設定互換呼び出しは維持する。
- transitionの参照解除順、録画開始前エラーの既存UIへの接続、公式フィルター型、
  native側のscene複製・preview対応は置換互換性の修正として維持する。
- 撤回後のVue/TypeScript型検査と関連Jest 8 suite / 66 test、対象ESLintは成功した。
  本体再compile、製品UIの再実行、native再buildと新package検証は行っていない。
- 元ブランチとの差分を再確認し、独立ソース複製の音声属性・インターレース・
  フィルターの追加コピーを撤回した。元の設定とproperties managerだけをコピーする。
  transition種類変更も旧マネージャー・OBS参照を破棄してから同じIDで生成する順序へ戻し、
  生成失敗チェックと初期化失敗時の新規参照解放は維持した。
- この追加撤回後の型検査、対象Jest 2 suite / 16 test、対象ESLintと差分チェックは成功した。
  この結果は製品UI・native・packageの再受入を意味しない。

### 録画・Replayの実UIと開始前エラー（2026-11-10、追加検証）

- 同じ隔離profileでRECとReplayの実DOMボタンを操作した。配信は開始していない。
  active sceneは合成カラーだけとし、desktop/microphone/camera sourceの音声をmuteした。
  保存先は検証用 `.local/ui-recording-20261110` に限定した。
- 存在しない保存先ではbackendがsignal接続前に `bad_path` を返し、
  `runObsOp` が例外を握りつぶして、RECがofflineのまま無反応になる問題を再現した。
  録画・Replayの開始要求に限定して例外を再送出し、既存のoffline/error処理へ接続した。
  Sentry例外報告とfingerprintは維持し、合成error signalにはbackendの生の文面を入れない。
  `output_start_failed` はnative側のstop signalを使用し、二重ダイアログを追加しない。
- 修正bundleで不正な保存先を再現し、Windowsアクセシビリティから実ダイアログの
  「録画エラー」「リプレイ録画エラー」と、日本語のパス確認メッセージを取得した。
  ネイティブOKボタンを押し、正しい保存先に戻した後、両方とも再試行できた。
  ダイアログをmockへ置き換えていない。
- RECは `offline → recording → stopping → offline`、録画中のactive表示と停止後の解除を確認。
  再試行録画は9.7秒。Replayは `offline → running → saving → running` を2回保存し、
  `stopping → offline` で停止した。2本は異なるファイル名で7.2秒／14.866667秒。
  3本ともH.264/AAC、1280×720、30fpsで、ffmpegによる全体decodeが成功した。
  音声内容・全フレームの画素品質・同秒連続保存の衝突回避までは検証していない。
- 最終Jestは配信service 1 suite、56 test成功。録画とReplayの不正path、encoder、
  unsupported、generic例外、正常要求、再試行、native stopとの重複回避を含む。
  対象ESLint、typecheck、本体compile、editor診断が成功した。
  最後のfingerprint維持とcode型ガードの微修正はcompile／テスト済みだが、実UI再起動は未実施。
- 両出力offlineを確認してUIから通常終了し、shutdown完了・storage flush・launcher終了を確認。
  shutdown sequenceのログ区間は約480ms。全終了時間やOSNとの比較ではない。

### 旧ソースのキャッシュ設定の復元互換（2026-11-11）

- `caching: true/false` を旧設定としてそのまま受け入れ、作成・更新・保存・再生成で保持する。
  以前の監査表にある `caching:true` の拒否はこの修正で撤回する。
- 公式OBSはこのキーを再生設定として使用しない。`full_decode` へ変換せず、
  実際の予算管理付きキャッシュは未提供のままとする。既存の明示的な `full_decode` や
  stingerプリロード設定は書き換えない。グローバルキャッシュの有効化拒否も維持する。
- N Airの保存・復元処理とVSTは変更していない。boolean/null以外の `caching` は
  `invalid_argument` とし、不正な更新によって元の設定を破壊しない。
- 公式backendとadapterのビルド、CTest `upstream-adapter`／`source-libobs` が成功。
  公開・private動画ソースで設定の作成、部分更新、save、再生成とフラグ保持を確認した。
- 既存DLL画素試験の動画に `caching:true` を付け、設定保持と `full_decode` 非有効化を確認。
  初回はduration取得直後のstateが未開始(0)で失敗したため、固定待機・restart再送ではなく
  durationと再生状態の両方を待つよう試験を修正した。再実行は6画素ケースすべて成功
  （44秒、動画の画素・音声判定を含む）。変更試験のESLintと差分チェックも成功した。
- 併行して実行した `settings-libobs` は6件中5件成功、ニコニコ接続設定保存で
  `settings_save_failed` が発生した。保存経路自体は今回変更していないが、
  原因やキャッシュ修正との無関係を断定しない。検証済みbackendの開発stage更新は成功したが、
  製品UIでの旧コレクション復元と新packageは未確認。

### 設定保存失敗の追加調査（2026-11-11）

- 失敗箇所は最適化設定を個別保存するループの `config_save_safe`。
  backend内の設定要求は直列であり、旧OSN側の親OBSと公式OBSは同様のWindows
  safe replace処理を使用する。ファイル共有・権限による置換失敗などは候補だが、
  初回のエラーには保存段階やOSエラーがなく、原因は確定していない。
- テスト例外へカテゴリ／設定名だけを付記した。設定値・配信キーは出力しない。
  再実行は元の6件すべて成功（45秒）。再現しない失敗を推測で隠すための
  自動再試行、固定sleep、旧ファイル削除や直接上書きは追加していない。
- 一時保存先 `basic.ini.tmp` をディレクトリで塞ぐ決定的な失敗試験を追加した。
  保存が `settings_save_failed` を返し旧ファイルbytesを保持すること、障害除去後の
  明示的な保存とfresh backendでの復元成功を確認した。追加後は7件すべて成功（49秒）。
  これはtemp作成失敗時の保全確認であり、元の間欠失敗の原因特定や
  Windows置換失敗の全ケースの保全保証ではない。製品保存実装は変更していない。

### 引き続き未確認の範囲

nested scene・folder・shared sourceの編集と永続化、複雑なstudio graphの独立性、
transition種類変更、録画中の編集、同秒Replay保存、全source/filter種類、media activation、
旧VST状態、新package／installed起動、OSN同条件性能比較は引き続き未確認。
今回の修復と限定検証を移行全体の受入へ拡張せず、`licenseReview.releaseReady: false` を維持する。
