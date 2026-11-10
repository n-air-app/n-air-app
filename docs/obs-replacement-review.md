# OSN 置換の設計・性能レビュー

更新: 2026-11-10。これは見直しの基準であり、修正済み・受入済みの宣言ではない。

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

`licenseReview.releaseReady: false`、来歴の検証、改変拒否は維持する。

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
