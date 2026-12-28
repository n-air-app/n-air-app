---
description: N Air を TCP API (JSON-RPC) 経由で自動操作して現象を再現・確認する。サービスメソッドやプロパティの呼び出し、イベントの購読、配信の開始/停止の繰り返し、OBSログの任意パターンのカウントなど。「自動で再現」「配信を繰り返して確認」「APIで操作」といった依頼で使う。n-air-appプロジェクト専用。
allowed-tools: Bash(node ${CLAUDE_SKILL_DIR}/scripts/rpc.js:*), Bash(node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js:*), Read
---

# N Air の API 自動操作

実機の N Air に JSON-RPC で接続し、現象確認を自動化する。

## 事前準備

1. **推奨**: 環境変数付きで起動すると、人手なしで TCP API が有効になる（`1` / `true` のみ有効）。ビルド済みでなければ先に `pnpm run compile`。
   ```bash
   NAIR_ENABLE_TCP_API=1 pnpm start:unstable   # バックグラウンド実行
   ```
   開発ビルド (`pnpm dev`) は常に有効。コマンドラインオプションは存在しない。
   アプリが起動中だと二重起動できないので、先に終了させ（API で終了できる。「頻出操作」の「アプリの終了」を参照）、終了を待ってから起動する。起動後は API が応答するまで待つ（いずれもバックグラウンドで実行する）。
   ```bash
   RPC="node ${CLAUDE_SKILL_DIR}/scripts/rpc.js"
   # 終了を待つ: TCP API が応答しなくなり、OBS のバックエンド（obs_backend.exe）もいなくなるまで
   until ! $RPC StreamingService getModel >/dev/null 2>&1 && ! tasklist //FI "IMAGENAME eq obs_backend.exe" //NH | grep -qi obs_backend; do sleep 3; done
   # 起動して、API が応答するまで待つ
   NAIR_ENABLE_TCP_API=1 pnpm start:unstable > C:/temp/app.log 2>&1 &
   until $RPC StreamingService getModel 2>/dev/null | grep -q streamingStatus; do sleep 3; done
   ```
   別のブランチで確かめるときは、ブランチを切り替えたうえで、終了 → `pnpm run compile` → 終了を待つ → 起動、の順で入れ替える。起動中のアプリは前のビルドのまま動き続ける。
2. すでに起動済みのアプリなら、設定画面「一般」タブの「TCP API を有効にする」をユーザーにオンにしてもらう（再起動不要）。
   - 127.0.0.1:28194 は認証なし。使い終わったらオフに戻すよう伝える（環境変数で起動した場合は終了で解除される）。
   - `rpc.js` は既定で TCP (127.0.0.1:28194) に接続する。`ECONNREFUSED` なら TCP API が無効（またはアプリ未起動）。
   - 環境変数 `RPC_PIPE=1` を付けると、名前付きパイプ `\\.\pipe\n-air-app` に接続する。パイプは設定でオフのことがあり、その場合は `ENOENT` になる（TCP が有効でも起こる）。`ENOENT` が出たら、TCP に切り替えて試す。
3. 配信を伴う実験は、ユーザーに番組を作ってもらい、**実際に配信状態になること**を事前に伝える。
   - API の `startStreaming` / `toggleStreaming` は配信開始ボタンと同じ経路を通る（番組の取得、ストリームキーの更新、ニコ生パネルの更新）。番組がなければ配信は始まらず、アプリに「番組がありません」のダイアログ（配信できるチャンネルがあれば番組選択ウィンドウ）が出て、`offline` のまま止まる。ダイアログはユーザーに閉じてもらう。
   - 配信中に番組が終わると、サーバー側から切断され（OBS ログの `RTMP send error 10054` と `Disconnected from`）、OBS が再接続を繰り返す。`live` だけでは配信できているか判断できない。
   - 長い実験の途中で番組が終わることがある。`stream-cycle.js` は切断を検知するか、配信が始まらなければ止まるので、そのときは番組を作り直してもらう。
   - `stopStreaming` は配信していなければ何もしない。`toggleStreaming` は配信していなければ開始するので、停止には使わない。
   - API からの配信開始が、アプリのダイアログで止まることがある。
     - 「配信開始前に確認」の設定（`SettingsService state` の `General.WarnBeforeStartingStream`）がオンだと、確認ダイアログが出る。停止側は `WarnBeforeStoppingStream`。
     - ニコニコ向けの最適化ダイアログは、設定が番組に最適な値と違い、かつ `CustomizationService state` の `showOptimizationDialogForNiconico` がオンのときに出る。最適化済みなら出ない。ダイアログの経路を試すときは、ユーザーに設定の「出力」で映像ビットレートをずらしてもらう（「最適化して配信開始」で元に戻る。「スキップ」で「次回から表示しない」を付けると最適化そのものがオフになるので付けない）。
     - 自動で繰り返す前に、これらの設定を読んで、ダイアログが出ない状態か確かめる。

