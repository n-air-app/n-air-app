# 固定 OBS SDK の Windows mux pipe 修正

対象: Streamlabs `obs-studio` tag `30.2.4sl41`。

`obs-30.2.4sl41-windows-mux-drain.patch` は `libobs/util/pipe-windows.c` のみに適用する。元ファイルの SHA-256 は `6d81d18e02d8ff49b21d32e2d0853362aed9cc9cfb75ceb309c13dbf729595ed`。元の著作権・許諾ヘッダは変更しない。

## 原因と変更

この固定タグの mux helper は shutdown event を data event より優先する。親が最後の packet を named pipe に書き込んで直ちに shutdown を通知すると、helper が未消費の packet を捨てて終了する。Replay の burst 保存で顕在化する。

変更は outbound named pipe の server handle に対する `FlushFileBuffers` を shutdown より先に実行する。anonymous pipe、read pipe、stderr、process handle は flush しない。private struct に named-pipe フラグを追加するだけで公開 API は変更しない。

Flush は専用 thread で行い、30 秒の drain timeout と子終了を監視する。異常時は `CancelSynchronousIo`、shutdown 通知、5 秒の終了猶予、必要なら当該 pipe が所有する子 process の終了で reader handle を閉じる。thread を join してから stack/pipe handle を破棄する。flush/待機/終了コード取得失敗は destroy の戻り値 `-1` とし、Replay の `wrote` 成功を偽装しない。既存の plugin 停止処理と同じ worker 側で実行され、libobs packet callback へ blocking IO を追加しない。

正常 drain 後は従来どおり shutdown → handle close → helper 終了待機を行う。helper の trailer 書込みや正常終了の待機については従来の無制限待機を維持する。OS が取消し・終了処理自体に失敗するケースの強制終了保証はない。timeout に到達した保存は失敗扱いで、partial file を有効な Replay とみなさない。

## 適用・ビルド

固定 SDK の `build-ninja\libobs-src` は配布済み headers/binaries であり、OBS source checkout ではない。`streamlabs/obs-studio` の固定タグ checkout の root で以下を実行する。

```powershell
git apply --check C:\work\n-air-app\native\obs-bridge\patches\obs-30.2.4sl41-windows-mux-drain.patch
git apply C:\work\n-air-app\native\obs-bridge\patches\obs-30.2.4sl41-windows-mux-drain.patch
```

ビルドは固定タグ OBS source project を CMake Tools で構成し、`ListBuildTargets_CMakeTools` で列挙した `libobs` target を `Build_CMakeTools` でビルドする。terminal の cmake build は使わない。SDK ABI/設定と同一の x64 Release を使う。

必要な変更 binary は **`obs.dll` (libobs target)** のみ。`obs-ffmpeg.dll`、`obs-ffmpeg-mux.exe`、他の plugin、native bridge exe の再ビルドはこの patch のためには不要。稼働中 runtime の DLL を上書きしない。既存 SDK と runtime の該当 DLL を backup して hash を記録し、bridge/helper 停止後、検証環境だけで差し替える。OBS source 全体の install/copy で他の固定 DLL を更新しない。

## 親側受入試験

- Replay-only と録画→Replay の両経路で 2 秒/10 秒を保存。
- `writing`/`wrote` の `diagnostics.frames`・`bytesSubmitted`、保存 file size を記録。
- `wrote` 後の ffprobe: H264、320x180、audio、duration > 0.5。ffmpeg 全 decode 成功。
- Replay の連続保存、保存中 stop、保存中 session close が正常に完了すること。
- local fixture の helper 終了/reader stall 時は成功イベントを返さず、安全に終了すること。
- 通常録画の stop と ffprobe/decode が引き続き成功すること。

固定commit `a14a0c90dd99ddc25d3079362bc18f2282560518` のclean checkoutに適用し、`libobs-only.cmake` をroot wrapperにした専用buildでlibobsを構築済み。修正版DLLを検証runtimeへ配置し、Replay-onlyと録画→Replayの2秒／10秒連続保存、ffprobeとffmpeg全decodeが成功した。保存中stop／session closeと配布SDKへの恒久接続は残件。詳細なhash・受入範囲は [最新検証結果](../../../docs/nair-obs-validation-plan.md) を参照。

## 独立 Windows pipe 試験

project: `C:\work\n-air-app\native\obs-bridge\patches\pipe-test\CMakeLists.txt`。

CMake Tools にこの project を接続し、`OBS_SDK_INCLUDE` を次へ設定する。

`C:\Users\admin\.copilot\session-state\5dd3f1ef-94b6-4744-9977-204743148b5b\files\obs-studio-node-0.25.56\build-ninja\libobs-src\include`

Windows SDK + MSVC の C11、Git、固定 SDK headers のみ必要。実SDKの`obs.dll` / import library / FFmpeg / OBS plugin / OBS full source のビルドは不要。原典launcherのworking-directory解決用に、実OBS APIを一切exportしない試験用anchor DLLをbuild内の`isolated` directoryへ`obs.dll`として生成する。試験exeを同directoryに置き、このDLLへ明示linkする。実runtimeやSDKのDLLを上書きしない。`support.c` は allocator・UTF8変換・logging・未使用create2引数helperのみを供給し、pipe create/write/destroy は保存した原典をそのままコンパイルする。CMake configure時に原典hashを確認し、patchをbuild directory内のcopyへ適用する。原典・runtimeは変更しない。

`ListBuildTargets_CMakeTools` の後、`mux-pipe-baseline` と `mux-pipe-patched` を `Build_CMakeTools` でビルドする。`RunCtest_CMakeTools` で次の4件を実行する。

- `mux-pipe-baseline-loss`: 原典のshutdown優先readerが未読32KiBを失い、helper exit code 27になることを再現。
- `mux-pipe-drain`: patch適用版のdrainで32KiB全byteを検証し、destroy結果0を確認。
- `mux-pipe-exit`: flush待機中の子終了でdestroy結果-1、10秒未満の完了を確認。
- `mux-pipe-stall`: readerがshutdownも無視し、30秒timeout・同期IO取消し・5秒猶予後の子終了経路を実行。destroy結果-1、45秒未満の完了を確認。

全件でpipeが所有した5個のhandleがdestroy後に閉じられたことを検査する。process全体のhandle数はCRT/Win32のlazy initializationに影響されるため参考値としてのみ表示する。inspection seamは同translation unitでprivate handleをsnapshotするだけで、create/write/destroyの実装を置換しない。named events/pipeは実Win32 APIで、fileやネットワークへの出力なし。成功・終了・stallの各caseは別processで隔離される。CTest timeoutはstallを含め50秒。4件ともビルド・CTest実行済みで成功した（stallは約35秒）。

本担当では固定タグのフルOBS source checkoutは作成していない。既存 `obs-studio-node-0.25.56\build-ninja\CMakeCache.txt` はOSN project（Ninja / RelWithDebInfo）で、OBS SDK再ビルドcacheではない。`libobs-build` は空。

親確認済みの既存OBS sourceは `C:\work\n-air-obs\build\video-sdk-source`、依存は `C:\work\n-air-obs\build\video-deps`、buildは `C:\work\n-air-obs\build\video-sdk-build`。sourceには旧video/text/ffmpeg実験patchがあるため、そのDLLを今回の検証へ再利用しない。親が別clean checkoutと専用buildを作成する。`scripts\video-sdk-CMakeLists.txt` のlibobs-only wrapper/deps設定は再利用候補。この独立pipe-test projectはフルSDK再ビルドに先行して利用できる。
