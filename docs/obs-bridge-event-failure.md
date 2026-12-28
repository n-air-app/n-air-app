# OBS bridge backend のイベント配送故障

## 方針

`EventQueue` の最初の overflow / publisher false / publisher exception は、failure を保持し、
queue を停止・cancel・破棄してから、一度だけ failure handler を呼びます。
handler は検知スレッド（OBS callback または publisher worker）で queue mutex 解放後に実行します。
handler から queue の破棄や `Stop()` / join を行ってはいけません。通常の `Stop()` による
publisher cancellation は故障通知を発生させません。

backend は専用 handler `bridge_backend::TerminateEventFailure` を指定します。
`TerminateProcess(GetCurrentProcess(), code)` で **backend 子プロセスのみ**を即時終了します
（overflow: 70、publisher: 71）。万一 API が失敗した場合は `std::_Exit` にフォールバックします。
この経路では pipe へ故障フレームやログを書かず、output mutex 取得、worker join、
`Backend::Stop()`、libobs teardown、DLL detach に依存しません。
同期 pipe が満杯、request thread が idle の `ReadFile` 中、OBS callback が lock 保持中でも
次の request を待ちません。故障スレッドから通常の libobs shutdown を呼ぶと deadlock の危険があるためです。

addon の reader は EOF / read failure を既存の `Connection::Fail()` に変換し、
接続を永久に停止して null 切断通知を一度だけ配送します。addon が所有する Job Object は
backend helper 群も終了させます。他のアプリや Electron 親プロセスの終了は行いません。
JS facade / UI の既存の null 切断経路で session / handle を無効化します。
通常の operation error は従来どおり error reply のみで session を維持します。
`Request()` の保持 failure 検査は互換維持で残しますが、idle 故障検知には使用しません。

**これは transport 生存性の保証であり、録画ファイルの finalize / 保存保証ではありません。**
hard failure 時の進行中録画 / Replay / 配信は中断され、mux helper や未確定ファイルも失われ得ます。
正常終了・録画停止の保存受入とは別に扱ってください。

## 検証

CMake の既存 target `obs_backend` / `event_queue_test` を変更後に build します。
既存 CTest `event-queue` は FIFO、overflow、publisher false / exception、blocked pipe / mutex の
Stop に加え、failure 保持、通知一回、mutex 外 handler（再入 Enqueue）、request 不要通知を検証します。
同じ `event_queue_test.exe` の mode を子プロセス fixture に使用します。
Node.js と `event_queue_test` target が利用できる構成では、追加 JS suite を既存 CTest の
`backend-event-failure` として登録します（TIMEOUT 30秒、下記の環境変数を target から設定）。

```powershell
$env:OBS_BRIDGE_ADDON = (Resolve-Path native\obs-bridge\build\obs_bridge.node).Path
$env:OBS_BRIDGE_EVENT_QUEUE_FIXTURE = (Resolve-Path native\obs-bridge\build\event_queue_test.exe).Path
node --test native\obs-bridge\tests\backend-event-failure.test.cjs
```

追加 JS suite は overflow / publisher false / exception の各 idle fixture で exit code と
addon null 一回、以降の request 拒否、通常 operation error 後の session 維持を確認します。
fixture は実際の EventQueue / backend hard-failure handler を使いますが libobs を起動せず、
機器や録画・配信を開始しません。overflow は output mutex を保持する publisher で発生させます。
backend の handler 接続自体は build / コード確認が必要です。製品 UI の handle 無効化や
実録画保存をこの fixture の成功だけで新規に保証しません。