## 使い方

```bash
# 任意のサービスメソッドを呼ぶ: rpc.js <Resource> <method> [JSON引数...]
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js StreamingService getModel
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js StreamingService startStreaming
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js SourcesService getSources

# Promise を返すメソッドは、受付の1行に続けて結果のイベントの1行が出る（失敗なら終了コード4）
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js SceneCollectionsService fetchSceneCollectionsSchema

# Observable を返すメソッドは、--listen <秒> のあいだ届いたイベントを1行ずつ出し、購読を解除して終わる
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js 'AudioSource["<sourceId>"]' getVolmeterStream --listen 5

# 配信の開始/停止を N 回繰り返し、OBS ログのうち --pattern に一致する行をサイクルごとに数える
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 5 --pattern "audio is lagging"

# 停止後も一致行が出続ける状態になった時点で、配信オフのまま終了する（--until-persist）
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 20 --pattern "audio is lagging" --until-persist
```

- `rpc.js` のオプション: `--listen <秒>`（購読のイベントを受け取る）、`--timeout <秒>`（応答を待つ上限。既定 15。時間のかかる Promise に使う）。エラー応答は終了コード1。
- `streamingStatus` は offline / starting / live / ending 等。`getModel` で確認。
- `stream-cycle.js` のオプション: `--pattern <正規表現>`（必須）、`--channel unstable|stable`（読む OBS ログの場所。既定 unstable）、`--until-persist`、`--threshold <n>`（停止後に続くと判断する行数。既定 20）、`--ignore-disconnect`（切断があっても続ける）。
- 出力の `startMatch` は開始後10秒、`afterStop` は停止後5秒、`stillMatch` はその後3秒の増加行数。`disconnected` はそのサイクル中にサーバー側から切断された回数。
- 切断があったサイクルでは結果を信用せず、`DISCONNECTED` を出して終了コード3で止まる。切断そのものを調べるときだけ `--ignore-disconnect` を付ける。
- 60秒待っても `live` にならなければ、停止を呼ばずに `NOT_LIVE` を出して終了コード4で止まる。
- 1サイクル約40秒。回数が多いときはバックグラウンドで実行し、完了通知を待つ。

## API で何ができるか

- **形式のリファレンス:** `docs/README.md`。名前付きパイプ前提の書き方だが、TCP でも同じ形式。
  - 戻り値の `_type: "HELPER"` は、その `resourceId` を次の要求の `resource` に使って続けて呼べる（例: `ScenesService activeScene` → `Scene["<id>"] getItems`）。
  - `SUBSCRIPTION` / `EVENT`（イベントの購読）、`PROMISE`（非同期メソッドの結果）、`compactMode`（応答を縮める）の説明と、ミュート・表示切替・シーンコレクション切替などの例がある。
- **呼べる相手:** `app/app-services.ts` から export されているサービスとヘルパーのすべて（`app/services-manager.ts` の `getResource`）。ヘルパーは `Name[JSON の引数]` で指定する（例: `Scene["<sceneId>"]`、`Source["<sourceId>"]`、`AudioSource["<sourceId>"]`。`SceneItem` は戻り値の `resourceId` をそのまま使う）。
- **呼べるメソッド:** まず各サービスの `*-api.ts`（公開インターフェース）を見る。ただし実際には、インスタンスにある関数ならどれでも呼べる（`app/services/api/rpc-api.ts`）。内部用のメソッドは副作用や前提条件があるので、呼ぶ前に実装を読む。
- **プロパティ:** 関数でない名前を `method` に指定すると、その値が返る（例: `ScenesService activeScene`、`SceneCollectionsService activeCollection`）。
- **state の読み出し:** `getModel` を持たないサービスもある（例: `NicoliveProgramService getModel` は `METHOD_NOT_FOUND`）。その場合は `state` プロパティを読む（`NicoliveProgramService state`、`CustomizationService state`、`SettingsService state` など）。
- **戻り値の種類:** Promise は `PROMISE`、RxJS の Observable は `STREAM` になる。`rpc.js` はどちらにも対応している（上の使い方を参照）。

## 使用例: #1582（ボイスチェンジャーの "audio is lagging"）

