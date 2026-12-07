---
description: N Air を TCP API (JSON-RPC) 経由で自動操作して現象を再現・確認する。サービスメソッドの呼び出し、配信の開始/停止の繰り返し、OBSログの任意パターンのカウントなど。「自動で再現」「配信を繰り返して確認」「APIで操作」といった依頼で使う。n-air-appプロジェクト専用。
allowed-tools: Bash(node ${CLAUDE_SKILL_DIR}/scripts/rpc.js:*), Bash(node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js:*), Read
---

# N Air の API 自動操作

実機の N Air に JSON-RPC で接続し、現象確認を自動化する。

## 事前準備（人間が必要）

1. **推奨**: 環境変数付きで起動すると、人手なしで TCP API が有効になる（`1` / `true` のみ有効）。ビルド済みでなければ先に `pnpm run compile`。
   ```bash
   NAIR_ENABLE_TCP_API=1 pnpm start:unstable   # バックグラウンド実行
   ```
   開発ビルド (`pnpm dev`) は常に有効。コマンドラインオプションは存在しない。
2. すでに起動済みのアプリなら、設定画面「一般」タブの「TCP API を有効にする」をユーザーにオンにしてもらう（再起動不要）。
   - 127.0.0.1:28194 は認証なし。使い終わったらオフに戻すよう伝える（環境変数で起動した場合は終了で解除される）。
   - `rpc.js` は既定で TCP (127.0.0.1:28194) に接続する。`ECONNREFUSED` なら TCP API が無効（またはアプリ未起動）。
   - 環境変数 `RPC_PIPE=1` を付けると、名前付きパイプ `\\.\pipe\n-air-app` に接続する。パイプは設定でオフのことがあり、その場合は `ENOENT` になる（TCP が有効でも起こる）。`ENOENT` が出たら、TCP に切り替えて試す。
3. 配信を伴う実験は、ユーザーに番組を作ってもらい、**実際に配信状態になること**を事前に伝える。

## 使い方

```bash
# 任意のサービスメソッドを呼ぶ: rpc.js <Resource> <method> [JSON引数...]
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js StreamingService getModel
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js StreamingService startStreaming
node ${CLAUDE_SKILL_DIR}/scripts/rpc.js SourcesService getSources

# 配信の開始/停止を N 回繰り返し、OBS ログのうち --pattern に一致する行をサイクルごとに数える
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 5 --pattern "audio is lagging"

# 停止後も一致行が出続ける状態になった時点で、配信オフのまま終了する（--until-persist）
node ${CLAUDE_SKILL_DIR}/scripts/stream-cycle.js 20 --pattern "audio is lagging" --until-persist
```

- `Resource` は `app/app-services.ts` に登録されたサービス名。公開メソッドは各 `*-api.ts` を見る。
- `streamingStatus` は offline / starting / live / ending 等。`getModel` で確認。
- `stream-cycle.js` のオプション: `--pattern <正規表現>`（必須）、`--channel unstable|stable`（読む OBS ログの場所。既定 unstable）、`--until-persist`、`--threshold <n>`（停止後に続くと判断する行数。既定 20）。
- 出力の `startMatch` は開始後10秒、`afterStop` は停止後5秒、`stillMatch` はその後3秒の増加行数。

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
- アプリを kill するときは `electron.exe` だけでなく `obs64.exe` / `crashpad_handler.exe` の残存を確認し、PID を個別指定する（Webカメラ等を掴み続けることがある）。
- ログやコンソール出力にログイントークンが出ることがある。貼り付け・引用しない。
- 一時ファイルは `C:/temp/` を使う。
