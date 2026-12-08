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
   アプリが起動中だと二重起動できないので、ユーザーに画面から終了してもらい、終了を待ってから起動する。起動後は API が応答するまで待つ（いずれもバックグラウンドで実行する）。
   ```bash
   RPC="node ${CLAUDE_SKILL_DIR}/scripts/rpc.js"
   # 終了を待つ: TCP API が応答しなくなり、OBS のバックエンド（obs64.exe）もいなくなるまで
   until ! $RPC StreamingService getModel >/dev/null 2>&1 && ! tasklist //FI "IMAGENAME eq obs64.exe" //NH | grep -qi obs64; do sleep 3; done
   # 起動して、API が応答するまで待つ
   NAIR_ENABLE_TCP_API=1 pnpm start:unstable > C:/temp/app.log 2>&1 &
   until $RPC StreamingService getModel 2>/dev/null | grep -q streamingStatus; do sleep 3; done
   ```
2. すでに起動済みのアプリなら、設定画面「一般」タブの「TCP API を有効にする」をユーザーにオンにしてもらう（再起動不要）。
   - 127.0.0.1:28194 は認証なし。使い終わったらオフに戻すよう伝える（環境変数で起動した場合は終了で解除される）。
   - `rpc.js` は既定で TCP (127.0.0.1:28194) に接続する。`ECONNREFUSED` なら TCP API が無効（またはアプリ未起動）。
   - 環境変数 `RPC_PIPE=1` を付けると、名前付きパイプ `\\.\pipe\n-air-app` に接続する。パイプは設定でオフのことがあり、その場合は `ENOENT` になる（TCP が有効でも起こる）。`ENOENT` が出たら、TCP に切り替えて試す。
3. 配信を伴う実験は、ユーザーに番組を作ってもらい、**実際に配信状態になること**を事前に伝える。
   - 番組が終わっていても、`startStreaming` は成功し `streamingStatus` は `live` になる。実際には接続の約6秒後にサーバー側から切断され（OBS ログの `RTMP send error 10054` と `Disconnected from`）、OBS が再接続を繰り返す。`live` だけでは配信できているか判断できない。
   - 長い実験の途中で番組が終わることがある。`stream-cycle.js` は切断を検知すると止まるので、そのときは番組を作り直してもらう。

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
- 1サイクル約40秒。回数が多いときはバックグラウンドで実行し、完了通知を待つ。

## API で何ができるか

- **形式のリファレンス:** `docs/README.md`。名前付きパイプ前提の書き方だが、TCP でも同じ形式。
  - 戻り値の `_type: "HELPER"` は、その `resourceId` を次の要求の `resource` に使って続けて呼べる（例: `ScenesService activeScene` → `Scene["<id>"] getItems`）。
  - `SUBSCRIPTION` / `EVENT`（イベントの購読）、`PROMISE`（非同期メソッドの結果）、`compactMode`（応答を縮める）の説明と、ミュート・表示切替・シーンコレクション切替などの例がある。
- **呼べる相手:** `app/app-services.ts` から export されているサービスとヘルパーのすべて（`app/services-manager.ts` の `getResource`）。ヘルパーは `Name[JSON の引数]` で指定する（例: `Scene["<sceneId>"]`、`Source["<sourceId>"]`、`AudioSource["<sourceId>"]`。`SceneItem` は戻り値の `resourceId` をそのまま使う）。
- **呼べるメソッド:** まず各サービスの `*-api.ts`（公開インターフェース）を見る。ただし実際には、インスタンスにある関数ならどれでも呼べる（`app/services/api/rpc-api.ts`）。内部用のメソッドは副作用や前提条件があるので、呼ぶ前に実装を読む。
- **プロパティ:** 関数でない名前を `method` に指定すると、その値が返る（例: `ScenesService activeScene`、`SceneCollectionsService activeCollection`）。
- **戻り値の種類:** Promise は `PROMISE`、RxJS の Observable は `STREAM` になる。`rpc.js` はどちらにも対応している（上の使い方を参照）。

## 使用例: #1582（ボイスチェンジャーの "audio is lagging"）

発生は配信6回に1回程度。1サイクル約40秒なので、状態になるまで繰り返す。

```bash
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 20 --pattern "nair-rtvc-source.*audio is lagging" --until-persist
```

状態になったら配信オフのまま、録画の開始/停止（StreamingService `startRecording` / `stopRecording`）などで止まるかを試す。

## OBS ログの見方

- `%APPDATA%/n-air-app-unstable/node-obs/logs/` の最新ファイル。`Update called`、`obs_encoder_initialize_internal` などで時系列を追う。
- 警告の連続区間を前後イベントと並べると原因を切り分けやすい（例: issue #1582）。

## 注意

- 配信開始はニコ生の番組を実際に開始する。繰り返しは短い間隔にしすぎない。
- 録画の開始/停止（`startRecording` / `stopRecording`）は、録画フォルダに動画ファイルを残す。使ったら、ユーザーに削除を伝える。
- シーン構成を変える操作（ソースの削除・再作成など）の前に、ソースの設定（`Source["<id>"]` の `getSettings`）とシーンコレクションのファイル（`%APPDATA%/n-air-app-unstable/SceneCollections/`）を控える。`removeSource` はシーンアイテムが残っていると解放されないので、先に各シーンで `removeItem` する。
- アプリを kill するときは `electron.exe` だけでなく `obs64.exe` / `crashpad_handler.exe` の残存を確認し、PID を個別指定する（Webカメラ等を掴み続けることがある）。
- ログやコンソール出力にログイントークンが出ることがある。貼り付け・引用しない。
- 一時ファイルは `C:/temp/` を使う。