発生は配信6回に1回程度。1サイクル約40秒なので、状態になるまで繰り返す。

```bash
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 20 --pattern "nair-rtvc-source.*audio is lagging" --until-persist
```

状態になったら配信オフのまま、録画の開始/停止（StreamingService `startRecording` / `stopRecording`）などで止まるかを試す。

## 頻出操作

いずれも `RPC="node ${CLAUDE_SKILL_DIR}/scripts/rpc.js"` を定義してある前提。文字列の引数は JSON なので、シェルでは `'"文字列"'` のように二重に引用する。

- **アプリの終了:** `$RPC WindowsService closeMainWindow`。通常のウィンドウ閉じと同じ経路で、OBS のバックエンドも片付く。プロセスを kill するより安全なので、まずこちらを使う。終了の確認は、起動の節にある `until` ループ（API が応答せず `obs_backend.exe` もいない状態を待つ）を使う。
- **現在の状態を見る:** `StreamingService getModel`（`streamingStatus` / `recordingStatus`）、`AudioService getSources`（音声ソースの一覧。数を数えれば増減が分かる）、`SourcesService getSources`。
- **使い捨ての音声ソース:** `$RPC SourcesService createSource '"vm-test"' '"wasapi_output_capture"'` の結果の `sourceId` を `$RPC SourcesService removeSource "\"$ID\""` で削除する。デスクトップ音声はデバイスを掴まないので、マイクやWebカメラの検証で既存のソースを触りたくないときの代わりになる。
- **設定 > 音声 の有効化・無効化:** UI と同じ `setSettings` → `removeSource` の経路を通せる。
  1. `$RPC SettingsService getSettingsFormData '"Audio"'` の結果をファイルに保存する（日本語が含まれるので、Python で読むなら `encoding='utf-8'` を付ける）。
  2. 最後のサブカテゴリの `parameters` を書き換える。並びは「デスクトップ音声」「デスクトップ音声 2」「マイク」「マイク 2」「マイク 3」の順で、値が `null` なら無効、`'default'` なら既定のデバイス。
     - **書き換えたファイルは UTF-8 で書く。** Windows の Python は、`open(..., 'w')` に `encoding` を付けないと Shift_JIS（cp932）で書き出す。そのファイルを手順3で渡すと、各パラメータの `name`（ミキサーに出るソース名）が化けたままシーンコレクションに保存される（下の「日本語を含む引数」を参照）。`json.dump` を既定の `ensure_ascii=True` のまま使えば日本語が `\uXXXX` になるので、文字コードに左右されない。
  3. 全体を `$RPC SettingsService setSettings '"Audio"' "$(cat 書き換えたファイル)"` で渡す。
  4. `AudioService getSources` でソース名を読み直し、化けていないことを確かめる。
  - 既存のマイクを無効にすると、ソースが作り直されてミュートなどの設定が失われる。未使用の枠（「デスクトップ音声 2」など）で試すと、ユーザーの設定を触らずに同じ経路を通せる。
- **シーンコレクションの切り替え:** `SceneCollectionsService collections` で id を調べ、`load "<id>"` で切り替える。`rpc.js` が `timeout` と表示しても切り替えは完了していることがあるので、`activeCollection` や `AudioService getSources` の数で状態を確かめる。実験の前に `%APPDATA%/n-air-app-unstable/SceneCollections/` を `C:/temp/` にコピーしておき、終了後に元のコレクションに戻っていることを確かめる。
- **ニコ生パネルの状態:** `NicoliveProgramService state` で `programID` / `status`（`test` / `onAir` / `end` など）を読む。`title` などはユーザーの番組情報なので、出力に含めない。
  - N Air で番組を作ると、読み込み済み（`programID` あり、`status: test`）になる。
  - アプリの起動直後は未読み込み（`programID` が空、`status: end`）。
  - 番組を終了すると、`programID` は残ったまま `status: end` になる。
- **ニコ生パネルを番組の読み込み前に戻す:** `$RPC NicoliveProgramService releaseProgram`。パネル下部の「戻る」と同じ処理で、パネルの state を初期値に戻すだけ（番組自体は終わらない）。UI と違い、テスト中の番組でも確認ダイアログは出ない。N Air で番組を作るとパネルは読み込み済みになるので、「パネル未取得から配信を始める」経路を試すときに使う。
- **録画:** `StreamingService startRecording` / `stopRecording`。状態は `getModel` の `recordingStatus`（`recording` → `offline`）。保存先は `SettingsService getSettingsFormData '"Output"'` の `FilePath`。ファイルが残るので、ユーザーに削除を伝える。
- **OBS ログのエラー数を数える:** 最新のログファイルに対して `grep -c "<パターン>"` で、操作の前後の件数を比べる。続けて増えているかは、間を空けて2回数える。
- **ユーザーの手動操作を記録する:** ボタン操作など UI の確認はユーザーにしてもらい、状態の記録はこちらでする。状態を読んで、変わったときだけ1行出すループを Monitor で動かすと、操作のたびに通知が届く。読む項目（パネルの状態、`AudioService getSourcesForCurrentScene` の `muted`、OBS ログの `Disconnected from` の数など）は確認内容に合わせて足す。
  ```bash
  prev=""; while true; do
    cur=$($RPC StreamingService getModel 2>/dev/null | grep -o '"streamingStatus":"[a-z]*"')
    [ "$cur" != "$prev" ] && { echo "$(date +%H:%M:%S) $cur"; prev=$cur; }
    sleep 2
  done
  ```
  ダイアログが出たかなど、API から見えないことはユーザーに聞く。

## OBS ログの見方

- `%APPDATA%/n-air-app-unstable/Logs/obs-backend/` の最新ファイル（起動ごとに1つ。ファイル名の先頭は起動時刻のエポックミリ秒）。各行に時刻やレベルは付かないので、行の並びで前後関係を追う。
- 配信先の情報や認証情報が含まれうる。貼り付け・引用するときは必要な行だけにする。
- 警告の連続区間を前後イベントと並べると原因を切り分けやすい（例: issue #1582）。

## 注意

- 配信開始はニコ生の番組を実際に開始する。繰り返しは短い間隔にしすぎない。
- 録画の開始/停止（`startRecording` / `stopRecording`）は、録画フォルダに動画ファイルを残す。使ったら、ユーザーに削除を伝える。
- シーン構成を変える操作（ソースの削除・再作成など）の前に、ソースの設定（`Source["<id>"]` の `getSettings`）とシーンコレクションのファイル（`%APPDATA%/n-air-app-unstable/SceneCollections/`）を控える。`removeSource` はシーンアイテムが残っていると解放されないので、先に各シーンで `removeItem` する。
- アプリを kill するときは `electron.exe` だけでなく `obs_backend.exe` / `crashpad_handler.exe` の残存を確認し、PID を個別指定する（Webカメラ等を掴み続けることがある）。
- ログやコンソール出力にログイントークンが出ることがある。貼り付け・引用しない。
- 一時ファイルは `C:/temp/` を使う。

### 日本語を含む引数

- 引数の JSON は UTF-8 で渡す。Git Bash から直接書いた日本語や、`node` が出力した UTF-8 をそのまま渡すのは問題ない。危ないのは、途中で Shift_JIS（cp932）のファイルや出力を経由したとき。UTF-8 として読めないバイトが1バイトずつ `U+0080`〜`U+00FF` の文字になって届き、そのまま保存される（例: 「デスクトップ音声 」→ `fXNgbv¹º `）。
- 迷ったら、日本語を `\uXXXX` のエスケープで書く（例: `'"\u30b2\u30a4\u30f3"'` で「ゲイン」）。
- 名前を設定・変更する操作の後は、読み直して確かめる。化けた文字は見た目で気づきにくいので、`Buffer.from(name).toString('hex')` で UTF-8 のバイト列を見ると確実（日本語なら `e3`〜`e9` で始まる3バイトが並び、化けていれば `c2 83` のような並びになる）。
- 化けたソース名の直し方: チャンネルの音声ソース（デスクトップ音声・マイク）は、「設定 > 音声」でいったん無効にして既定に戻すと、正しい名前で付け直される（設定画面を開いて閉じるだけでは直らなかった）。ただしソースが作り直されてフィルターとミュートが消えるので、先に `SourceFiltersService getFilters "<id>"` と `Source["<id>"] getModel` で控え、後で `SourceFiltersService add` と `AudioSource["<id>"] setMuted` で戻す。`Source["<id>"]` の `setName` で付け直せば作り直さずに済むはずだが、未検証。

### 読み出しの落とし穴

- ミュートの状態は `Source["<id>"]` の `getModel`、`AudioSource["<id>"]` の `getModel`、`AudioService getSourcesForCurrentScene` のどれで読んでも同じ値になる。ただし #1602 より前のビルド（それ以前のリリース版など）では、`AudioSource` 側の `muted` がソースを登録したときの値のまま更新されない（`setMuted` の後も古い値が返る）。古いビルドが相手なら `Source["<id>"]` の `getModel` で読む。
