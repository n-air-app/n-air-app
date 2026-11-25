# OBS bridge・libobs 連携全体の静的監査

更新: 2026-11-19。対象: `870283860` の公式 OBS 30.2.3 bridge（台帳追加 commit `430e20bf8` まで製品ソース変更なし）。

## 状態と範囲

**静的監査の初回一巡を完了・未修正。** この文書は検出事項の台帳であり、製品受入完了や全不具合の網羅を示さない。
ハードウェアに限定せず、native host、通信、facade/RPC、設定、シーン・ソース、イベント、
出力・録画・replay、repository 管理プラグイン、製品呼び出しを対象にする。
公式 OBS の全プラグイン内部や外部 NDI Runtime の全実装までの網羅とは区別する。
実装とローカルの固定 OBS 30.2.3 原典を照合した。今回、実機キャプチャ、録画、配信、
デバイス切断試験、コード変更、build や既存 test suite の実行は行っていない。
追加監査では実際の TypeScript をメモリ内で transpile し、依存と I/O を mock した
限定的な失敗注入 probe を実行した。製品全体や実 backend の動的受入とは区別する。
既存の正常系検証は [検証計画](nair-obs-validation-plan.md) を参照する。

分類:

- **確認**: コード上の不整合・不足を確認。利用者の症状を実機再現したという意味ではない。
- **互換**: 旧 OSN の挙動を意図的に再現。仕様を見直してから修正する。
- **条件付き**: 問題になる分岐は存在するが、実際の到達条件・影響の追加確認が必要。
- **改善候補**: 正しさの不具合と断定せず、計測・設計判断が必要。

各 ID は修正・検証時にも保持する。由来を確認していない問題を OSN 起因と断定しない。

2026-11-19 の追加境界監査時点で66件（確認49、互換3、条件付き11、改善候補3）。
件数は優先度・利用者への到達頻度ではない。同一原因の派生は既存IDにまとめる。

## ホスト・映像設定

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| H01 | 修正済み（実機切替未検証） | 公式 WASAPI が既定再生先変更時に投入する音声モニタリングの再設定タスクが、handler 不在で破棄されていた。libobs の UI タスクをバックエンドの Qt 所有スレッドへ配送するよう変更。明示指定したモニタリング先や WASAPI キャプチャの動作はこの修正の対象外 | [UI タスク配送](../native/obs-bridge/src/obs-ui-tasks.hpp)、[backend](../native/obs-bridge/src/backend.cpp)、[Qt プロトコル試験](../native/obs-bridge/tests/qt-protocol.cpp)。OBS 原典 `plugins/win-wasapi/plugin-main.cpp`、`libobs/obs.c` | 再生先 2 件を利用できる Windows セッションで A→B の実通知と切替後の出力を確認 |
| H02 | 確認 | `video.set` が `SetVideo` の失敗を応答へ反映せず、`invalid_argument` も無視する。GPU/reset 失敗でも通常応答となる。libobs の reset 失敗時に旧コンテキストが残る保証はない | [VideoOperation](../native/obs-bridge/src/backend.cpp)、[ResetVideo](../native/obs-bridge/src/obs-adapter.hpp)、[facade](../app/obs/video-facade.ts) | 互換テストを見直し、不正設定と初期化失敗を区別して通知する試験 |
| H03 | 表示修正済み | 描画に反映されなかった `ForceGPUAsRenderDevice` を詳細映像設定から削除。既存の保存値と描画アダプターの選択処理は変更しない | [Advanced](../native/obs-bridge/src/settings.cpp)、[backend](../native/obs-bridge/src/backend.cpp) | iGPU/dGPU と capture/encoder の組合せの実機検証は別件 |
| H04 | 修正済み | 旧実装では Full と Partial の両方を部分レンジとして扱っていた。現在は保存値に従って Full をフルレンジとして返し、映像処理にも適用する | [ConfigRange](../native/obs-bridge/src/video-settings.cpp)、[映像設定試験](../native/obs-bridge/tests/video-facade.test.cjs)、[保存・再起動試験](../native/obs-bridge/tests/settings.test.cjs) | 画素レベルの比較は未実施 |
| H05 | 確認 | フォームの RGB は `ConfigFormat` に対応せず I420 に落ちる。公式 OBS 側は BGRA に対応する | [Advanced](../native/obs-bridge/src/settings.cpp)、[ConfigFormat](../native/obs-bridge/src/video-settings.cpp) | RGB 選択後の実コンテキスト・保存復元・encoder 対応を確認 |
| H06 | 確認 | 詳細設定は config を変更・保存してから映像 reset 等を実行する。適用失敗を返しても保存値を戻さず、保存・UI・実コンテキストが不一致になり得る | [SaveAdvanced](../native/obs-bridge/src/settings.cpp)、[ApplyAdvancedVideo](../native/obs-bridge/src/backend.cpp) | 適用失敗時の状態保持方針を決め、失敗直後と再起動後の整合を試験 |
| H07 | 確認 | 設定 schema 検証は構造・型中心で min/max・選択肢を検証しない。SDR/HDR レベル等の範囲外が native 適用へ進む。Audio 保存も任意の非ゼロ sample rate・未知のチャンネル文字列を受理する | [ValidateAgainst / SaveAudio](../native/obs-bridge/src/settings.cpp) | repository の許容仕様を確定し、境界値・未知値の保存拒否と無変更を確認 |
| H08 | 確認 | 分数 FPS フォームは分子100万まで提示するが保存は500未満に限定。`30000/1001` 等で分子だけ旧値のまま、分母だけ更新され得る。共通 FPS 選択・直接 config 読込とは別経路 | [Video / SaveVideo](../native/obs-bridge/src/settings.cpp) | 30000/1001、60000/1001、既約/非既約分数の保存・適用・復元を確認 |
| H09 | 条件付き | 起動時 `ResetConfiguredVideo` は `OBS_VIDEO_FAIL` も不正設定と同じ default 解像度・30 FPS 再試行に回し、成功時は保存設定を変更する。hardware 失敗と設定修復の区別が不足 | [ResetConfiguredVideo](../native/obs-bridge/src/backend.cpp) | 戻り値ごとの原因・通知・保存値保持を確認 |
| H10 | 確認 | 詳細出力設定はメモリ上 config / encoder settings を変更後、streamEncoder.json、recordEncoder.json、basic.ini を順番に保存する。途中の書込み失敗に rollback がなく、実行中設定と次回起動、配信と録画の設定世代が分かれ得る。個々の safe save は複数ファイルの一括成功を保証しない | [SaveOutput / PersistDocument](../native/obs-bridge/src/settings.cpp)、[SetEncoderSettings](../native/obs-bridge/src/outputs.cpp) | 各保存段階の失敗を注入し、メモリ・全ファイル・再起動後の整合を確認。既報の Windows rename 失敗の原因と同一とは断定しない |
| H11 | 確認 | 配信設定の保存は先に runtime の service を置換し、次に service.json を保存する。ファイル保存失敗でも旧 service を戻さず、操作は失敗応答なのに次の配信には新設定、再起動後には旧設定が使われ得る | [SaveStream](../native/obs-bridge/src/settings.cpp)、[SetService](../native/obs-bridge/src/outputs.cpp) | 保存失敗時の service identity・保存値・再起動後の復元を確認。H10 の複数ファイル問題とは別 |
| H12 | 確認 | `refrectLegacy` は video setter の例外を warning にした後も frontend を要求した safeSettings へ更新する。`output_active` 等で適用が拒否された場合でも、UI の解像度・FPS と実 context が一致しない。H02 の native 正常応答化とは別に、例外が届いた経路にも不整合がある | [refrectLegacy](../app/services/settings-v2/video.ts)、[setSettings](../app/services/settings/settings.ts)、[RootNode.load](../app/services/scene-collections/nodes/root.ts) | setter 拒否後の実 context・UI・collection の baseResolution とレイアウトを確認。warning を出すこと自体を無通知と扱わない |
| H13 | 確認 | VideoContext.video は最初の native reply を instance ごとに cache するが、Advanced 保存・backend.resetVideoContext・別 wrapper の video.set で同じ main canvas を変更しても他 instance を invalidate しない。native の mainVideo が更新済みでも frontend getter は旧寸法・形式・FPS を返し得る | [VideoContext](../app/obs/video-facade.ts)、[ApplyAdvancedVideo / resetVideoContext](../native/obs-bridge/src/backend.cpp)、[ResetVideo](../native/obs-bridge/src/obs-adapter.hpp) | 複数 wrapper と Advanced/context reset の後、backend.contextInfo と全 getter を比較。互換 cache と製品の同期契約を分離 |

### H01 の確認範囲

- 修正後、公式 libobs を使う `qt-official-protocol` で、Qt 所有スレッドからの同期呼び出し、別スレッドからの同期・非同期配送、配送停止時の保留タスク破棄と停止後に到着した呼び出しの終了を確認。`audio-facade-libobs`、`vst-official-runtime`、`product-rpc-electron` も合格。
- 修正前の公式 OBS 30.2.3 の開発ランタイムで `OBS_TASK_UI` に合成タスクを非同期投入し、handler 未登録ではエラーログが出てコールバックが 0 回、対照用 handler を登録した場合は 1 回実行された。これはタスク破棄の確認であり、Windows のデバイス変更通知を起こした試験ではない。
- 隔離設定の実バックエンドでモニタリング先を `default` にして合成 WAV を再生し、WASAPI のバックエンド PID 専用セッションで 8 回とも非ゼロのピークを観測。RDP セッションの Core Audio からはリモート音声の再生先 1 件のみ利用でき、レジストリ上で有効な他の 3 件は同セッションから取得できなかった。既定先は変更していない。実通知と切替後の音声ルーティングは、2 つの再生先が使えるセッションで未検証。

## 音声・デバイス

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| A01 | 確認 | 保存済み音声モニタリング先を通常の backend 起動で適用する呼び出しがない。libobs 初期値は Default/default。音声 context reset でも復元していない | [Start / context reset / ApplyAdvancedVideo](../native/obs-bridge/src/backend.cpp)、[Settings init](../app/services/settings/settings.ts) | 指定先保存→終了→起動と context reset 後の実デバイスを確認 |
| A02 | 確認 | モニタリング選択値は ID でなく表示名。保存時に最初の同名機器を選ぶため同名 USB 機器等を区別できない | [Advanced / SaveAdvanced](../native/obs-bridge/src/settings.cpp) | 表示名と永続 ID を分離し、同名2機器を試験 |
| A03 | 確認 | 指定モニタリング機器が現在の一覧にないと、詳細設定の保存で指定を Default/default に上書きする。無関係な項目保存でも、一時切断した機器の指定を失う | [SaveAdvanced](../native/obs-bridge/src/settings.cpp) | 一時実行 fallback と保存済み希望先を分離。切断中の別項目保存→復帰を確認 |
| A04 | 互換 | ducking 無効化は Windows の HKCU `UserDuckingPreference=3` も書き込み、解除・終了時に元の値を戻さない。公式 OBS 30.2.3 のセッション限定処理とは異なる | [ApplyAudioDucking](../native/obs-bridge/src/settings.cpp)、[互換説明](../native/obs-bridge/src/settings.hpp) | OS 全体変更を残す仕様か決める。試験で通常ユーザー設定を無断変更しない |
| A05 | 確認 | ducking 無効化が有効なら詳細設定保存のたびに既定再生デバイスの session を取得する。再生 endpoint 不在で、音声と無関係な詳細設定保存も失敗し得る。保存は既に済み、起動時の同失敗は警告のみ | [SaveAdvanced / ApplyAudioDucking](../native/obs-bridge/src/settings.cpp)、[Start](../native/obs-bridge/src/backend.cpp) | endpoint 不在・一時切断時の保存を試験。H06 と関連するが原因は別 |
| A06 | 改善候補 | デバイス一覧取得が実 WASAPI source を作成・release する。公式 constructor は Start を呼ぶため、単なる列挙でも capture 初期化・thread/device open の試行が伴い得る。長時間 capture を断定しない | [getDevices](../app/services/audio/audio.ts)。OBS 原典 `plugins/win-wasapi/win-wasapi.cpp` | 静的 source properties API の適用可否と列挙コスト・副作用を確認 |
| A07 | 改善候補 | `obs_set_audio_monitoring_device` の bool 戻り値を確認していない。ただし固定 OBS の Windows monitoring_available は true、保存経路の name/id も非空のため、通常のこの呼出しで false になる条件は確認できなかった。bool は endpoint open 成否を示さない | [ApplyAdvancedVideo](../native/obs-bridge/src/backend.cpp)、[SaveAdvanced](../native/obs-bridge/src/settings.cpp)。OBS 原典 `libobs/obs.c`、`audio-monitoring/win32/wasapi-monitoring-available.c` | 予防的戻り値確認と実デバイスの受入を分離。現行 Windows の切断不具合として数えない |
| A08 | 互換 | ducking 無効化設定を false に保存しても `ApplyAudioDucking(false)` を呼ばず、現在の音声 session の無効化は再起動まで残る。A04 の Windows 永続設定の復元不足とは別の即時適用問題 | [SaveAdvanced](../native/obs-bridge/src/settings.cpp) | false 保存時の即時適用仕様を決め、session の ducking preference を確認 |
| A09 | 確認 | msToTimeSpec は負値で floor(ms/1000) と負の ms%1000 を組み合わせ、秒と余りの両方を負にする。-1ms は {sec:-1,nsec:-1000000}、native 合計は -1001ms。保存された負の syncOffset を復元する経路でもずれる。通常フォームは UINT なので負値のUI入力可否とは区別 | [msToTimeSpec / setSettings](../app/services/audio/audio.ts)、[SourcesNode.load](../app/services/scene-collections/nodes/sources.ts)、[source.set syncOffset](../native/obs-bridge/src/backend.cpp) | 実method mockで-1→-1001ms、-1500→-2500msのroundtripを確認。負の保存値・公開API・正値/0の境界で換算と復元を試験 |
| A10 | 修正済み | 旧実装は `setFader` で明示的な 0 を無視していた。現在はミキサーと詳細音声で使う `deflection` / `mul` のどちらも 0 をフェーダーに渡す。ミュート状態は変更しない | [setFader / AudioSource](../app/services/audio/audio.ts)、[回帰テスト](../app/services/audio/audio.test.ts) | mock フェーダーで 0.5 → 0 の反映と通知を検証。製品 UI と実音声は未確認 |
| A11 | 修正済み | 音声ソースを削除すると、メーター・フェーダーを破棄し、音量通知の購読を完了する。作成途中で失敗した場合も、作成済みのリソースを破棄する。一方の破棄が失敗しても残りの後処理は続ける | [音声リソース管理](../app/services/audio/audio.ts)、[回帰テスト](../app/services/audio/audio.test.ts) | 実 backend で明示破棄までメーターとフェーダーが残ることを確認。アプリ側の削除・破棄失敗・attach 失敗は単体テストで確認。製品 UI での反復操作・長時間計測は未実施。S02 の RPC wrapper 回収不足とは別 |

## Spout・NDI

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| P01 | 修正済み | 名前・寸法・形式が同じでも共有 handle が変われば texture を開き直す | [win_spout_sender_has_changed](../native/obs-bridge/plugins/spout/source/win-spout-source.cpp) | 2026-11-25、修正前は消失を挟まない赤→緑の差し替え後も約2秒間の40サンプルすべてが旧赤。修正後は [合成映像テスト](../native/obs-bridge/tests/plugins-media.cpp) で設定の再適用なしに緑へ切り替わることを確認。実外部 sender の再起動は未確認 |
| P02 | 修正済み | 共有 texture を開けた場合だけ初期化済みにする。open 失敗後は設定された間隔と250 msの長い方で再試行する | [win_spout_source_init](../native/obs-bridge/plugins/spout/source/win-spout-source.cpp) | 2026-11-25、修正前は初回 open 失敗後に有効 handle を公開しても約2秒間の40サンプルすべてが黒。修正後は無効 handle が続く場合の再試行と頻度上限、有効 handle 公開後に設定の再適用なしで復帰することを合成映像テストで確認。通常の切断・再接続も合格 |
| P03 | 確認 | NDI 未対応 FourCC はログのみで処理を続け、再利用 frame の旧 format のまま出力し得る | [ndi_source_thread_process_video2](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 未対応形式のフレームを拒否し、次の対応形式へ復帰する試験 |
| P04 | 条件付き | NDI I420/NV12 分岐は plane 0 のみ設定し、必要な追加 plane/stride を設定しない。受信設定で実際にこれらが返る条件は未確認 | [ndi_source_thread_process_video2](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 固定 NDI API の返却形式契約を確認し、到達可能な形式の plane を試験 |
| P05 | 確認 | NDI video filter の destroy は graphics context を取得せず stage surface / texrender を破棄する。公式 libobs の source destroy callback は graphics context を自動取得しないため、GPU resource の破棄が実行されない経路がある | [ndi_filter_destroy](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp)。OBS 原典 `libobs/obs-source.c`、`libobs/graphics/graphics.c`、`texture-render.c` | filter 作成・描画・削除の反復で resource 解放と graphics 診断を確認 |
| P06 | 確認 | NDI video filter は `gs_stagesurface_map` の失敗を確認せず、map 先を memcpy に使う。直前に pointer を null に戻すため map 失敗で不正アクセスへ進む経路がある。サイズ変更時も旧 mapped surface を先に破棄し、その後新 surface を unmap する | [ndi_filter_offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp)。OBS 原典 `libobs-d3d11/d3d11-subsystem.cpp` | map/create 失敗の frame 解放・送信抑止、mapped 状態での resize を試験 |
| P07 | 確認 | NDI output は sender 作成または data capture 開始失敗後の cleanup が不足。`started=false` では stop が戻り、destroy も sender / I444 変換 buffer を解放しない。再 start で pointer を上書きし得る | [ndi_output_start / stop / destroy](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp) | 失敗後 destroy・再 start の sender/buffer 解放を試験。製品の通常配信経路はこの output を選んでいない |
| P08 | 確認 | NDI output は FPS を double から `int(fps * 100)/100` に変換し、分数 FPS を正確に伝えない。例: 24000/1001 が 2397/100 になる | [ndi_output_rawvideo](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp) | OBS の分子・分母を保持し、24000/1001・30000/1001 等の送信 metadata を確認 |
| P09 | 確認 | NDI filter の sender 再作成、stage surface 作成、video output open/connect の戻り値を確認せず通常処理を継続する。sender null を送信 API に渡すなど、初期化失敗を利用者へ報告しない経路がある。SDK が null をどう処理するかは未確認 | [ndi_filter_update / offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp) | 段階ごとの失敗を注入し、callback 登録・frame lock・送信を開始しないことを確認 |
| P10 | 確認 | NDI video filter の専用 video output は寸法変更時だけ再作成される。一方 tick は現在の FPS を更新し、送信 metadata はその新 FPS を使うため、同寸法で FPS を変更すると専用 output の cadence と申告 FPS が不一致になる | [ndi_filter_tick / raw_video / offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp) | 同じ解像度で30→60 FPS等へ変更し、output info・送信頻度・metadata の一致を確認 |
| P11 | 確認 | NDI receiver / framesync 作成失敗は worker の loop を break するが running=true を残して終了する。thread_start は running.exchange(true) で戻るため、KEEP behavior では通常の設定変更・再 activate だけで受信を再開できない。明示 stop（送信元を空にする等）→start が必要で、source は残り失敗はログのみ | [ndi_source_thread / thread_start / thread_stop / update / activated](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 作成失敗→同一 source 復帰を注入し、thread 生存・終了済み join・再試行を確認。単なる sender 未接続の100ms待機とは別 |
| P12 | 確認 | NDI output の I444→UYVY は単一 conv_buffer を次の async send 呼出しより前に上書きする。SDK の保持契約は次の送信等の同期イベントまで再利用を禁止するため、前 frame の非同期読取と競合し得る。他形式も借用 OBS frame を async に渡したまま callback を返し、再利用前の同期を保証していない | [ndi_output_rawvideo](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp)、[SDK async send 契約](../native/obs-bridge/plugins/ndi/source/lib/ndi/Processing.NDI.Send.h)。OBS 原典 `media-io/video-io.c` | 遅延 SDK reader で次 frame 変換前の同期・buffer の保持を確認。filter は同期 send_send_video_v2 を使うため同じ所見に含めない。通常製品配信ではこのNDI outputを選ばない |
| P13 | 条件付き | NDI output の I420/NV12 は OBS frame の data[0] と先頭strideだけを送るが、SDKは直後の連続planeを期待する。固定OBSの video_frame_init は各plane末尾を32 byte境界に揃えるため、plane_sizeが32の倍数でない寸法ではpaddingを色planeとして読む。例: 852×482 は保存時の4×2丸め条件を満たすがY plane末尾に24 byteの差がある | [ndi_output_rawvideo](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp)、[SDK FourCC 配置](../native/obs-bridge/plugins/ndi/source/lib/ndi/Processing.NDI.structs.h)。OBS 原典 `media-io/video-frame.c`、`util/bmem.c` | 非標準寸法のplane offsetと送信画素を検証。1920×1080等のpaddingが出ない条件と区別し、packed copyまたは形式変換を検討 |
| P14 | 条件付き | Timestamp同期ではaudio v2/v3・video v2のtimestampをsentinel判定せずsigned int64のまま100倍し、その後uint64へcastする。SDKの未定義timestampはINT64_MAXなので、該当frameでcast前にsigned overflowとなる。framesyncのtimestamp単調増加判定も一度INT64_MAXを記録すると以降の同値/小さいtimestampを落とす。既定SourceTimecode同期と通常modern senderには一般化しない | [process_audio2 / audio3 / video2 / receiver loop](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp)、[SDK timestamp契約](../native/obs-bridge/plugins/ndi/source/lib/ndi/Processing.NDI.structs.h) | SDKが挙げる旧sender等で未定義timestampが届く条件を確認し、fallback/拒否と正常frameへの復帰を試験。BigIntによる範囲照合はC++実行・実Runtime再現ではない |
| P15 | 条件付き | receiverはallow_video_fields=true、低帯域等ではfastestを選ぶが、process_video2はframe_format_typeを参照せずxres/yres/dataを通常OBS frameとして渡す。SDKが定義する個別fieldの偶奇情報を保持・再構成する処理がなく、framesync無効のfield senderで正しいprogressive化を保証しない。framesync有効経路はprogressiveを明示要求するため分離 | [receiver / process_video2](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp)、[SDK fields契約](../native/obs-bridge/plugins/ndi/source/lib/ndi/Processing.NDI.Recv.h)、[frame format定義](../native/obs-bridge/plugins/ndi/source/lib/ndi/Processing.NDI.structs.h) | field_0/field_1/interleavedの返却寸法・時刻とOBS入力を比較。通常progressive成功をfield受入としない。OBS側の手動deinterlace設定が個別field再構成を代替するかも別途確認 |

## プロパティ・参照寿命・Motion

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| S01 | 修正済み | チェック付きグループを bool に変換する際も、通常のプロパティと同じく `longDescription` を文字列で返す。旧実装では NDI の PTZ などでこれが欠け、facade が応答を拒否してセッションを閉じていた | [Properties](../native/obs-bridge/src/source-properties.cpp)、[validDescriptor](../app/obs/source-properties.ts)、[PTZ group](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | [実 libobs と facade の回帰テスト](../native/obs-bridge/tests/source-facade.test.cjs)で、同じチェック付きグループを持つ Stinger の設定取得と、その後の RPC 成功を確認。NDI / CUSTOMCAST の製品 UI は未確認 |
| S02 | 確認 | main RPC registry は wrapper を強参照し、isLive は JS handle の存在だけを見る。properties に release 経路がないほか、Filter.release・Transition.release・Fader/Volmeter.destroy は handle を消さず、同じ scene item を指す別 wrapper も他 wrapper の remove で無効化されない。native が既に解放済みでも pruning できず10000件の上限に達し得る。子窓終了時の registry 解放もない | [register / isLive](../app/obs/reference-rpc.ts)、[properties](../app/obs/source-properties.ts)、[filter](../app/obs/source-facade.ts)、[audio](../app/obs/audio-facade.ts)、[scene](../app/obs/scene-facade.ts)、[transition](../app/obs/transition-facade.ts)、[hasHandle](../app/obs/bridge-session.ts) | 実 facade/RPC＋mock transport で filter.release / fader.destroy / volmeter.destroy を反復し、各9999 wrapper後（root含む10000件）に reference_limit を確認。同一 item の別 wrapper が live のまま残ることも確認。native resource leak と JS registry leak を区別 |
| S03 | 条件付き | Motion は描画開始時に private duplicate scenes / item list を作り、transition_stop で解放するが destroy は本体の bfree のみ。公式 libobs の破棄時 `obs_transition_clear` は plugin の transition_stop を呼ばないため、途中破棄では private scenes/list が残る経路がある | [motion_transition_video_render / stop / destroy](../native/obs-bridge/plugins/motion/source/motion-transition.c)。OBS 原典 `libobs/obs-source.c`、`obs-source-transition.c` | transition 中の差替え・削除・終了で実際の最終 release 到達条件と scene/list 解放を確認。通常完了の stop と区別 |
| S04 | 改善候補 | native source registry の weak reference / ID / font metadata は source の最終破棄後も backend 終了まで保持される。strong source を保持するとは限らないが、source/filter/duplicate の反復生成で dead registry が増える。private font 登録を終了まで保持する設計とは区別する | [Register / Source / source.release / Stop](../native/obs-bridge/src/backend.cpp) | 長時間の生成・削除で registry とメモリを計測。生存中の借用 wrapper を壊さず dead weak entry を回収する方針を検討 |
| S05 | 条件付き | FRAME_RATE property を list に変換し値を JSON文字列にするが、フォーム保存はその string を source settings に直接書く。libobs の FPS getter は numerator/denominator の object を期待するため round trip しない。range は最大値だけ提示し option も保持しない。今回読んだ製品プラグインに、この property の実使用は見つからなかった | [Properties](../native/obs-bridge/src/source-properties.cpp)、[setPropertiesFormData](../app/components/obs/inputs/ObsInput.ts)、[UpdateSource](../native/obs-bridge/src/backend.cpp)。OBS 原典 `libobs/obs-data.c` | 該当 property を持つ source の到達可否を確認し、object/option の読取・保存契約を試験。全 webcam FPS 設定の不具合とは一般化しない |
| S06 | 確認 | transition 型変更は旧 manager の destroy・旧 transition の release を先に行う。replacement の create / manager 作成が失敗すると、state と辞書に旧型・解放済み wrapper が残り、設定表示・次の切替・保存等が失敗し得る。replacement 作成後の manager 失敗時は新 source を release するが旧状態は復元しない | [changeTransitionType / getSettings](../app/services/transitions.ts)、[TransitionsNode.save](../app/services/scene-collections/nodes/transitions.ts) | replacement 各段階の失敗で旧 transition の継続利用または明示した無効状態を確認。create 自体の正常系成功と区別 |

## コレクション・永続化・復元

この領域は libobs 自体の API 誤用ではなく、製品の source/scene 状態と保存・復元を結ぶ経路。
native 設定の保存とは別の app-owned JSON / FileManager を対象にする。

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| C01 | 確認 | 終了時の `flushAll` は Promise 配列をそのまま await し、各 I/O の完了を待たない。さらに書込中の file は `flush` が即 return するため、Promise.all だけへの変更でも既存書込は待てない。`write` / collection save も disk 完了を返さず、dirty のまま shutdownComplete に進み得る | [write / flushAll / flush](../app/services/file-manager.ts)、[shutdownHandler](../app/services/app/app.ts)、[writeDataToCollectionFile](../app/services/scene-collections/state.ts) | pending 書込で flushAll が完了し dirty/locked が残ることを mock probe で確認。終了時は進行中 I/O と再試行まで drain し、失敗を終了呼出し元へ伝える契約を検討 |
| C02 | 確認 | FileManager の read retry が再帰呼出しの戻り値を return しない。最初の read/JSON 検証だけ失敗し再試行が成功しても、外側が初回の空文字または不正 JSON を cache へ上書きする。cache hit は validateJSON を再実行しないため、その後も壊れた値が返る | [read](../app/services/file-manager.ts)、[readCollectionFile](../app/services/scene-collections/state.ts) | 初回失敗→次回正常 JSON の mock probe で、空文字が返り cache に残ることを確認。read 失敗と JSON 検証失敗の両方、backup fallback を試験 |
| C03 | 確認 | SourcesNode.save は reject を渡さない Promise 内で hotkeys.save().then を実行する。callback 内の source/save/settings/filter 等の例外が外側 Promise に伝わらず、unhandled rejection と save の永久 pending になる。同型が ScenesNode.saveItem / SceneItemsNode.save 等にもあるため、collection 切替・保存・終了が待ち続け得る。終了 acknowledgement は10秒 timer を解除し、その後の完了期限がない | [SourcesNode.save](../app/services/scene-collections/nodes/sources.ts)、[ScenesNode.saveItem / loadItem](../app/services/scene-collections/nodes/scenes.ts)、[SceneItemsNode.save / load](../app/services/scene-collections/nodes/scene-items.ts)、[shutdown acknowledgement](../main.js) | getObsInput 不在を注入した実コード mock probe で rejection 1件と caller 未完了を確認。全 async chain の失敗伝播と終了の期限を試験。実製品の hang 再現とは区別 |
| C04 | 確認 | collection deload は transition・scene・source 解放を1つの try で行い、途中例外で後続を飛ばして log のみで続行する。collectionLoaded=false にしたまま次 collection を構築するため、旧 scene/source/channel が残り新状態と混在し得る。また開始後の save 失敗は load の try 外で、finishLoadingOperation に届かない | [load / deloadCurrentApplicationState](../app/services/scene-collections/scene-collections.ts)、[deleteAllTransitions](../app/services/transitions.ts) | transition 解放・旧 collection 保存の各段階に失敗を注入し、次 collection へ進む条件・loading/TCP/autosave の復旧を確認。E05 の終了経路とは別 |
| C05 | 確認 | 部分読込失敗や未対応 node/新 schema の警告があっても collectionLoaded=true とし通常 autosave を有効にする。save は現状の source/scene だけを再構築するため、読めなかった source/filter/未知 node 等を元 JSON から落として上書きし得る。読込直後の .bak は原文だが、次回正常に読める削減済み main を読むと .bak も置換される | [readCollectionDataAndLoadIntoApplicationState / enableAutoSave / save](../app/services/scene-collections/scene-collections.ts)、[RootNode](../app/services/scene-collections/nodes/root.ts)、[SourcesNode](../app/services/scene-collections/nodes/sources.ts) | 未導入 plugin・新形式警告→60秒 autosave→再起動で原文・backup の保持を確認。部分復元の継続方針と原文保護を分離。警告ダイアログがある点は保持 |
| C06 | 確認 | manifest 主ファイルと backup の両方が読めない場合、報告後も初期の空 state を両方へ flush する。構造不正で checkAndRecoverManifest が undefined を返した場合は例外にならず backup 読込を試さない。その後新 collection 作成へ進み、既存 collection JSON は残っていても一覧と復旧用 manifest を失い得る | [loadManifestFile / _loadManifestFile / checkAndRecoverManifest](../app/services/scene-collections/state.ts)、[initialize](../app/services/scene-collections/scene-collections.ts) | JSON parse 失敗と構造不正を分け、主/backup の組合せで原文保存と collection 発見を確認。既存 collection JSON 自体の削除とは断定しない |
| C07 | 確認 | scene filter の読込は ScenesNode.loadItem から await せず呼び、子loadErrorsを親へ収集しない。source/scene/scene itemのhotkeysも子errorsを親へ集約せず、RootNodeの部分読込警告へ載らない（root直下のgeneral hotkeysは集約する）。ArrayNodeのafterLoad callback例外もconsoleだけで、scene item復元失敗が親errorsへ残らない。非同期Promise拒否がpendingになる問題はC03へ分離 | [ScenesNode.loadItem](../app/services/scene-collections/nodes/scenes.ts)、[SceneFiltersNode](../app/services/scene-collections/nodes/scene-filters.ts)、[SceneItemsNode.load](../app/services/scene-collections/nodes/scene-items.ts)、[SourcesNode.load](../app/services/scene-collections/nodes/sources.ts)、[ArrayNode.load](../app/services/scene-collections/nodes/array-node.ts)、[RootNode.load](../app/services/scene-collections/nodes/root.ts) | filter.addとhotkey.add失敗の実コードmockで子errors=1 / 親errors=0を確認。source filterとgeneral hotkeysの明示的集約は維持し、全子nodeとcallbackの警告・復元完了待ちを試験 |
| C08 | 確認 | collection の duplicate は指定 ID の JSON を新 ID に copy した後、insertCollection が現在の application state を同じ新 ID へ保存して上書きする。非アクティブ collection の一覧から複製すると、選んだ collection ではなく現在開いている内容の複製になる。失敗時に autosave を再開する finally もない | [duplicate / insertCollection](../app/services/scene-collections/scene-collections.ts)、[一覧からの複製](../app/components/studio/EditableSceneCollection.vue.ts) | 実コードの2 method を抽出した mock probe で inactive 指定の copy が active 状態で置換されることを確認。異なる2 collection の UI 複製と保存失敗後の autosave を試験 |
| C09 | 確認 | load/create/save に排他・世代判定がなく、startLoadingOperation は進行中 async save を drain しない。save は開始時 ID を保存先に使うが完了時に activeCollection を読み直して別 ID の modified を更新し得る。RootNode.save は source→scene→transition を await しつつ現在の service を読むため、切替を挟む snapshot は別世代の混合になり得る | [load / save / startLoadingOperation / enableAutoSave](../app/services/scene-collections/scene-collections.ts)、[RootNode.save](../app/services/scene-collections/nodes/root.ts)、[makeActive](../app/components/studio/EditableSceneCollection.vue.ts)、[公開load API](../app/services/scene-collections/scene-collections-api.ts) | 実 method mock probe で B/C load が並行してBが後から完了しても active=C、A保存の完了時にBをmodified更新、RootNode.saveがA sources/B scenesを混合することを確認。通常UIのloading gateと区別し、公開API、開始済みautosave、保存中終了で世代整合を試験 |
| C10 | 確認 | Scene.addSourcesは全native item追加後にfrontend nodeを登録する。compatibility addItemsの途中でthrowすると既に作成したnative itemを戻さず、frontendには未登録のまま残る。属性復元の途中失敗でも後続native itemは作成済み。native addのnullはwarning/continueで復元errorsへ載らない。保存はfrontend nodeを使うためnativeとの不一致を永続化できない | [Scene.addSources](../app/services/scenes/scene.ts)、[addItems](../app/obs/compatibility-helpers.ts)、[SceneItemsNode](../app/services/scene-collections/nodes/scene-items.ts) | 実method/helper mockで2件目失敗後native item=1 / frontend=0を確認。native作成・属性適用の各段階失敗でrollbackと警告を試験。C07の親警告集約不足と区別 |
| C11 | 確認 | source登録はoutput channelとfrontend stateを設定してからproperties managerを構築する。ctor等がthrowしてもchannel/state/native作成参照を戻さず、manager辞書に未登録のため通常getObsInputで回収できない。createSceneもnative作成→ADD_SCENE→source登録の途中失敗を戻さない。SourcesNodeの登録後configure失敗は警告を記録するが部分変更を保持 | [createSource / addSource / removeSource](../app/services/sources/sources.ts)、[createScene](../app/services/scenes/scenes.ts)、[SourcesNode.load](../app/services/scene-collections/nodes/sources.ts) | 実addSource mockでmanager ctor失敗後もstate/channelが残りrelease=0を確認。scene/source作成段階別の失敗で所有権・登録・cleanupを検査。既存removeSourceのwarningを無通知と扱わず、deload不足C04とは別の作成transactionとして対応 |

## 出力・イベント・製品側の異常処理

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| O01 | 確認 | appのreplay保存は先にSavingへ変更し、同期例外はrunObsOpが報告して握り戻すだけ。さらにnativeのsave procedureはactive/writing/encoder paused条件を満たさないと要求を無通知で拒否するが、proc_handler_call成功はprocedure呼出し成功であり受理を保証しない。受理しても次encoded packetでsnapshotを作る前のforceStop/encoder errorでrequestedを消し保存completionを出さない。completionやstop等の状態signalが届かない場合Savingが残る。非同期writing_errorには復帰処理がある | [saveReplay / handleOBSOutputSignal](../app/services/streaming/streaming.ts)、[runObsOp](../app/util/sentry-obs-breadcrumb.ts)、[output.saveReplay](../native/obs-bridge/src/outputs.cpp)、[Replay save procedure / Data / Stop](../native/obs-bridge/src/replay-output.cpp) | 同期拒否・無通知不受理・要求受理後のpacket前停止と通信断でUI状態を確認。通常UIのRunning gateとnative状態競合/API呼出しを分離。stop signalが届く場合を永久Savingと一般化しない |
| O02 | 確認 | replay の保存中停止は native が許容し、stop 後にも wrote / writing_error が届き得るが app は両 signal を無条件 Running にする。実際には停止済みでも Offline→Running に戻り、再 start を拒否・保存は output_inactive になる。native の保存/停止試験はファイル完了を確認するが製品状態までは検査しない | [handleOBSOutputSignal](../app/services/streaming/streaming.ts)、[Replay::Data / Save / Stop](../native/obs-bridge/src/replay-output.cpp)、[stop during save fixture](../native/obs-bridge/tests/outputs.test.cjs) | 実 handler mock probe で stop→wrote の Offline→Running を確認。通常UIはSaving中の手動停止を抑止するため直接停止/外部異常と区別。保存中に配信終了した場合はKeepReplayBufferStreamStops=falseでも停止判定がRunning限定でskipされる点も確認 |
| O03 | 条件付き | LocalSettings は fragmented_mp4 / fragmented_mov をmp4 / movの拡張子へ変換するだけで、fragment用muxer optionsを追加しない。録画/replayのmuxerへ元の識別子が渡らず、custom optionsがなければ通常の非fragment形式になる。現フォームに該当選択肢はないため保存config等からの到達条件に限定 | [LocalSettings](../native/obs-bridge/src/outputs.cpp)、[Replay::Mux](../native/obs-bridge/src/replay-output.cpp)、[Output forms](../native/obs-bridge/src/settings.cpp) | 受理する形式名と保証する形式を一致させ、fragment boxを実ファイルで確認。通常mp4/movの既存成功をfragment形式の受入と扱わない |
| E01 | 確認 | 切断判定の正規表現は `Backend disconnected` 完全一致だが native transport は診断 suffix 付きで投げ、timeout 文言も対象外。その最初の失敗は健康サービスで切断として認識されない。session は閉じるため、次の polling で `Backend session is closed` を受ければ認識する。永久無通知とは断定しない | [isObsBackendIpcLostMessage](../app/util/obs-ipc-error.ts)、[Connection::Request](../native/obs-bridge/src/transport.cpp)、[getState](../app/services/performance/performance.ts) | 実際の native エラー形と code を使う試験。初回検知と次回 polling による遅延検知を分ける |
| E02 | 確認 | Outputs 内部の queue overflow / callback 例外は failed を立てるが、外側 EventQueue のような backend 終了通知に直結せず、次の操作へ `output_events_failed` を返す。BridgeSession はこの code で close せず、健康サービスも切断と判定しないため、output signal を失ったまま製品状態が残り得る | [Enqueue / Callback / Check / GetPerformanceCounters](../native/obs-bridge/src/outputs.cpp)、[request](../app/obs/bridge-session.ts)、[切断判定](../app/util/obs-ipc-error.ts) | 内側 output queue の失敗を注入して健康通知・UI・停止/終了を確認。外側 queue の fail-closed と区別 |
| E03 | 条件付き | SourceEvents の worker は snapshot/vector/JSON 作成等を外側で catch しないため、allocation 例外が thread から脱出すると backend terminate に至る。一方 publish 例外は generation を消して通知なく購読を止める。正常な外側 queue overflow は別途強制終了処理がある | [Run / Created](../native/obs-bridge/src/source-events.cpp)、[EventQueue](../native/obs-bridge/src/event-queue.hpp) | allocation/publisher 失敗注入で worker の失敗方針・健康通知を確認。通常操作の再現済み crash として扱わない |
| E04 | 確認 | child→main の bridge RPC timeout は一律10秒だが、owner の substream.start/stop のrequest期限は60秒、nativeの既存出力drain期限は45秒。10秒を超える正常な停止で child は owner_unavailable を受け、owner は処理を継続し結果応答は破棄される。child の失敗表示と実際の出力状態が分かれ得る | [IPC 中継](../main.js)、[NativeBridgeTransport.request](../app/obs/native-transport.ts)、[Substream::Shutdown](../native/obs-bridge/src/substream.cpp) | main/child の停止遅延を注入し deadline と実状態を確認。timeout 後の無条件 retry は二重操作になるため避ける |
| E05 | 確認 | app の通常終了は広い try 内で collection 保存・解放等を行い、途中例外で残りの callback 解除と IPC.disconnect を飛ばすが finally は shutdownComplete を送る。renderer が閉じれば job により backend は強制終了するため、backend の graceful Stop と録画/replay 終端処理を実行しない経路がある | [shutdownHandler](../app/services/app/app.ts)、[shutdownComplete](../main.js)、[Connection::Close](../native/obs-bridge/src/transport.cpp) | collection 保存・transition 解放等の段階別失敗で、保存失敗通知と独立した backend cleanup を確認。正常終了の既存成功とは別 |
| E06 | 条件付き | AudioMeters の Batch/JSON 作成等の例外は worker が catch して stopped=true にするが、ログ・失敗イベント・全体の健康状態へ通知しない。performance polling は meter 状態を参照しないため、backend が動いたまま meter 更新だけ止まり得る。後続の meter 操作は session_closed / Audio meters are stopped を返すが、BridgeSession を閉じず現行切断判定の文言にも一致しない | [PublishLoop / Operation](../native/obs-bridge/src/audio-meters.hpp)、[Sample](../native/obs-bridge/src/performance.cpp)、[request](../app/obs/bridge-session.ts)、[切断判定](../app/util/obs-ipc-error.ts) | allocation 例外等を注入し meter 停止の健康通知を確認。外側 EventQueue overflow による backend 強制終了は別経路であり、これを無通知停止と一般化しない |
| E07 | 条件付き | Substream signal callback は文字列割当等の例外をcatchして何も通知しない。stop時にstatus/error更新で失敗するとstopSeen=trueの設定まで届かず、実outputがinactiveでもShutdownが期限まで待ち、output_shutdown_timeoutになる経路がある。参照保持でUAFを避ける設計自体とは別 | [Callback / Shutdown / Status](../native/obs-bridge/src/substream.cpp) | callback内allocation失敗を注入し、失敗状態の報告と停止事実の保持を確認。通常接続失敗とOOM条件を区別 |

## OSN撤去後の整理・改善候補

2026-11-19追加。上の不具合66件とは別の整理台帳で、件数には含めない。
bridgeのみになったことで削れる残骸と、今も製品が使う互換契約を分ける。
「候補」は削除済み・仕様変更承認済みを意味しない。今回は文書化のみで、製品コードは変更していない。
以下の未使用判定はrepository内の呼出し検索に基づく。外部利用や動的なproperty参照の保証ではない。

### 調査順序・カバレッジ管理

不具合監査の初回一巡と、整理候補の網羅確認は別作業。整理監査は**repository内の静的一巡を完了**した。
ここでの完了は入口・有限inventory・所有/保存/失敗/終了経路の照合と、候補または維持/保留理由の記録を指す。
全行の読了、外部利用の不存在、全動的fieldの実値、削除の安全性を保証するチェックリストではない。
対象は製品呼出し→公開型/facade→owner/child RPC→native dispatch→公式OBS/pluginの順に追い、
逆方向にnative operationとexportの利用先も照合する。文字列検索の不一致だけで未使用と決めない。

| 順 | 領域・主な対象 | 最終状態・記録済み候補 | 維持する確認境界 |
| --- | --- | --- | --- |
| 01 | [起動](../app/app.ts)、[main](../main.js)、[loader](../app/obs/product-loader.ts)、[runtime owner](../app/obs/runtime-owner.ts)、[終了](../app/services/app/app.ts) | 静的一巡済み。入口・owner・正常終了・主要失敗枝と例外unwind、子窓cleanup全明示登録元を照合。R05/R06/R11/R17/R31/R32 | 再起動/HMRの実到達、native Start/Stopの失敗注入は動的未検証。通常unwindとfatal/強制終了を区別 |
| 02 | [公開API](../obs-api/obs-api.d.ts)、[facade群](../app/obs)、[RPC](../app/obs/reference-rpc.ts)、[transport](../native/obs-bridge/src/transport.cpp)、[protocol](../native/obs-bridge/src/backend-protocol.cpp) | 静的一巡済み。17型/10wrapper/105operation/150enum値を分類。R03/R04/R11/R18/R21 | 外部利用、signature/意味一致、長期参照寿命は受入保留。callback/owner限定/例外伝播を維持 |
| 03 | [設定](../app/services/settings)、[映像設定](../app/services/settings-v2/video.ts)、[設定UI](../app/components/settings)、[native settings](../native/obs-bridge/src/settings.cpp) | 静的一巡済み。全固定category、動的schema生成/検証/保存、専用ownerとnested音声を記録。R01/R02/R07/R09/R10/R25/R28/R30/R38 | GPU/device/service実field、保存失敗後のUI/実context、外部音声engineの動的受入 |
| 04 | [source管理](../app/services/sources)、[properties UI](../app/components/obs)、[native properties](../native/obs-bridge/src/source-properties.cpp)、[cache](../native/obs-bridge/src/source-cache.cpp) | 静的一巡済み。type/manager/property変換/modified/button/device/create/update/removeを照合。R12/R15/R19/R22/R24/R26/R29 | 外部plugin保存ID/並行変更、実device/動的list/cancel競合 |
| 05 | [scene](../app/services/scenes)、[collection](../app/services/scene-collections)、[importer](../app/services/obs-importer.ts)、[transition](../app/services/transitions.ts) | 静的一巡済み。復元/複製/folder/order/selection/preset/管理UIと非同期失敗を記録。R03/R13/R20 | 部分rollback、実UI競合、共有nested sourceと保存復元。native groupと製品folderを区別 |
| 06 | [audio](../app/services/audio)、[fader](../native/obs-bridge/src/audio-faders.cpp)、[meter](../native/obs-bridge/src/audio-meters.hpp)、[hotkeys](../app/services/hotkeys.ts)、[Windows addon](../native) | 静的一巡済み。23action/保存/登録/未知entity、nested detector、font/key/color所有を記録。R04/R28/R29/R30 | 実OS登録/押下中切替、meter長期寿命、実font/device失敗 |
| 07 | [display](../app/services/video.ts)、[native display](../native/obs-bridge/src/displays.cpp)、[performance](../app/services/performance/performance.ts) | 静的一巡済み。15操作/DOM/DPI/窓閉鎖/snapshot/poll/健康通知を照合。R08/R12/R27 | 全DPI/layout・切断・遅延・閉鎖競合を実測。fallbackを無計測で削らない |
| 08 | [streaming](../app/services/streaming)、[outputs](../native/obs-bridge/src/outputs.cpp)、[replay](../native/obs-bridge/src/replay-output.cpp)、[substream](../app/services/substream) | 静的一巡済み。start/stop/save/split/encoder/service/signalと共有/独立所有を照合。R10/R20/R30 | codec/container/GPU/実接続/保存停止競合。旧secondaryと現substreamを区別 |
| 09 | [管理plugin](../native/obs-bridge/plugins)、[adapter](../native/obs-bridge/src/obs-adapter.hpp)、[private font](../native/obs-bridge/src/private-fonts.hpp) | 静的一巡済み。全4provider/SDK/deploy/source/locale/licenseを分類。R14/R22/R26/R35/R36 | RTVC内部/外部Runtime/実sender/VST/長期運用は未受入 |
| 10 | [setup/build/stage/package](../native/obs-bridge/scripts)、[CMake](../native/obs-bridge/CMakeLists.txt)、[launcher/release](../bin)、[依存](../package.json) | 静的一巡済み。script/recipe/registry/package/生成asset入口を照合。R05/R06/R14/R16/R32/R33/R37 | fresh provenance/package/installation/hosted CI。旧値拒否guard・歴史receiptを維持 |
| 11 | [診断](../app/util)、[backend crash](../main-process/bridge-crash.js)、[E2E](../test)、[native tests](../native/obs-bridge/tests)、[CI](../.github/workflows) | 静的一巡済み。error/健康/local dump/fixture/mocks/runner/CI差を分類。R06/R11/R23/R34 | 故障注入、skip/未接続suite、実製品通知。raw log取得/送信はしない |
| 12 | [文書](../docs)、[i18n](../app/i18n)、製品assetと横断逆引き | 静的一巡済み。1419locale key、全plugin locale/license、media65/vendor3/N Voice30/生成media32を分類。R06/R22/R33/R36/R39 | 動的consumer/外部保存pathの削除可否、翻訳品質、fresh出力は保留 |

各領域を「静的一巡済み」へ変える条件は、(1)対象ファイル/入口の列挙、(2)製品とnativeの双方向対応、
(3)正常/途中失敗/終了/保存復元の確認、(4)候補・維持理由・未確認境界の記録。
testや原典を読んだだけで実行済み・実機確認済みとはしない。
新しい対象が見つかったらこの表の該当領域へ戻し、既存IDと同じ原因なら追記する。
最後にexport・operation・script・plugin inventoryを再走査し、説明の付かない対象が残らないことを確認する。
これでrepository内の静的調査の終了を判断するが、全不具合・外部利用・実機の網羅保証とはしない。

追加読解は12領域すべてへ展開し、末尾の「最終逆引き・終了判定」で残っていたinventoryを照合した。
上表は最終状態。経路別記録の追加時点と最終逆引きの証拠は以下へ分けて残す。
全memberは宣言/実装/RPC公開/製品直接利用の有無を分類し、動的fieldは生成・検証・保存の契約まで追った。
実値や外部利用の未確認を削除可能と読み替えず、保留理由と受入条件へ分離した。

#### 01 起動・終了・所有者の照合記録（2026-11-19）

| 経路 | 読解した接続・結果 | 整理候補 / 維持理由 / 残り |
| --- | --- | --- |
| 通常start/channel/dev | [package scripts](../package.json)→[自動channel](../bin/start-with-auto-env.js)または[start-bridge](../bin/start-bridge.js)→[withDevelopmentStage](../native/obs-bridge/scripts/obs-bridge-package.js)→spawnSync Electron。stageは検証して環境へ設定し、leaseはfinallyで解除 | R05以外は起動に必要。選択済みbuild/stageを使いbuild/downloadしない境界と旧backend拒否を維持。launcherのlease保持testは読解のみ、今回未実行 |
| packaged main | [main](../main.js)→[bridge-runtime](../native/obs-bridge/runtime/bridge-runtime.cjs)がpackage metadata/manifest/全assetを検証し環境を上書き。mainはWindows addon、local log/dump、renderer監視を準備 | 検証とmandatory addonは維持。renderer側再検証との重複はR32。backend log/dumpとElectron crashReporterのURLは別所有で、旧init引数と一括削除しない |
| main renderer import / host | [obs-api](../obs-api/index.js)→[loader](../app/obs/product-loader.ts)→[runtime owner](../app/obs/runtime-owner.ts)。import時に検証/addon load/RPC listenerを設置し、facade proxyはlazy。AppのIPC.hostで初めて[transport](../app/obs/native-transport.ts)を生成/spawn | import時のbackend起動回避は必要。IPC_UUIDはmainが生成しHost内のuri照合に使うが、OSN named pipeのendpointではない。R11のSTILL_RUNNING説明は前回obs64プロセスではなく同一Hostのcurrent sessionが発生元。未使用uriと即断しない |
| backend初期化 | [App](../app/app.ts)→SetWorkingDirectory→initAPI→[backend Start](../native/obs-bridge/src/backend.cpp)。host成功はprocess/session作成であってlibobs初期化成功ではない。Startはverified runtime一致、Qt/DLL探索、obs_startup、config/video/audio/module/service等を準備 | R17の旧引数・二段階working directoryを整理可能。libobs init返り値以外に例外応答もある。Appのhost tryとapiResult分岐の間/以後の例外を統合扱いにする候補はR31。全allocation失敗でのcleanup保証は未一巡 |
| child/one-off | loaderのmainWindow=falseは[child RPC](../app/obs/product-rpc.ts)だけを生成。child定数/exportはlocal/lazy、root取得はownerへ中継。[main relay](../main.js)がsender/mainFrameを検査し、ownerのみ応答可能。child disconnectはrootを捨てるだけ | ownerを増やさない・childからhost/destroy不可を維持。root/member許可・参照回収は02/S02で追跡。RPC installの解除関数をloaderが保持しない点はR31。HMR時listener重複の実到達は未確認 |
| 通常終了 | main close→shutdown request→renderer acknowledge→300ms後に[App shutdown](../app/services/app/app.ts)。child/one-off、collection、transition/video、file flush、signal解除→IPC.disconnect→lifecycle destroy→backend Stop→transport close→shutdownComplete→main close | C01/C03/E05の保存drain・期限・途中失敗を既存IDへ統合。native Stopはoutput/substream→display/audio/source/video→Qt destroy queue→obs_shutdownの順で、削除可能な残骸ではない。旧InitShutdownSequence skip説明はR06/R17へ。現在の同APIはcallback停止なのでその説明のまま終了順を決めない |
| 異常終了/切断 | [Host](../app/obs/compatibility-host.ts)はclosed sessionをdetach。lifecycle destroyはfinallyでclose。[native Connection](../native/obs-bridge/src/transport.cpp)はjob terminate/handle/thread回収、env cleanup hookもある。[renderer監視](../main-process/bridge-crash.js)は再起動選択後app.exit | 強制終了の最後の保証は必要だがgraceful Stopとは別。ownerのfresh session生成可能なunit testは製品の自動復旧実装を意味しない。backend切断通知はE01等、renderer異常監視と区別 |
| 再起動/子窓cleanup | [App relaunch](../app/services/app/app.ts)はElectron app.relaunch/quit、[WindowsService](../app/services/windows.ts)はchild cleanup invokeとone-off closedを待つ。開発launcherはElectronの終了後にleaseを解除する。[WindowCleanupWaiter](../main.js)は3秒でwaitを返し、enableのmap entryはdisableまで残る。明示enable登録元は[SourceProperties](../app/components/sources/SourceProperties.vue.ts)のmount/unmountで、画面変更時はWindowsServiceがdisableする | cleanup待機は今も必要だが完了と3秒打切りを区別していない。R31のphase/disposeへ対応付け、source property周期処理と02のRPC参照回収を合わせて確認する。preservePrevWindowは前画面を表示して即resolveするので終了時の最終閉鎖と通常の戻る操作を区別。再起動先の環境継承・launcherを通らない新processとlease寿命、HMR再評価は残り。静的にrelaunchを見ただけでlease障害を断定しない |

追加の失敗境界照合では、[protocol Run](../native/obs-bridge/src/backend-protocol.cpp)の
JSON parse/requestから出る例外は[main](../native/obs-bridge/src/backend.cpp)のstd::exception catchへ
伝播し、通常のstack unwindでBackend destructor→Stopを通ることを確認した。
Startのconfig open/既定設定/映像reset/音声reset/service復元には明示Stopもある。
display/module/event/manager生成全体に局所rollbackがないことだけを根拠に
「allocation失敗で全cleanupが欠落」とは判定しない。destructor中の例外・fatal exit・強制終了は
通常のunwindと別で、失敗注入による終了保証は未検証。[Qt host](../native/obs-bridge/src/qt-host.hpp)の
application所有もlibobs initialized flagだけで判断しない。

[lease recovery](../native/obs-bridge/scripts/recover-stage-lease.ps1)はlauncher PID生存、同一Electron
実行ファイル、stage内の実行ファイル、検査不能な関連processがあれば拒否し、mutexで復旧を直列化する。
これは放置leaseの安全な復旧であり、app.relaunchがlauncherを経由しない新processの利用中leaseを
引き継ぐ仕組みではない。継承環境・旧launcher終了・新process開始の順序は動的受入に残す。
[webpack](../webpack.config.js)はdev server HMRを有効にするが、obs-api/ownerには明示的なhot disposeが
見つからない。Vue SFC更新とowner module再評価は同じ経路ではないため、listener重複を実証済みとしない。
01の入口・正常終了・例外unwindの静的接続は確認した。残りは再起動/HMRの実到達と失敗注入であり、
起動成功・正常終了の過去の動的証拠を今回の失敗枝の受入へ流用しない。
今回はlifecycle/host/RPC/launcherの既存testを読解したのみで、test suite・backend・Electronは起動していない。

#### 02 公開API・通信の対応記録

[facade集約](../app/obs/compatibility-facade.ts)、[main export](../app/obs/product-loader.ts)、
[child export](../app/obs/product-rpc.ts)、[宣言](../obs-api/obs-api.d.ts)とnative dispatchを照合した。
TypeScript ASTでfacade classの公開memberを列挙し、native operationの文字列も逆引きした。
これはclass宣言のinventoryであって、動的getter/共通source属性を含む全公開契約の個別利用判定ではない。

| 公開群 | native接続 / 製品利用 | 整理・維持・残り |
| --- | --- | --- |
| IPC / lifecycle | [Host](../app/obs/compatibility-host.ts)→session/transport、[lifecycle](../app/obs/lifecycle-facade.ts)→backend.setWorkingDirectory/init/destroy | IPCはnative operation名ではなく所有者境界。childのhost/init/destroy禁止を維持。R11/R17/R31 |
| InputFactory / FilterFactory / source | [source facade](../app/obs/source-facade.ts)→source.create/createPrivate/fromName/types/get/set/update/save/remove/release、filter.create/types、source.filters/findFilter/addFilter/removeFilter/setFilterOrder、media/interact | SourcesService/SourceFiltersServiceが使用。lookupも別wrapper、releaseの旧意味とProperties独立handleはR13/S02。stubはR04。全memberの外部利用は未保証 |
| Properties / Property | [descriptor](../app/obs/source-properties.ts)→source.properties/propertyModified/propertyClicked | snapshot内のcount/at/getはJS側。UI変換・managerは現役。壊れたiteratorとshape縮退をR04/R26へ分離 |
| SceneFactory / Scene / SceneItem | [scene facade](../app/obs/scene-facade.ts)→scene.create/fromName/list/duplicate/add/release/moveItem/orderItems/findItem/items、item.get/set/remove/move | 製品scene/studio mode/collectionが利用。scenes()はfacade内部にあるがmain/childの手書きexport listにはない。宣言追加や削除を外部契約確認なしに行わない。独立visibilityはR20 |
| TransitionFactory / Transition | [transition facade](../app/obs/transition-facade.ts)→transition.types/create/createPrivate/fromName/getActiveSource/clear/set/start、共通source操作 | TransitionsServiceが利用。型宣言のvoidと実start boolean、createの未転送hotkeys引数など旧形の意味はR18へ。保存IDとstudio mode所有は維持 |
| Video / VideoFactory / Global | [video](../app/obs/video-facade.ts)→video.create/get/set/destroy、[global](../app/obs/global-facade.ts)→global.get/set/getOutputFlagsFromId/getOutputSource/setOutputSource | 映像設定、locale、filter flags、global channelで現役。factory fieldはR02、context cacheはH13。Globalのfilterをundefinedへ写す旧挙動は、利用確認前に一律変更しない |
| Fader / Volmeter | [audio](../app/obs/audio-facade.ts)→fader.create/get/set/attach/detach/destroy、volmeter.create/attach/detach/destroy/subscribe/unsubscribe | AudioServiceが登録・配信。float32およびNaN/Infのwire表現はmeterの無音値を運ぶので不要ではない。updateIntervalとdestroy後のhandle寿命はR04/R13 |
| NodeObs settings/display/output/performance/substream | [settings](../app/obs/settings-facade.ts)、[display](../app/obs/display-facade.ts)、[output](../app/obs/output-facade.ts)、[performance](../app/obs/performance-facade.ts)、[substream](../app/obs/substream-facade.ts)→各operation群 | classのOBS_ methodはprototypeからbindして集約。snapshot/substreamは常時実装だが宣言が不足/optionalでR18。各群の詳細は03/07/08 |
| helpers / enums | [helpers](../app/obs/compatibility-helpers.ts)、[values](../app/obs/compatibility-values.ts) | enumは通信値/保存互換。addItems/getSourcesSizeは製品現役、createSourcesはR03。helperはJSで複数要求を発行しnative batchではない |

native逆引きではbackend.contextInfo/resetVideo/resetAudio、output.isActive等に、通常のNodeObs公開methodと
一対一ではない内部/fixture用operationもある。製品export検索にないことだけでnative処理を削らない。
一方get/setはproperty名、output/mediaは引数、dispatchはprefixでも分岐するため、文字列一致件数だけで
全operationの受入を保証しない。共通source属性、item transform、media/interaction、
宣言/runtime差と非公開native operationの利用先は最終逆引きで補完した。

追加のmember利用逆引きでは、[Source](../app/services/sources/source.ts)のmouseMove/mouseClick/mouseWheel/
keyInputがInputのinteractionを使うため、sendMouse*/sendKeyClickはstub整理へ含めない。
一方Inputのseek/getDuration/getMediaState/play/pause/restart/stop、createPrivate、slowUncachedSettingsは
検索した製品service/component内に利用が見つからず、facade test中心だった。実装済みのAPIと常にthrowする
R04のstubは区別し、R18の公開範囲見直しへ含める。HTMLAudioElement.play/pauseやSubStreamService.stop、
WebDriver.pause等の同名methodはOBS利用と数えない。動的呼出しと外部APIは引き続き未保証。
[SceneItem](../app/services/scenes/scene-item.ts)はposition/scale/crop/rotation/visible/scaleFilter/
blendingMode/blendingMethod/videoを変更し、locked/displayは製品stateとして持つ。bounds/transformInfo等の
native surfaceはimport/外部契約も確認して分類し、state-onlyとnative setterを混同しない。

公開class memberのinventoryは、private/protectedとgetter/setterの重複を除き、Input48、Filter23、
Scene32、SceneItem28、Transition27、VideoContext5、Fader6、Volmeter4、Display15を列挙した。
factory/callback classも別に列挙した。以下は製品側に同名property参照がない対象を絞って再検索した記録で、
同名があるmemberを全てOBS利用と認定したものではない。

| member群 | 分類・接続 | 台帳上の扱い |
| --- | --- | --- |
| Input showing / slowUncachedSettings / sendFocus / seek / getDuration / getMediaState / media control、Input/Transition createPrivate | 実装済み。製品service/componentの直接利用なし、facade testあり | 公開surface見直しR18。動的利用/外部契約/fixtureを確認前にnative実装を削らない |
| SceneItem alignment / boundsAlignment / boundsType / transformInfo / moveUp/Down/Top/Bottom、Scene.orderItems | item.get/set/move、scene.orderItems実装済み。製品は個別position等とmoveItemを使う | flat add/importデータとtransformInfoは別契約。R12/R13/R18。boundsに同名製品stateがあることだけでnative利用と数えない |
| Fader/Volmeter detach | native実装済み、製品AudioServiceの直接detach参照なし | attach/destroyの寿命をR13/A系と照合。detachを消すことはdestroy不足の修正ではない |
| RemoveVolmeterCallback | facade集約とtestに存在。製品はRegisterのみ | callback停止はsession/lifecycle経路もある。終了契約R31と公開範囲R18へ。単純な未使用削除はしない |
| Display setCropOutlineColor / setDrawRotationHandle / setDayTheme | 実装とfacade testに存在。製品の直接method参照なし | 15操作全部が製品現役とはしない。theme/guideの別method利用と区別しR18/R27で公開範囲・既定値を判断 |
| deferUpdateBegin/End / getItemAtIdx / getItemsInRange / SceneFactory.createPrivate / getPublicSources / callHandler等 | 常にnot_implemented。Inputのinteraction実装とは別 | R04。Input duplicateと製品Source.duplicateも別receiver |
| streamVisible / recordingVisible | 製品addItemsの常時true field、nativeは独立mask非対応 | property getter/setter直接参照なしでも無用途とはしない。R20でshapeと明示拒否を整理 |

NodeObsのobject literal method群とenum全群の製品接続も追加照合へ記録した。宣言だけのmember、
全enum値と動的RPC allowlistは最終逆引きで補完した。inventory件数を実行受入完了の代わりにしない。

[reference RPC](../app/obs/reference-rpc.ts)はwrapper prototypeとfactory memberを反射し、private memberを
denylistで除外する。SourceProperties.get/Transition.setは例外的に許可。class private fieldを公開型へ
そのまま流さないR18の理由でもある。参照のepoch/handle生存検査、10000上限、child weak proxy/markRawは
必要だが、同一native IDのJS wrapper増加はS02の回収課題。function callbackはreference codecが拒否する。
製品ではSourcesService/AudioService/StreamingServiceがowner側でcallbackを登録し、子窓はservice RPC/状態を
利用するので、childへcallback転送を新設する必要性は別判断。
[BridgeSession](../app/obs/bridge-session.ts)はsync再入拒否、応答schema/sequence/session検査、transport失敗と
event delivery/overflowでcloseする一方、通常の操作errorではsessionを残す。callbackは応答後microtaskで
配送する。この区別とowner限定lifecycleを「互換層縮小」で消さない。

[values](../app/obs/compatibility-values.ts)のenumもASTで全26群を列挙し、製品参照を逆引きした。
order/filter、source flags/audio/import、monitor/deinterlace、blend/scale/collection、font復元、property変換、
scene duplicate/studio、fader、video/FPS/range/color、output result、display rendering、IPC/init結果、
mouse/key interactionに接続する。EPathType/ETextType/ENumberTypeは[ObsInput](../app/components/obs/inputs/ObsInput.ts)が
使うため、obsディレクトリ除外検索の空結果を未使用根拠にしない。全enum値の実行受入とは別。
EVideoCodesはvaluesと[lifecycle](../app/obs/lifecycle-facade.ts)で重複定義し、集約facadeはlifecycle値で上書き、
main/child exportはvaluesを使う。ERenderingModeにもdisplay側定義がある。現在値一致と一元管理は別でR18へ統合する。
[app-owned contract](../app/obs/compatibility-contract.ts)のdeclareは型境界でありnative実装を生成しない。
factory hotkeys引数、iterator/stub、optional factory video、init/substream/snapshot等は既存R02/R04/R17/R18に対応する。
コメントアウトした旧hotkey/permission/virtual camera APIは現exportの証拠ではない。

非公開native operationの[contextInfo/resetVideo/resetAudio](../native/obs-bridge/src/backend.cpp)は
[settings fixture](../native/obs-bridge/tests/settings.test.cjs)、[source fixture](../native/obs-bridge/tests/source.test.cjs)、
[output fixture](../native/obs-bridge/tests/outputs.test.cjs)、[audio fixture](../native/obs-bridge/tests/audio-facade.test.cjs)等が
実context確認・入力設定・active interlock試験に使う。output.isActiveも停止待ち/録画共存のfixture契約。
製品NodeObsにないため即削除するのではなく、test用surfaceと製品resetContext保存読込経路を区別する。
source.get/set、item.get/setとprefix dispatchは最終逆引きへ対応付けた。

#### 03〜08 製品経路の追加照合

| 領域 | 今回追加した照合 | 結論 / 個別照合の残り |
| --- | --- | --- |
| 03 設定 | [native category dispatch](../native/obs-bridge/src/settings.cpp)のGeneral/Stream/StreamSecond/Output/Audio/Video/Advancedと空Hotkeys、[製品category](../app/services/settings/settings.ts)のTranscription/Comment/CommentSpeech/SubStream/Developer、get→変換/cache→set→再読込を確認 | R07/R09/R25/R28/R30。製品専用categoryも旧getSettingsを通って空応答を得てから独自formへ置換する。Generalはglobal config、Audio/Video/Output/Advancedはbasic config、Streamはservice documentと所有が異なる。固定field・optimizer retry・専用componentの保存ownerは後述。encoder/pluginが動的生成する全fieldと部分適用失敗は未完了。単一schema化はconfig適用失敗を直す代わりにならない |
| 04 source/manager | [source whitelist/type](../app/services/sources/sources-api.ts)、[登録と復元default](../app/services/sources/sources.ts)、[manager基底](../app/services/sources/properties-managers/properties-manager.ts)とdefault/nvoice-character/custom-cast-ndi/text_transcription/replayの全5実装を確認 | defaultはfont・capture policy、NVoiceはbrowser URLと独自style、CUSTOMCASTはNDI発見と自動選択、文字起こしはfile/text property制限、replayはfile write購読/解除で現役。R22/R24/R26/R29。CUSTOMCASTのgetProperties内update、NDI周期取得、dshow補正を単にgetterなので消さない。property種類ごとの全modified/button到達は残る |
| 05 scene/保存/import | [scene facade](../app/obs/scene-facade.ts)、[studio mode](../app/services/transitions.ts)、[SourcesNode](../app/services/scene-collections/nodes/sources.ts)、[SceneFiltersNode](../app/services/scene-collections/nodes/scene-filters.ts)、[OBS importer](../app/services/obs-importer.ts)を対応付け | 複製は実sceneを保持してtransitionへ渡すので無用途ではない。保存とOBS importは別復元経路で、importはavailable source/restorable filter判定と音声/transform適用を持つ。旧filter ID・font補正はmigrationとして維持。R03/R13/R20およびC系既報。preset/フォルダ/並び替え/copy/moveも後述。全UI要求・切替中の非同期・部分失敗巻戻しは残る |
| 06 音声/Windows | [AudioService](../app/services/audio/audio.ts)のsourceイベント/monitoring/mixer/mute/meter、[hotkey](../app/services/hotkeys.ts)→[key listener](../app/services/key-listener.ts)→[main addon](../main-process/windows-native.js)、[font library](../app/services/font-library.ts)を確認 | key eventごとの一callback制約に合わせたbinding集約は新addonでも必要。pickerはowner破棄/navigationでcancelし、旧color-picker fallbackはない。download font/custom_font復元とnative private fontは別責務で維持。R04/R28/R29とA系寿命。全23hotkey action、WPF/JS/private fontの静的接続は後述。OS失敗・未知action・async失敗通知の動的確認は残る |
| 07 display/統計 | [display facade](../app/obs/display-facade.ts)の全15操作、[native display](../native/obs-bridge/src/displays.cpp)の対応と[PerformanceService](../app/services/performance/performance.ts)→snapshotを確認 | window handleはBuffer→BigInt文字列で運ぶためNumber化しない。IOSurface非対応はR04、DOM/DPI追跡はR27、旧統計fallbackはR08。polling無効化とIPC lost時停止は製品policyで、snapshot必須化しても維持。実装surfaceと製品利用は別で、crop outline/rotation handle/day themeの直接利用は見つからない。全DPI/layoutの動的受入は残る |
| 08 output/replay/substream | [output facade](../app/obs/output-facade.ts)のsignal/start/stop/reset/saveReplay/lastFile/split/setVideo、[native outputs](../native/obs-bridge/src/outputs.cpp)のactive/reset interlockと[SubstreamClient](../app/services/substream/SubstreamClient.ts)を確認 | signalをrequest前に登録して要求中eventを失わないこと、停止/drain後の参照解放は必要。StreamSecondとsubstreamは別所有。inactive encoderもmixを保持するためForgetVideo/InvalidatePreparedOutputsは不要ではない。R10/R20/R30とO系既報。全encoder/container/service組合せ・実接続は未検証 |

R29の原典確認を追加した。固定OBS 30.2.3のlibobs/obs-source.cのobs_get_source_propertiesは
plugin get_propertiesへNULLを渡しdefaultsを適用する。win-wasapi.cppのGetWASAPIPropertiesInputと
GetWASAPIPropertiesDeviceOutputはinstanceを使わずdeviceを列挙するため、**WASAPI input/outputについては
実sourceを生成しない列挙の静的根拠がある**。ProcessOutputや他pluginへ一般化せず、COM・既定device・
権限/空device・create経路との差は実行検証する。原典はローカル固定入力を読み、今回取得していない。

03の固定fieldと保存の方式も追加照合した（[native settings](../native/obs-bridge/src/settings.cpp)）。
動的encoder/service propertyは固定一覧だけで網羅したことにしない。

| category / group | 固定field群と保存先 | 適用・互換・整理の境界 |
| --- | --- | --- |
| General | WarnBeforeStarting/StoppingStream、RecordWhenStreaming/KeepRecordingWhenStreamStops、ReplayBufferWhileStreaming/KeepReplayBufferStreamStops、SnappingEnabled/Distance/Screen/Source/Center、Projector/Tray群→global BasicWindow | 全更新の型/name検査後にconfig保存。製品state/DragHandler/streaming policyと非対応UIを分ける。R25のblacklist丸ごと削除は不可 |
| Audio | SampleRate/ChannelSetup→basic Audio。製品は追加5global device channelをsource/collectionで所有 | native SaveAudioはpositional。device変更→native保存という複数owner更新はR28。低遅延・monitor device・duckingはAdvanced側。WASAPI source生成と設定sample rateを同一操作と見なさない |
| Video | Base/Output/ScaleType/FPSTypeと条件付きFPSCommon/FPSInt/FPSNum/FPSDen→basic Video | FPS type初回変更は旧条件fieldを保存しない。saveのみとcontext反映は別でR07。位置依存schemaと後続再取得はR09/R25へ。解像度parse不成立の旧保持、UINT coercionと範囲はH07/R21 |
| Stream / StreamSecond | streamTypeとservice plugin生成property→service.json/service1.json | idle検査→旧schema照合→新type defaults/property適用→owner置換→disk保存。接続情報、masked値、hotkeys保存を維持。type変更後のschema刷新とstate/disk transactionは個別確認 |
| Output Simple | Mode、VBitrate/StreamEncoder/ABitrate/UseAdvanced、条件付きEnforceBitrate/preset/BFrames/x264Settings、FilePath/FileNameWithoutSpace/RecQuality/RecFormat/RecEncoder/RecAEncoder/MuxerCustom、RecRB/Time→basic SimpleOutput | encoderごとのpresetと旧NVENCPresetは保存互換。Mode変更はModeだけを保存してreturnし、再読込が必要。R25/R09。旧cache等未対応機能とは別 |
| Output Advanced | TrackIndex/条件付きVodTrack、Encoder/ApplyServiceSettings/Rescale/RescaleRes、RecType/FilePath/FileNameWithoutSpace/Format/Tracks/Encoder/AEncoder/Rescale/Muxer/Split群、6audio track Bitrate/Name、Replay群→basic AdvOutとstreamEncoder.json/recordEncoder.json | plugin propertyは動的、録画側Rec prefixを除去して別document保存。encoder変更時は旧plugin fieldを捨てdefaultsへ、noneは配信encoder共有。RecTypeはStandardのみ表示/受理。製品のCustom FFmpeg読出し分岐を現在の選択肢と混同しない。互換データ廃止承認ではない |
| Advanced | ProcessPriority、ColorFormat/Space/Range/GPU/SDR/HDR、Monitoring/Ducking、LowLatencyAudioBuffering、Filename/Overwrite/ReplayPrefix/Suffix、Delay/Reconnect/Retry、BindIP/DynamicBitrate/SocketLoop/Latency、BrowserHWAccel、fileCaching→basic/global分割 | 同名Audio groupが2個ありindexでownerを分ける。ColorはAdvVideoにも複写、disk保存後にpriority/video/monitor/ducking/cache hook適用。fileCachingはfalse/disabled、true要求は拒否し旧保存値を維持。restart-only項目と即時適用を型で分離する候補はR07/R09/R15/R25 |
| Hotkeys / app-only | Hotkeysはnative空object。Transcription/Comment/CommentSpeech/SubStreamは専用component/service、Developerは独自form | 標準OBS保存へ送るcategoryと製品専用categoryをR30で分離。DeveloperのみsetSettingsから独自setterへreturnする。専用画面のfieldと保存ownerは下表。全nested設定・外部処理の失敗境界まで受入済みではない |

[Settings template](../app/components/settings/Settings.vue)はHotkeys/Comment/CommentSpeech/SubStream/Transcriptionを
GenericFormGroupsから除外する。専用画面は個々のsetter/watchで即時更新し、共通save/OBS_settings_saveSettingsを
通らない。共通saveはnative保存後にformを再取得し、Videoのrescaleが部分失敗した場合はdialog/Sentryで知らせる。
配信停止後の0/100/500/1000ms再取得はnative lock解除待ちであり、OSN名が消えたことだけでは不要にしない。

| 専用画面 | 確認したfield・保存owner | 維持・残る境界 |
| --- | --- | --- |
| [Transcription](../app/components/settings/TranscriptionSettings.vue.ts) | enabled/model/audio device、comment enabled/delay/vpos/position/size/font/color、text file enabled/path/max lines/TTL→[TranscriptionService](../app/services/transcription/transcription.ts)のsetter | PersistentStatefulServiceのlocalStorage保存。model download/cancel/delete、preview購読とsource追加は設定保存と別の副作用。音声deviceはVosk側の列挙で、OBSのglobal channelと同一ではない |
| [Comment](../app/components/settings/CommentSettings.vue.ts) | nameplate、HTTP method/url/body、OneComme use/removeComment→[program state](../app/services/nicolive-program/state.ts)。showAnonymous→[local filter](../app/services/nicolive-program/nicolive-comment-local-filter.ts) | 両ownerは永続state。OneComme接続確認/force更新とHTTP testは外部処理で、bridge設定から切り離しても維持。ログイン時だけ画面表示するpolicyを削らない |
| [CommentSpeech](../app/components/settings/CommentSpeechSettings.vue.ts) / [SpeechEngine](../app/components/settings/SpeechEngineSettings.vue.ts) | enabled/rate/volume、normal/operator/system selectorとVOICEVOX voice、pitch/maxTime→[synthesizer](../app/services/nicolive-program/nicolive-comment-synthesizer.ts)→program state.speechSynthesizerSettings。voicevoxInformationはprogram stateへ直接 | runtime queue/stateと永続設定は別。N Voice prefetch、VOICEVOX列挙、test speech、[SoundDetector画面](../app/components/settings/SoundDetectorSettings.vue.ts)のenabled/source/threshold/resume/actionとmeter購読を同一native schemaへ吸収しない。nested音声処理全失敗枝は残る |
| [SubStream](../app/components/settings/SubStreamSettings.vue.ts) | use/tab/url/key/tabs、video/audio bitrate/codec、keyint/sync→[SubStreamService](../app/services/substream/SubStreamService.ts)の永続state | tab移動中のwatch抑止、旧url/keyからtabsへの移行、encoder列挙とstatus checkerは現役。codec未検出時x264/AAC選択と開始時bitrate clampはUI/native双方の契約照合が残る。stream key値は今回読み出していない |
| Developer | Dismissables各key、ResetNameplateHint、ResetDialogShown→[専用setter](../app/services/settings/settings.ts)からそれぞれのservice | native settings.saveへ送らずreturnする。resetは実際のdismiss/hint/dialog状態操作なので空native categoryと一緒に削除しない |

[PersistentStatefulService](../app/services/core/persistent-stateful-service.ts)はdefaultと保存値をmergeし、
store.watchでdefaultとの差分だけlocalStorageへ保存する。これらの製品設定はbasic.ini/service.jsonとは別所有で、
R30は空native呼出しとcategory責務の整理であり、保存形式の無断移行や設定破棄を意味しない。

04ではnativeのBOOL/INT/FLOAT/TEXT/PATH/LIST/COLOR/FONT/EDITABLE_LIST/BUTTON/GROUP/FRAME_RATEと
[ObsInput変換](../app/components/obs/inputs/ObsInput.ts)を対応付けた。BUTTONはpropertyClicked、通常formは
settings update、FONTはcustom_fontへpathを分ける。FRAME_RATE/group/alphaの情報損失はR26/S系既報。
LISTのdisabled item、property visibility/enabled、動的callbackを削らない。
06では[WPF列挙](../app/util/system-fonts.ts)、[JS metadata](../app/util/font-info.ts)、
[private font](../native/obs-bridge/src/private-fonts.hpp)も接続した。WPF失敗は明示例外、JS metadataの
未対応fileはundefined、private registrationはOBS source全破棄後に解除する別契約。
legacy filenameのみの未取得fontを許す処理は復元/downloadのためで、native依存撤去後の無用途fallbackではない。

05/06の追加逆引きは次の単位まで行った。

| 経路 | 接続と維持理由 | 整理・残る境界 |
| --- | --- | --- |
| フォルダ・並び替え | [SceneItemNode](../app/services/scenes/scene-node.ts)→Scene.moveNodes→[tree-order](../app/services/scenes/tree-order.ts)で親子blockを動かし、native sceneのitem順を再取得してmoveItemする。[folder](../app/services/scenes/scene-folder.ts)は製品stateで、OBS group sourceではない | fork専用group API撤去と製品フォルダ撤去を混同しない。都度列挙は前回moveでindexが変わるため。R12/R13でsnapshot/batch化するならtree/state/native順の一致と競合時通知を維持 |
| コピー・scene間移動 | [Selection.copyTo/moveTo](../app/services/selection/selection.ts)はsource共有または製品Source.duplicate、folder再作成、item設定転送と順序調整、移動元削除を行う | InputSource.duplicate stubと製品Source.duplicateは別。部分失敗のtransactionはR13、参照先native item/videoはR20。folderId等の全UI要求と障害時巻戻しは動的未検証 |
| プリセット | [installPresetSceneCollection](../app/services/scene-collections/scene-collections.ts)→RootNode、1920x1080設定、hotkey登録、保存、dshow寸法安定後fit。[相対path変換](../app/services/scene-collections/nodes/sources-util.ts)と[basic.json](../scene-presets/basic.json)の4画像はpackage extraFiles経由 | image_sourceのpath変換は現役。webcam fitはlast_resolutionと保存scaleが基準でcanvas寸法ではない。旧device待機コメントだけで消さない。通常collectionは現在canvasを保ってrescale、初期presetは明示canvas変更という別仕様。R07/R19 |
| 保存format | [RootNode](../app/services/scene-collections/nodes/root.ts)のformatId/version/baseResolution、旧transition移行、error集約、解像度差のrescale | Streamlabs由来のformat説明は実際の読込互換を示すためR06の不要説明に含めない。未記録baseResolutionを推測しない |
| 全hotkey action | [HOTKEY_ACTIONS](../app/services/hotkeys.ts)のGENERAL 14件（配信/録画各開始停止、studio有効無効/transition、replay保存/開始停止、performance/compact、番組開始終了）、SCENE 1件、SCENE_ITEM 4件、SOURCE 4件を確認 | 配信等は製品service、visibilityはitem、muteはsourceへ。全23actionはOSN native Hotkeys categoryに依存しない。key up/down・isActive・shouldApply・0ms遅延・同binding集約は製品policy。native空Hotkeys整理R30で削らない |
| hotkey保存・復元 | [HotkeysNode](../app/services/scene-collections/nodes/hotkeys.ts)はgeneral/scene/item/source contextを分離して保存し、load後serviceがbindする。version1は空へ移行 | actionNameとentity IDは保存契約。再登録、削除entity、未知action、押下中切替、async action失敗の製品通知は実機未検証。空native schemaと製品collection hotkeyを同一視しない |
| optimizer/cache | [SettingsKeyAccessor/Optimizer](../app/services/settings/optimizer.ts)は依存field変更前にflush、変更後にschema cacheを捨て再取得。[optimizeForNiconico](../app/services/settings/settings.ts)は最大4回保存→cache clear→差分確認 | Mode/FPS type/encoder変更でnative schemaが変わるため再取得は必要。retryをOSN workaroundと決めつけて撤去しない。最適化とOutputSettingsのencoder分類・field対応の重複はR38、再試行満了と部分適用の利用者通知は未検証 |

R06へは[source facade](../app/obs/source-facade.ts)の「interaction APIs are unsupported」という
現実と異なるclassコメントも加える。mouse/key interaction自体は実装・製品利用があるため削除候補ではない。
同じく[compatibility contract](../app/obs/compatibility-contract.ts)のScene.duplicateを「bridgeが拒否する」と
する説明も[実装](../app/obs/scene-facade.ts)・studio mode利用と一致しない。
[終了処理](../app/services/app/app.ts)のInitShutdownSequenceを「crash handler待ちで5秒timeout」とする説明は、
現lifecycleのstopCallbacks契約と違う。コメント修正と終了順変更は別に扱い、R31/E05の証拠を維持する。
12のasset照合ではroot assetsのgamecapture 2ファイルをR22へ、scene-presetsの4画像を上記現役経路へ
対応付けた。bundles/media、vendor、nvoice、plugin locale/licenseは後述の有限inventoryへ接続する。

04のmodified/button接続も追加確認した。[PropertiesManager](../app/services/sources/properties-managers/properties-manager.ts)
→ObsInputは通常fieldをsource.updateへ送る。製品側のProperty.modified直接呼出しは検索で見つからず、
facade testにある。native source.propertiesはobs_source_propertiesの動的descriptor生成、
propertyModifiedは独立した要求で、buttonClickedは後続modified(null)も行う。
従って「UIで値を変更した」と「modifiedを新設定で明示要求した」は同じ経路ではない。
R12/R26の新descriptor設計ではこの区別とplugin callbackの副作用を保持し、既報のS系課題と照合する。
[SourceProperties窓](../app/components/sources/SourceProperties.vue.ts)の変更は単一field、cancelは初期全formを
再送し、sourceUpdatedで再取得する。NDIの5秒処理は先頭fieldの再送も行うので単なるread-only pollingではない。
動的list/device変更、button押下後、cancel中に外部変更された場合は製品動的確認が残る。

#### 09〜12 plugin・配布・検証・逆引きの追加照合

| 対象 | 接続を確認した範囲 | 整理 / 維持 / 未確認 |
| --- | --- | --- |
| Motion | [管理範囲](../native/obs-bridge/plugins/motion/README.md)、source/build/provider、motion_transition登録と製品transition whitelist | transitionのみ取り込み、保存ID/Bezier/locale/license保持。Motion filterやfrontend toolsの再導入不要。R14/R26。READMEの現在もNDI親gitlink検証があるような記述はR06 |
| Spout | [管理範囲](../native/obs-bridge/plugins/spout/README.md)、[build](../native/obs-bridge/plugins/spout/build.cmake)、[deploy](../native/obs-bridge/plugins/spout/deploy.cjs)、spout_captureと独立SDK/helpers | inputのみは製品範囲。SDKはrepository pluginソースとは別のpin/receipt。registryにspoutはあるがbuild/deploy coordinatorには専用経路も残りR35。GPU/thread解放と実送信元は削除根拠でなく受入境界 |
| NDI | [headless adapter](../native/obs-bridge/plugins/ndi/source/src/plugin-main.cpp)、[仕様](../native/obs-bridge/plugins/ndi/README.md)、source/output/video filter/audio filter/alpha登録、NDI_RUNTIME_DIR_V5と外部runtime load/unload | 製品UIの新規sourceはndi_source/CUSTOMCAST、filter whitelistはNDI送信filterを含まず、通常outputsはNDI outputを選ばない。登録されていることとUI対応を分離。送信側等の取り込み範囲はR36、外部利用確認前に削らない |
| RTVC | [pin](../native/obs-bridge/plugins/rtvc/inputs.json)、acquire/verify/deploy、製品source登録診断 | ソース不在の固定DLL/runtime。provenance説明のadditional由来は歴史であり現取得先ではない。内部を確認済みにしない。R23、raw logの公開を復活させない |
| setup/compile/test/clear | [scripts](../native/obs-bridge/scripts)、[package入口](../package.json)、[development runtime](../native/obs-bridge/official/prepare-obs-development-runtime.cjs) | setupがselection生成、compileが既存入力でbuild/stage、testは既存build、clearは明示reset。旧generation拒否・historical receipt保全は必要。clear:cache/clear-pluginsの残骸とwebpack targetはR33。今回はどの削除scriptも実行していない |
| stage/package/release | [package plan](../native/obs-bridge/scripts/obs-bridge-package.js)、[stable config](../electron-builder/stable.config.js)、[local config](../electron-builder/local.config.js) | prepareはplan返却か例外で、bridgePackageのtruthy条件は旧optional選択の形。R37。OSN等node_modules除外はdirty install混入防止guardでもあるため不要と断定しない。public strict許可とlocal非公開は維持 |
| 診断 | [IPC判定](../app/util/obs-ipc-error.ts)、[健康通知](../app/services/obs-ipc-health/obs-ipc-health.ts)、[noise filter](../app/util/sentry-noise-filter.ts)、[local crash](../main-process/bridge-crash.js) | code付きRPC errorと旧文字列の二重契約はR11。diagnostic tag/一回通知/poll停止は必要。backend raw log/dumpを外部送信しない。通知後「いいえ」と通常復旧は別の製品仕様 |
| test/CI | [app Jest](../jest.config.js)、[bin Jest](../jest.bin-config.js)、[E2E](../bin/test-e2e.js)、[isolated環境](../bin/e2e-environment.js)、[screentest](../test/screentest/runner.js)、[CI](../.github/workflows/test.yml) | E2E/screentestはverified stage leaseを使用。mock/testを読んだことと実製品受入を分離。Node .test.cjs suiteとCTestが標準test/CIに接続されない範囲はR34。screentestのcheckout/依存更新に加えbranchごとのnative生成物整合は未確認で、今回は実行しない |
| docs/i18n/assets | [source型](../app/services/sources/sources-api.ts)、[source whitelist](../app/services/sources/sources.ts)、[filter whitelist](../app/services/source-filters.ts)、[公式除外module](../native/obs-bridge/official/obs-official-inputs.json)、[日本語locale](../app/i18n/ja-JP/source-props.json)、[英語locale](../app/i18n/en-US/source-props.json)、package assetsを逆引き | 型/localeにliv/ovrstream/decklink等が残ることと現runtimeの登録を分離しR36。旧filter IDはrestore用なので削らない。gamecapture rule/画像はR22。license/原典locale/保存互換/復元文書は未使用扱いしない。全locale key・assetファイルの個別逆引きは未完了 |

10/11のscripts直下はJS/CJS/PowerShell全16fileを入口/内部helper/testへ分類した。
manifestのobs-bridge-setup-inputs.jsonは別に共通helper/Node policyが読む。削除scriptやsetupを実行したわけではない。

| file群 | 実行・参照入口 | 維持・整理 |
| --- | --- | --- |
| setup-obs-bridge.cjs | root native:setup→official/setup-obs-official.cjs、成功後selection保存 | setup全体とofficial supplier実装は別。旧supplier拒否とatomic更新は維持 |
| compile-obs-bridge.cjs / test-obs-bridge.cjs | root native:compile/native:test、testはcompileのexecution helperを再利用 | compileはdevelopment runtime準備→configure/build→stage、testは既存buildのみ。helperの名前がcompileでもtestがbuildする意味ではない |
| clear-obs-bridge.cjs | root native:clear、6つの固定targetとstage/E2E lease検査 | 明示resetは証拠保全の例外。旧clear-plugins/clear:cacheと別契約。R33 |
| obs-bridge-package-cli.js / obs-bridge-package.js | compileのdevelopment-stage、[bin scripts](../bin/package.json)のverify/stage、launcher/E2E/builderからpackage module参照 | development-start/checkと通常launcherの複数CLI入口は同じverified stage helperへ接続する。別CLI存在だけで未使用扱いしない |
| recover-stage-lease.ps1 | package moduleのWindows abandoned lease回収 | PID/実exe/inspection/mutex検査は現役。Node setup内PowerShell禁止とこのCIM検査の許可は別範囲 |
| obs-bridge-setup-common.cjs / obs-bridge-selection.cjs / node-runtime-policy.cjs | setup/official setup/clear、compile/start/package、recipeにも参照 | schema/ownershipとfilesystem guard重複はR32。旧selection読解はsetup置換に限定しexecutorへ返さない |
| obs-bridge-package.test.js / obs-bridge-package-cli.test.js / obs-bridge-clear.test.js | bin Jestのroots/testMatch | 標準検証に接続済み。test専用fixtureと実setup/runtime受入を分離 |
| native-setup.test.cjs / native-execution.test.cjs / node-runtime-policy.test.cjs | node:test形式。標準script/CIの入口なし | R34。official/obs-bridge-official.test.jsは別にJest形式で標準roots外。extension追加だけで両runnerを混ぜない |

pluginのasset inverseは[registry](../native/obs-bridge/plugins/deploy-registry.json)全4providerから、
Motion/NDIのinputs.files→verifySource→assets→prepare→compiled、Spoutの固定helper/locale/license plan、
RTVCの固定DLL/runtime planまで追加照合した。Motionは6file/2compile unit、NDIは31file/5compile unitを
manifestで所有する。data配下はruntimeのdata/obs-pluginsへ、残りはlicenses/moduleへ原典ソースとして
配置するので、製品が直接includeしないheaderや外国語localeを未使用残骸としない。
[development deploy](../native/obs-bridge/plugins/plugins-build.cmake)は変更DLL/data/source/licenseをコピーし、
strict deployはverifierのrecord経路を使う別契約。license/source treeへのコピーは開発実行コードではなく
配布来歴のためで、生成receiptの修復を許可しない。
[plugin-source-common](../native/obs-bridge/plugins/common/plugin-source-common.cjs)のgit取得/clean checkout検証も、
Motion/NDIがrepository sourceになった後なお独立Spout SDKに[setup](../native/obs-bridge/official/setup-obs-official.cjs)と
[verifier](../native/obs-bridge/official/obs-bridge-official.js)から使われる。旧plugin checkoutが不要という理由で
helper全体を削らない。providerの類似schema/inventory/compiled処理はR32/R35へまとめ、別IDで水増ししない。

12のlocaleはTSourceTypeのAST inventory 25種とsource-propsの両言語28rootを照合した。
両言語ともtext_ft2_source/ovrstream_dc_source rootがなく、text (FreeType2)がIDと一致しない。
ただし[SourcesShowcase](../app/components/sources/SourcesShowcase.vue.ts)はtext_ft2_sourceを新規選択から除外する。
locale側だけにあるtext_transcription/near/ffmpeg_source_replayは製品仮想source、motion_transitionは
transition用なので不要ではない。source選択名はIDから、property説明/list値は動的nameから組み立てるため、
文字列literal検索だけで全keyの未使用を決めない。
[i18n early check](../bin/i18n-early-check.js)はJSON parseとlocale間key一致を検査し、native登録・型との一致や
全consumerの有無は検査しない。両言語に同じ旧keyがあるだけでは製品到達の証拠にならない。R36へ統合する。
filter側は新規19typeと復元用旧6IDを登録inventoryで絞る。NDI送信filter等の外部登録は新規/復元listと別。

NodeObsのobject literalもlifecycle4、output15、performance2、substream1、settings4、display15と
source/meter callback各2methodへ分けて読解した。resetAudioContext/resetVideoContextは
[OBS import](../app/services/obs-importer.ts)、videoDevicesはSourcesServiceに接続しておりfixture専用ではない。
getLastRecording/splitFile/destroyOBS_API/RemoveVolmeterCallbackは製品serviceで直接利用が見つからず、
対応する実装/testまたはsession終了を持つ。R18/R31で必要public surfaceと終了の責務を判断する。
OBS API宣言ではdestroyOBS_API/getLastRecording/splitFile/dayTheme等がコメントアウト、snapshotは不足する。
「宣言にない」と「実装なし」、未使用と終了処理欠落を同一視しない。
[E2E runner](../bin/test-e2e.js)と[E2E環境](../bin/e2e-environment.js)にはbackendをbridgeへ固定・検査した後の
if(backend === 'bridge')が残るが、
mandatory package planと同じR37の縮小対象へまとめる。旧値拒否、stage lease、profile隔離、環境検証は残す。

12の製品assetはファイル一覧を固定して逆引きした。media65fileのうち57はbasenameのliteral参照があり、
残る8fileは生成bundle/依存を除くtracked textでも参照が見つからない（R39）。literal一致は実consumerの
証明ではないため、動的構築とcopy対象を別に確認する。vendor3fileは[index](../index.html)が全て読み、
[updater](../updater/index.html)もtwitchalerts.cssを使う。旧名だけでstylesheetを削らない。
[Roboto CSS](../vendor/roboto.css)はlocal font候補と外部font URLを持つが、OBS private fontとは別のUI契約で、
今回networkへアクセスしていない。
[Webpack](../webpack.config.js)の画像/音声はfile-loaderでbundles/media、woffはbundles/fontsへ、SVGはcomponentへ
変換する。packageはbundlesをまとめてコピーするので、元assetの未参照と既存生成物の残留を区別する。
RTVCの15voice画像と追加button画像、10test音声は[RTVC state](../app/services/rtvcStateService.ts)と
[properties窓](../app/components/sources/RtvcSourceProperties.vue.ts)の現役参照であり、plugin内部非公開と
いう理由で消さない。
[N Voice](../nvoice/near)の30fileはindex/bundle/map/srcと26PNG。standing1のSD画像6枚は
[avatar実装](../nvoice/near/src/index.ts)がdefault/read×A/B/Cから動的に構築し、他のstanding1/standing2画像は
style tableに接続する。basename検索にないSD画像を未使用扱いしない。
[NVoiceCharacterService](../app/services/nvoice-character.ts)はexe/app pathからこのindexをbrowser sourceへ渡す。
packageはsrcを除外しafterPackでmapを除去するため、開発用src/mapと配布runtimeを分ける。
生成mediaとplugin原典locale/licenseは下記の最終逆引きへ接続した。外部保存pathはrepository外の保留境界。

#### 最終逆引き・終了判定（2026-11-19）

検索の対象をtracked sourceと固定入力へ限定し、依存/生成bundleを製品call siteへ数えない。
以下の件数は分類対象の大きさであり、実行成功数や削除可能数ではない。

| 有限inventory | 最終照合と分類 | 維持・保留・対応先 |
| --- | --- | --- |
| 公開wrapper/factory/Global型 | [contract](../app/obs/compatibility-contract.ts)の17interfaceについて継承memberを展開し、対応classの公開memberと比較。declared-onlyの名前は0。runtime-onlyはProperties.status、Property.status/previous/buttonClicked、source/scene/transitionのload/interaction/callHandler、Input duplicate/copyFilters/sendMessage、SceneItem deferUpdate、Sceneのindex/range取得、getPublicSources、SceneFactory.createPrivate | 型一致をsignature/意味一致としない。buttonClickedは派生IButtonPropertyの契約、load/interaction実装とalways-throw stubは別。runtime-onlyとvoid/boolean、hotkeys引数、optional/不足NodeObs宣言はR04/R18。内部scenes()はmain/child exportにないままで、外部削除承認ではない |
| RPC prototype | [reference RPC](../app/obs/reference-rpc.ts)が扱う10wrapper全classのprivate/protected methodをASTでdenylistへ逆引き。未除外private method0、誤除外public member0（SourceProperties.get/Transition.setの明示例外を適用） | 現inventoryの一致で、将来のprivate追加を保証しない。手書きdenylist/型/export重複をR18へ。epoch/生存検査→root/get/set/call→error reply、callback拒否、10000上限、weak proxy回収とmarkRawを維持。wrapper増加S02とlifecycle dispose R31は未修正 |
| native operation | src内のoperation==比較から105個の明示operation名を再列挙。displayのtemplate生成も展開すると、app/obsに直接名がないのはbackend.contextInfo、output.isActive、substream.enumEncoderTypes/statusの4個 | 前2個はfixture、後2個は[SubstreamClient](../app/services/substream/SubstreamClient.ts)の動的callが製品から利用。resetVideo/resetAudio等のfixture利用は前節通り。prefix/get/set/action分岐は別に追い、header名/ini名をoperationへ誤算入しない。名前差だけによる削除候補は残さない |
| source get/set | [backend Get/Set](../native/obs-bridge/src/backend.cpp)のname/id/type/status/dimensions/outputFlags/flags/volume/muted/enabled/syncOffset/configurable/deinterlace/audioMixers/monitoring/showing/active/settings群を、source/filter/scene/transition wrapperへ照合 | readonly getterとmutable setterを区別。status=1、settings/slowUncachedSettings共通、authoritative readはR04/R12/R18。syncOffsetのsec/nsec合算とoverflow guardを維持し、製品負値換算はA09。modern monitor_idなしの旧index移行、DUMMY拒否、custom font更新/5秒待機/復元は保存互換として維持 |
| item get/set | id/source/scene/video、visible/selected/locked、rotation/alignment/bounds/scale/crop/blend、transformInfo、独立stream/record mask、move全方向を[SceneItem](../app/obs/scene-facade.ts)と製品nodeへ照合 | native lockedはあるがwrapper公開なし、製品lockedはstate-only。transformInfo一括と個別fieldは別surface。independent mask/video縮退はR20、部分追加/移動はR13。native有無を製品stateの不要判定へ流用しない |
| enum | [values](../app/obs/compatibility-values.ts)全26群/150memberを列挙。製品直接Enum.member参照は87、残り63は返却数値/保存値/動的列挙/外部互換として維持または保留 | 63を未使用削除一覧へ移さない。flags bit値、VideoFormat/ColorSpace、property種別はnative返却/保存から来る。Capture等の非対応surfaceはR14/R26、EVideoCodes/ERenderingMode重複はR18。全値の実行受入ではない |
| 動的settings | [PropertyParameters/ValidateAgainst/Stream/SaveOutput](../native/obs-bridge/src/settings.cpp)を読解。登録encoder ID/type/capsとdefaults/stored値からschemaを生成。BOOL/INT/FLOAT/TEXT/PATH/LISTを変換しBUTTONは除外、その他は明示unsupported_property。schemaのgroup数/順序/name/type/subType/値型を照合 | min/max/選択肢不足はH07。serviceはconnect_info/masked/hotkeysを保持、新type defaults→properties適用→server候補調整→owner置換→safe save。state/disk差はH10/H11。encoder変更時は旧plugin値を捨てdefaultsへ、Rec prefix除去、Mode変更は保存後return。旧schemaの再取得R09/R25/R38は必要 |
| plugin locale/license | Motion 2locale+LICENSE、NDI 10locale+LICENSE、Spout 2locale+source LICENSE+配布license2個をmanifest/provider/deployへ逆引き。MotionのT_ macroを展開して3lookup、NDI39、Spout13を照合 | 全Motion keyあり。NDI en-US/de-DEは39key全てあり、他言語は9〜16key不足でdefault en-USへfallback。headlessで非取り込みのupdate/frontend用原典keyも残る。SpoutのSpoutSendersとspoutsendersはcase差、zh-CNはpremultipliedも不足。固定OBSのtext-lookupはHASH_FIND_STRでcase-sensitive。key整合と原典維持の整理はR36。翻訳不足をlicense/原典資産の削除理由にしない |
| plugin配置 | Motion/NDIの全dataはmodule dataへ、全非dataはlicenses/moduleへ原典として配置。Spout helpers/locale/licenseはpins.files、source inventoryは別のsourceFiles。RTVCは固定binary planでrepository内のlocale/sourceなし | pluginを製品includeから逆引きするだけでは配布source/licenseを落とす。R32/R35。RTVC内部とexternal NDI Runtimeは確認不能境界を残す。recipe変更はfresh provenanceで確認し、歴史receiptは修復しない |
| 製品i18n | [I18nService](../app/services/i18n/i18n.ts)のfile名prefixを適用し、両言語16JSON/1419leaf keyを列挙。shape差0、製品textの完全key literal572、非literal847 | settingsのcategory/subcategory/property/value、source-propsのtype/property/list、[NicoliveFailure](../app/services/nicolive-program/NicoliveFailure.ts)のmethod/reason/status fallback、program selectorのstep/providerで動的lookup。全847をunusedとしない。common18/filter2/scene6/source4/streaming18の非literal群も列挙し、うちprogram selector14は動的現役。その他はR36のconsumer未確認・削除保留へ分類。言語対称性はnative登録との一致や翻訳品質の証明ではない |
| 生成media | 現在の[bundles](../bundles)内media32fileは全て[media](../media)/[fonts](../app/fonts)のSHA-256とbyte一致。R39の8元assetの完全byteコピーは0 | SVGはcomponent変換なのでbyte非存在だけで未利用としない。元65fileの参照逆引きと合わせてR39を維持。現在の生成物の一致はfresh compile/package全assetの受入ではない。実装時に生成し直して確認し、今回削除/再buildしない |
| script/test/CI | tracked inventoryをscripts16、official6、plugin実装/build/helper18、runtime1、workflow4、bin29（test含む）の単位で再走査。native node:test22fileのうちCMakeに名前がないのはrtvc-recordingのみ | [rtvc-recording](../native/obs-bridge/tests/rtvc-recording.test.cjs)は明示同意・環境flagが必要な実マイク録音fixtureで、標準gateへ無条件追加しない。R34の未接続unit suiteと別。webfont/AGREEMENTのcp932変換は製品asset/package現役、update-gamecaptureはR22。他workflowはProject/依存label/bin lockfile所有でruntimeと無関係。test登録は実行・skipなし・全CI到達の保証ではない |

製品の正常/途中失敗/終了も次の経路で残りを照合した。

- [collection管理UI](../app/components/scenes/ManageSceneCollections.vue.ts)、[命名UI](../app/components/scenes/NameSceneCollection.vue.ts)、
  [一覧UI](../app/components/studio/EditableSceneCollection.vue.ts)からcreate/load/rename/duplicate/delete/import/exportへ追った。
  import/exportはdialog通知、一覧duplicateは成功/失敗ともspinner解除、命名submitやmakeActiveはawaitしない。
  [collection service](../app/services/scene-collections/scene-collections.ts)のstartLoadingは子窓閉鎖要求/TCP停止/autosave停止、
  finishLoadingは再開。deload前saveのtry外、解放の一括catch、duplicateのfinallyなし、60秒autosaveの開始済みPromiseは
  C03/C04/C08/C09へ統合する。UIのloading表示はservice排他の代わりではない。欠損file、backup再読込、部分読込後backup/autosaveはC05/C06。
  collection削除時に元JSONを残すのは復旧policyであり、無用途ファイルとして消さない。
- [NameScene](../app/components/scenes/NameScene.vue.ts)→selection.moveTo、[GroupMenu](../app/util/menus/GroupMenu.ts)→copyTo、
  folder setParent→moveNodesの要求も照合。scene間移動はcopy後に元を消し、部分追加失敗はtransactionではない。
  copyToのfolderIdとnotDuplicatedSourcesは処理で消費されないが、即削除で目的folder/複製失敗の意味を失わないようR13へ含める。
  scene解除は共有sourceの保持とnested参照を確認する受入が必要。既報C10/C11と同原因は件数を増やさない。
- [hotkey](../app/services/hotkeys.ts)は現在entity/actionのblank一覧に保存bindingが一致するものだけを戻し、未知action/削除entityを
  登録一覧へ混ぜない。getActionは既知一覧を前提としてdefault isActive/shouldApplyを付け、handlerは0ms遅延で実行する。
  [key listener](../app/services/key-listener.ts)はaddon登録失敗を返すがhotkey bind側で結果/async action拒否を一括通知しない。
  native空HotkeysのR30とは別に、R11/R31で登録・解除・通知責務を見直す。押下後entity削除/collection切替の実OS試験は保留。
- [SoundDetectorService](../app/services/sound-detector/sound-detector.ts)→AudioSource.getVolmeterStream→native meter、
  [synthesizer](../app/services/nicolive-program/nicolive-comment-synthesizer.ts)→queue pause/cancel/graceful/resumeを照合。
  enableCounterのnested購読、source/mute切替、finite peak、silence/no-signal timer、legacy dialog migrationは現役。
  [設定画面](../app/components/settings/SoundDetectorSettings.vue.ts)はmount/unmountでenable/disableと購読解除、test再生停止を持ち、
  [meter UI](../app/components/settings/SoundDetectorVolmeter.vue.ts)も購読/ResizeObserverを解放する。
  source削除でEMPTYへなることはnative meter停止E06/A11の通知保証ではない。balanced enable/disable前提、例外時の購読/queue復旧、
  sourceId再利用はR28/R31の寿命受入へ保留し、旧OSN残骸として削らない。
- [VOICEVOX設定](../app/components/settings/CommentSpeechSettings.vue.ts)の3秒check、speakers/style/icon取得、失敗時exist/loading更新と
  unmount解除も追った。fetch拒否/空style/同時readと外部engine互換はbridge境界外の動的受入で、native schemaへ統合しない。
  [VoicevoxSynthesizer](../app/services/nicolive-program/speech/VoicevoxSynthesizer.ts)のquery→synthesis→blob再生、cancel/pause、
  reject→warning/Sentry→finally/onendも読解した。実engine/HTMLAudioElementの失敗・URL解放の全分岐はbridge移行の削除根拠ではない。
- [SubStream設定](../app/components/settings/SubStreamSettings.vue.ts)は登録encoder一覧から選択し、未発見値をx264/AACへ補うwatchを持つ。
  [service](../app/services/substream/SubStreamService.ts)のbitrate/keyint clampと30秒status待ち、finallyでcommand flag解除、
  [native](../native/obs-bridge/src/substream.cpp)の登録ID/type/codec解決→start→signal/status→45秒shutdownを照合。
  UI fallbackは登録存在の保証でなく、NaN/未知ID/待機満了/同期開始のエラー表示はR11/R21/R38の受入へ残す。旧secondaryとは別。
- [backend Stop](../native/obs-bridge/src/backend.cpp)の45秒共通deadline、sourceEvents/performance停止、substream/output/display/audio、
  global source/channel、items/source/video解放、Qt destroy queue、obs_shutdown、private font/config解除を確認。
  同process再Start拒否とcallback保持は必要。通常unwindとtimeout/強制終了の差は01/R31/E05、検証済み正常終了を失敗注入へ流用しない。

最終的な終了判定は次の通り。保留は「調べ忘れ」ではなく、その先に必要な証拠と境界を明示したもの。
削除可否の最終判断には、該当保留を解消する必要がある。

| 領域 | 静的一巡の終了根拠 | 次段階の保留境界 |
| --- | --- | --- |
| 01 起動/終了 | 全entry、owner/child、通常/例外unwind、phase/cleanup/leaseを記録 | HMR/relaunch実到達、allocation/停止失敗注入 |
| 02 API/通信 | export/17型/10RPC wrapper/105operation/150enum memberを再走査し差分を分類 | 外部API利用、signature/値全組合せ、長期参照回収 |
| 03 設定 | 固定category全群、動的property生成/照合/保存、専用ownerとnested音声を追跡 | GPU/device/service実schema、disk失敗/UI整合、外部engine |
| 04 source/property | whitelist25type/manager全5実装、create/update/remove、全property変換/modified/buttonを記録 | 外部plugin並行変更、device/動的list/cancel競合 |
| 05 scene/collection | 全保存node、import/preset/folder/selection/studio、管理UIと失敗/世代境界を記録 | 部分rollback、実UI競合、共有nested source/保存復元 |
| 06 音声/Windows | fader/meter、全23hotkey、nested detector、font/key/color所有を追跡 | 実OS登録失敗/押下中切替、meter長期寿命、実font/device |
| 07 display/統計 | 全15display method、native/DOM/DPI/窓cleanup、snapshot/poll/健康通知を記録 | 全DPI/layout、切断/遅延/閉鎖競合の実測 |
| 08 出力 | start/stop/signal/reset/replay/save/splitとsubstreamを照合 | container/codec/GPU/実接続/保存停止競合 |
| 09 plugin | 全4provider/source/SDK/deploy/locale/licenseを有限分類 | RTVC内部、NDI Runtime、実sender/VST/長期稼働 |
| 10 build/配布 | scripts/recipe/registry/stage/package/release全entryの逆引き | fresh provenance/package/installation/hosted CI |
| 11 診断/検証 | code/健康/local dump、test/fixture/mocksとrunner/CI差を分類 | 故障注入、skip/未接続suite、実製品通知 |
| 12 横断 | 型/locale全1419key/元media65/vendor3/N Voice30/plugin資産/生成media32を列挙 | 動的keyと外部保存pathの削除可否、fresh出力、翻訳品質 |

この静的一巡で、分類されない新たな入口/operation/providerは残らなかった。
保留群を「未使用」「対応済み」へ昇格させず、候補39件と不具合66件を別台帳として維持する。
製品修正/削除、commit/push、実機録音/画面capture、recipe/receipt変更は行っていない。
経路別表に残した「全field/全失敗枝の未完了」は実値・故障注入・外部利用までの受入を指す。
静的な生成/保存/通知経路は上記へ補完済みだが、全組合せ試験に読み替えない。

### 小さく整理できる候補

| ID | 区分 | 対象・現状の根拠 | 整理案・残すべき条件 |
| --- | --- | --- | --- |
| R01 | 未使用分岐 | [ObsInput](../app/components/obs/inputs/ObsInput.ts) のsave optionsのboolToString / intToString / valueToObjectは指定する呼出しが見つからない。fetch optionsのvalueIsObject / valueGetter / subParametersGetterも同様。boolIsStringは宣言のみで実装自体が参照しない | 未使用optionと分岐を削り、現在のsettings変換に絞る。valueToCurrentValue / transformListOptions / disabledFieldsは[SettingsService](../app/services/settings/settings.ts)が使用中なので一括削除しない。フォーム・設定保存の型とテストを確認 |
| R02 | 無作用の代入 | [VideoSettingsService](../app/services/settings-v2/video.ts)がVideo.video / Video.legacySettingsへ代入するが、[VideoFactoryFacade](../app/obs/video-facade.ts)では単なるJS fieldでnative setterではない。repositoryの製品コードでそのfactory fieldを読み戻す箇所は検索上見つからない | 2代入と専用field・関連契約を整理する候補。contexts.horizontalのinstance video / legacySettingsへの代入とは別で、それらはnativeに作用する。main/child exportと外部契約の利用確認を先に行う |
| R03 | 製品未使用の互換helper | [createSources](../app/obs/compatibility-helpers.ts)はfactoryでsource/filterを復元する旧helperだが、repository内の実行呼出しは互換test / native fixtureで、製品復元は[SourcesNode](../app/services/scene-collections/nodes/sources.ts)を使う | 公開範囲を確認後、helper・export・RPC surface・専用互換testをまとめて縮小できる候補。addItemsはScene.addSources、getSourcesSizeはSourcesServiceで使用中なのでhelper全体は消さない |
| R04 | 未使用の互換欠陥・stub | [SourceProperty](../app/obs/source-properties.ts)のis_lastは常にfalse、previousは常にthrow、statusはundefined。[Volmeter](../app/obs/audio-facade.ts)のupdateIntervalはJS宣言のみ。repository内でこれらを使う製品呼出しは検索上見つからない | 旧OSNの壊れた挙動を恒久仕様にしない。未使用ならsurfaceを縮小、必要なら意味を定義して正常実装する。Windowsで未実装の[createIOSurface](../app/obs/display-facade.ts)も対象候補。互換testが存在するだけでは製品必須の根拠にならない |
| R05 | 無作用の起動flag | [start-bridge](../bin/start-bridge.js)は--windows-nativeを受理するが起動分岐に使わない。Windows addonは現在mandatoryで、flagによる選択は不要 | 当面のCLI互換として残すか、非推奨案内後にparser・test・説明から撤去するか決める。mandatory addonや検証は削らない |
| R06 | 古い説明・コメントアウト | [substream facade](../app/obs/substream-facade.ts)の「OSN製品はnamed pipeを使う」、[reference RPC](../app/obs/reference-rpc.ts)の「OSN remains untouched」は現行official-only製品の説明に合わない。[VideoSettingsService](../app/services/settings-v2/video.ts)には旧dual-output等の大きなコメントアウトが残る | 現行構成に更新し、復活予定のないコメントアウトを整理。旧OSNの契約由来を説明するコメント、保存設定移行の説明まで一括削除しない |

### bridgeを所有したことで改善できる候補

| ID | 区分 | 対象・現状の根拠 | 改善案・影響と前提 |
| --- | --- | --- | --- |
| R07 | 映像設定の責務統合 | [VideoSettingsService](../app/services/settings-v2/video.ts)はlegacySettings→video反映、frontend state、factory fieldを別々に更新する。[SettingsService](../app/services/settings/settings.ts)のVideo保存はrefrectLegacyを呼ぶ。nativeの[Video保存](../native/obs-bridge/src/settings.cpp)はconfig保存、適用は別経路 | 保存・適用・実context読戻しを一つの明示契約に整理。0寸法補完や旧basic.ini移行を起動境界へ集約する候補。H02/H06/H12/H13と連携して失敗時整合・cacheを直してから重複適用を減らす。同値reset抑止はlibobsでも有用なので「OSN対策だから不要」としない |
| R08 | 統計の旧API fallback | [PerformanceService](../app/services/performance/performance.ts)はsnapshot関数がない場合statistics＋別frame getterへfallbackするが、現行[performance facade](../app/obs/performance-facade.ts)はsnapshotを常に提供し、childもowner APIへ転送する | 製品側はsnapshot必須にしてoptional型・旧fallback・専用testを縮小する候補。backend健康監視とエラー通知を維持し、main/childとcontext未確立時を検証。旧statistics API自体の外部利用は別確認 |
| R09 | 型変換境界の整理 | [ObsInput](../app/components/obs/inputs/ObsInput.ts)→[SettingsService](../app/services/settings/settings.ts)→[SettingsFacade](../app/obs/settings-facade.ts)でUI値をcurrentValueへ写し、metadataをコピーしてからfacadeが4fieldだけに絞り再変換する。serviceにはas anyが残る | UI modelとsettings wireの専用型を定義し、必要fieldだけを一度組み立てる。bool / list / int / float / resolution / pathの変換とlocalizationは維持。uint32 coercion等の挙動変更は単なる型整理と分離 |
| R10 | 旧不具合の互換再現 | [SourceProperty](../app/obs/source-properties.ts)の壊れたiterator、[SaveAdvanced](../native/obs-bridge/src/settings.cpp)のducking解除非適用などを旧挙動として固定している。色範囲の Full→Partial は H04 で修正済み | 「既存保存データを読める互換」と「旧不具合を再現する互換」を分離する。A04/A08等の仕様見直しと同じ変更で、製品期待値へtestを変更する。利用者に見える変更なので内部cleanup扱いだけで済ませない |
| R11 | エラー契約の統一 | [CompatibilityHost](../app/obs/compatibility-host.ts)は旧IPC結果enumを保つ一方、起動失敗はBridgeError等の例外で届く。[product loader](../app/obs/product-loader.ts)はbridgeのみ、[切断判定](../app/util/obs-ipc-error.ts)は文字列判定を含む | 製品内はcode付き起動/切断/非致命操作エラーへ統一し、旧結果値adapterを境界へ寄せる。spawn・provenance・timeout・backend exitの診断とfail-closedを維持。旧エラー表示を削るだけにせずE01/E02/E06の通知不足と連携 |
| R12 | source/property取得の集約 | [SourceProperties](../app/obs/source-properties.ts)は全descriptor snapshotを返せるが、製品は旧object getter/iterator風APIを使う。[Source](../app/obs/source-facade.ts)のgetはnative/plugin変更を考慮して毎回authoritative requestする | 更新単位のtyped snapshot/batchを製品向けに追加し、UIの連続sync IPCを減らす候補。無期限cacheへの置換はしない。main/childのRPC数、動的properties、pluginからの変更を計測して対象を絞る |
| R13 | batch・参照所有権の明示化 | [addItems](../app/obs/compatibility-helpers.ts)はJSで順番にscene.addを呼び、[source facade](../app/obs/source-facade.ts)はcreated/lookup wrapperにも旧release意味を保つ。RPC wrapper回収はS02、途中追加はC10/C11に既報 | transaction付きbatchとcreated/borrowed/retainedの明示契約へ整理する候補。単にreleaseを消したりlookupをcacheしたりしない。backend側rollback・frontend登録・RPC参照回収と保存互換を一体で設計し、故障注入で検証 |

### native・起動・イベント境界の追加候補

2026-11-19の追加読解でR14〜R21を追加（整理候補は計21件）。R01〜R13の細分化ではなく、
別に残っている実装・責務を挙げる。全てが即時削除可能という意味ではない。

| ID | 区分 | 対象・現状の根拠 | 整理案・影響と前提 |
| --- | --- | --- | --- |
| R14 | 非選択のfork API実装 | [CMake](../native/obs-bridge/CMakeLists.txt)はofficial runtime必須、OBS_USE_STOCK_API=ONでbackendにNAIR_OBS_UPSTREAM=1を定義する。一方[obs-adapter](../native/obs-bridge/src/obs-adapter.hpp)のelseにはStreamlabs専用canvas/mix/backstage APIが残り、[backend](../native/obs-bridge/src/backend.cpp)、[settings](../native/obs-bridge/src/settings.cpp)、[outputs](../native/obs-bridge/src/outputs.cpp)、[source properties](../native/obs-bridge/src/source-properties.cpp)にも非選択分岐がある | supported buildに合わせてfork専用branch・default macro=0・不要条件を撤去する候補。official側adapterの主canvas管理・private font・replayは必要。全test targetのcompile definitionsを確認し、旧分岐を試すtestも整理する。CMake拒否guardは維持。hashed recipeに触れるため既存receiptを修復せず新規provenanceで検証 |
| R15 | 停止済みの旧cache manager | [SourceCache](../native/obs-bridge/src/source-cache.cpp)はofficial buildでIsMedia=false、constructorはworkerを起動せずreturnする。旧get_file_info/get_playing手続き、予算計算、LRUではない独自再評価・poll・settings書換え処理がコードには残る。[backend](../native/obs-bridge/src/backend.cpp)はmanagerを作成しRegister/Notify/CheckFailure等を呼ぶ | official productに作用しないmanagerとcall site、専用testを縮小する候補。保存済みcaching/fileCaching metadataの保持と、未対応を明示する拒否契約は別に残す。stock full_decodeへ勝手に置き換えない。cache機能を新実装するなら別の機能判断とする |
| R16 | 旧runtime layoutの分岐 | [runtime-layout](../native/obs-bridge/src/runtime-layout.hpp)はupstream boolでofficial bin/64bit布局と旧fork直下布局を切り替え、[runtime layout test](../native/obs-bridge/tests/runtime-layout.cpp)は両方を検査する。現productはofficialのみ | 旧布局・不要bool引数・identityだけのModuleBinary等を縮小する候補。Qt付きproductとQtなしfixtureのobs-vst選別、frontend-tools除外は別の条件なので残す。旧inputs/build自体の削除とは分離 |
| R17 | backendへ送らない初期化引数 | [App startup](../app/app.ts)はOBS_API_initAPIへversionとSENTRY_MINIDUMP_URLを渡すが、[lifecycle facade](../app/obs/lifecycle-facade.ts)は型だけ検査してbackend.initにはlocale/config/runtimeだけを送る。SetWorkingDirectoryも事前設定後、backend.initのverified runtimeと一致検査する二段階契約 | app-owned初期化APIを必要引数へ縮小し、runtimeは検証済みownerから一度渡す案。InitShutdownSequenceはcallback停止として作用するので削除せず名前と終了順を見直す。minidump URL生成は[main process](../main.js)のElectron crashReporterでも使うため全体削除不可。backend dumpのlocal-only方針も維持 |
| R18 | 公開型・exportの重複管理 | [obs-api宣言](../obs-api/obs-api.d.ts)は旧NodeObs形を手書きし、substreamをoptionalとする一方、[compatibility facade](../app/obs/compatibility-facade.ts)は必ず提供する。snapshotは[PerformanceService](../app/services/performance/performance.ts)で別extension型を足す。[product loader](../app/obs/product-loader.ts)と[product RPC](../app/obs/product-rpc.ts)には同系export listとanyがある | 実facadeから製品用のpublic interfaceを一元化し、owner/childのexport漏れとoptional fallbackを減らす。wrapper private fieldsを含む実装型をそのまま公開しない。plugin settingsのopen schema、RPCの許可member、import時lazy動作は維持。R08/R09の局所整理とは別のAPI全体の契約整理 |
| R19 | source属性の旧poll通知 | [SourceEvents](../native/obs-bridge/src/source-events.cpp)は50ms周期でvideo inputの寸法/flagsを調べ、初期flags=0で初回通知を作る。製品は[SourcesService](../app/services/sources/sources.ts)のcallbackとrefreshSourceAttributes/getSourcesSizeの両方で属性を読む | source属性snapshot・更新generation・通知の責務を統合する候補。create応答へ初期flagsを含め、callbackと明示refreshの重複IPCを計測して減らす。capture寸法は非同期に確定し得るためpollを無条件撤去しない。audio-only/動的寸法・rename・remove・非表示時と初回通知の順序を試験 |
| R20 | 非対応の独立出力visibility surface | [Scene.addSources](../app/services/scenes/scene.ts)はstreamVisible/recordingVisible=trueを渡す。[scene facade](../app/obs/scene-facade.ts)と[obs-adapter](../native/obs-bridge/src/obs-adapter.hpp)は旧独立mask/canvas形を残すが、official版は主canvasと共通visibilityのみでfalse等を拒否する | 製品内は共通visibility・主canvasに絞り、不要な常時true引数や旧surfaceを境界へ隔離する候補。保存データ/外部要求に未対応maskがあれば明示拒否を残し、黙ってtrueへ変換しない。displayの配信/録画preview modeとreplay encoder選択まで一括削除しない |
| R21 | 旧N-API強制変換の再現 | [SettingsFacade](../app/obs/settings-facade.ts)は非finite intを0へ、[display facade](../app/obs/display-facade.ts)や[video facade](../app/obs/video-facade.ts)は数値をuint32へ変換するなど、旧Napi変換を再現してからJSON bridgeへ送る | app-owned型境界では非finite・負値・範囲外を明示拒否する契約へ見直せる。正常値の挙動は維持し、入力検証とbackendのrange/schema検証を揃える。H07と連携するが、不正値を旧方式でcoerceする互換の廃止はintentional behavior changeとしてtestと公開API影響を確認 |

R11の具体的な縮小対象として、[App startup](../app/app.ts)にはIPC.hostが非numberを返したときの
「実測のため成功扱い」分岐が残る。現[CompatibilityHost](../app/obs/compatibility-host.ts)は
enum値を返すかthrowするため、未知結果は明示エラーにできる。旧VERSION_MISMATCH等の結果表示は
現在の発生元を確認してadapterへ寄せる。
また[切断判定](../app/util/obs-ipc-error.ts)・[Sentry noise filter](../app/util/sentry-noise-filter.ts)・
diagnostic tag説明には旧「Failed to make IPC call」対策が残る。bridge codeへの移行後に旧patternと
それ専用のtestを縮小できるが、健康通知の重複抑止や意図的診断eventの通過を先に保証する。

### 製品機能・フォームに残る旧前提

追加読解でR22〜R28を追加し、整理候補は計28件。今回の実装検索と固定OBS 30.2.3原典の
照合による候補で、実機の機能確認や修正は未実施。旧OSN由来と確認できない残骸も明示する。

| ID | 区分 | 対象・現状の根拠 | 整理案・影響と前提 |
| --- | --- | --- | --- |
| R22 | stock pluginが読まない旧capture設定 | [DefaultManager](../app/services/sources/properties-managers/default-manager.ts)はgame_capture等へauto_capture_rules_path / auto_placeholder_* / window_placeholder_*をupdateする。[更新script](../bin/update-gamecapture.js)もStreamlabs CDNのルール一覧を取得する。しかし固定公式原典plugins/win-captureにはこれらのキーを読む処理が見つからず、repositoryのnative管理pluginにも消費側は見つからない。stockのany_fullscreen / window / hotkeyとcapture_overlaysは存在する | 非対応キーの自動注入・不要なupdateとルール取得script/assetの利用を整理する候補。自動選択ルール・待機画像等を製品として維持するなら機能移植を別途設計する。「不要コード削除」だけで旧機能同等としない。capture_overlaysはstockも使うため同時削除しない。CDNには今回アクセスしていない |
| R23 | 無効化された旧ログ診断 | [SourcesService](../app/services/sources/sources.ts)はRTVC不在時、getLatestObsLogの本文からDLL/VVFX失敗を解析しSentry attachmentを組み立てる。[bridge-crash](../main-process/bridge-crash.js)は安全方針により常にdata:nullを返すので本文解析は現在空文字に対して行われる。plugin一覧は[main](../main.js)で別途取得する | ログ本文の解析・空attachment・旧OSN path例と専用IPCを縮小し、登録結果・検証済みplugin inventory・安全なfailure codeによる診断へ置換する。RTVC不在の通知自体は残す。raw backend logをrenderer/Sentryへ再公開して診断を復活させない |
| R24 | 残存するmedia backup管理 | [DefaultManager](../app/services/sources/properties-managers/default-manager.ts)はmediaBackupを空objectで初期化し、設定変更後にsettings[mediaBackupFileSetting]を読む。mediaBackupFileSettingへの代入やmediaBackupを使う他の製品処理はrepository検索で見つからない。UserService/CustomizationServiceもこのmanager内で読まれない | 無用途のfield・追跡・不要注入を整理し、設定更新後の余分なnative settings取得を減らす。保存済みpropertiesManagerSettingsのmediaBackupを消すか保持するかは別判断。これは残存コードと確認しただけでOSN起因や旧upload機能の由来は断定しない。font downloadとFontLibraryServiceは使用中 |
| R25 | 設定schemaの後付け補正 | [SettingsService](../app/services/settings/settings.ts)はnativeフォーム取得後にBLACK_LIST_NAMES、Stream type、EnforceBitrate/ApplyServiceSettingsの非表示、DelaySecのUINT化、RecRBTimeのmin=1等を加える。[native settings](../native/obs-bridge/src/settings.cpp)は同じ非対応/非表示対象を生成し、replay時間をmin=0で提示する | 製品policyとnative共通schemaの責務を決め、重複・矛盾する制約を一元化する。ニコニコ固有制限・ログイン時無効化・翻訳は製品policyとして維持。RecRBTime=0の旧freeze説明を新[Replay実装](../native/obs-bridge/src/replay-output.cpp)の契約で再評価するが、計測せず0を許可しない。CenterSnappingは[DragHandler](../app/util/DragHandler.ts)が読むためblacklist全体を未実装扱いで消さない |
| R26 | property情報の旧shapeへの縮退 | [native properties](../native/obs-bridge/src/source-properties.cpp)はgroupをflatten、COLOR_ALPHAをCOLOR、FRAME_RATEを文字列listへ変換し、[ObsInput](../app/components/obs/inputs/ObsInput.ts)は旧enum/object iteratorを再びUI型へ変換する | bridge-owned descriptorからgroup・alpha・分数FPS等を保ったtyped formへ移行する候補。R12の取得batch化とは別の情報表現改善。既存property managerの順序/blacklist・翻訳・動的modified/ボタンを維持し、S01/S05とも連携。旧JSON設定の読込互換とフォームdescriptor互換を分ける |
| R27 | displayの旧race判定・追跡 | [VideoService](../app/services/video.ts)は旧「Invalid key provided to」「Failed to find key for destruction」をregexでwarn化するが、[Displays](../native/obs-bridge/src/displays.cpp)はinvalid_reference / Display key is not valid等を返す。Display.trackElementは50ms初期待機＋500ms周期でDOM寸法を追跡しmove/resizeとoffset/size取得を別呼出しする | codeとdisplay寿命/generationで消滅済み操作を判定し、位置/寸法/preview regionの一括操作やDOM resize通知を検討する。文字列判定だけの置換で全invalid_referenceを握り潰さない。初期待機・周期処理を不要と断定せずDPI、layout、スクロール、main/child閉鎖競合とIPC数を計測。display健康監視を別経路で維持 |
| R28 | 音声設定の分割所有 | [SettingsService](../app/services/settings/settings.ts)はAudioフォームへ独自device subcategoryを足し、保存時にpopしてWASAPI sourceの作成/削除/updateを行い、残りをnative settings保存へ渡す。既定音声sourceは[collection](../app/services/scene-collections/scene-collections.ts)にもあり、[AudioService](../app/services/audio/audio.ts)もdeviceを列挙する | backend Audio設定とcollection所有のglobal audio sourceを型・操作単位で明示分離し、配列末尾/popへの依存とdevice取得重複を減らす候補。まとめて変更するならsample rate/context reset・source作成失敗のtransactionを保証する。A06/A11/C11に関連するが単なる列挙方法の変更ではない。既存device IDとglobal channel保存互換は維持 |

R04のstub縮小対象はpropertyだけではない。[Scene facade](../app/obs/scene-facade.ts)の
deferUpdateBegin/End、getItemAtIdx/getItemsInRange、SceneFactory.createPrivateや、
[Input facade](../app/obs/source-facade.ts)のgetPublicSources等も常にnot_implementedを投げる。
今回検索した製品/testの該当呼出しは互換test中心だった。各memberの外部利用を確認して同じR04で
surface/test/RPC member公開を縮小する候補とし、APIごとに件数を水増ししない。
R06には[Dependabot](../.github/dependabot.yml)の旧OSN前提のElectron更新説明、nativeの「OBS 33」表記、
旧supplier/legacy routeが現在もsupportedと読める説明も含める。バージョン表記の整理と、
旧値拒否test・license原典・保存設定移行・歴史資料の削除は区別する。

### device・カテゴリ・secondaryの追加照合

整理候補は計30件。次の2件は前節の調査順序へ組み込み、全領域の調査終了とはしない。

| ID | 区分 | 対象・現状の根拠 | 整理案・影響と前提 |
| --- | --- | --- | --- |
| R29 | device列挙と旧名前解決 | [AudioService](../app/services/audio/audio.ts)は列挙のため実WASAPI sourceをcreate/releaseする。[SourcesService](../app/services/sources/sources.ts)のgetObsSourceSettingsには、hardwareService不存在でbodyがコメントアウトされたdevice名前解決loopも残る。video列挙は別の[SettingsFacade](../app/obs/settings-facade.ts)→[DirectShow列挙](../native/obs-bridge/src/settings.cpp) | device列挙の専用契約へ集約し、A06の副作用を避ける候補。公式obs_get_source_properties等のinstanceなし取得とpluginのdefault/device list仕様を確認してから採用する。空の名前解決loopは小整理可能だが、dshowの初回default選択・fixSourceSettingsと既存device IDを削らない。R28の設定/source所有とは別の列挙責務 |
| R30 | 未表示secondaryとカテゴリ所有 | [SettingsFacade](../app/obs/settings-facade.ts)はStreamSecond/空Hotkeysを含む旧category一覧を返し、[SettingsService](../app/services/settings/settings.ts)はStreamSecondを除去して製品categoryを足す。HotkeysのUIは[独自component](../app/components/settings/Settings.vue)と[HotkeysService](../app/services/hotkeys.ts)が担当。[backend初期化](../native/obs-bridge/src/backend.cpp)はservice1.jsonを読み、無ければStreamSecond取得経由でdefault secondary serviceを作成/保存する。[output facade](../app/obs/output-facade.ts)はverticalのみindex=1、それ以外の任意名を0へ写すが製品配信はhorizontal/mainを使う | 製品categoryとbackend settings categoryを分離し、空Hotkeys往復と生成後のcategory filterを縮小する候補。旧secondary serviceの常時初期化・保存・exportが必要か個別に確認し、不要なら保存migration境界へ隔離する。service1.jsonや外部API利用を確認せず削らない。任意名→mainのfallbackはtyped/明示拒否契約へ変更する判断が必要。現[SubstreamClient](../app/services/substream/SubstreamClient.ts)は別native APIでありsecondaryの残骸扱いにしない |

### 起動・終了の追加候補

整理候補は計32件。01の照合から追加したもので、起動/終了の修正承認ではない。

| ID | 区分 | 対象・現状の根拠 | 整理案・影響と前提 |
| --- | --- | --- | --- |
| R31 | 製品lifecycleの段階とdispose所有 | [App startup](../app/app.ts)のhost結果判定、working directory、libobs init、App.loadは別々に進み、[通常終了](../app/services/app/app.ts)も大きなtryにまとめられる。[installMainBridgeRpc](../app/obs/product-rpc.ts)は解除関数を返すが[loader](../app/obs/product-loader.ts)は保持しない。callback停止・個別signal解除・owner disconnectが別API | process/session created→libobs initialized→services ready→stopping/closedの明示phaseと、そのphaseに対応した失敗cleanup/disposeへ整理する候補。R17の引数縮小とは別の所有責務。C03/E05と連携し、保存失敗でもnative cleanupを試みる。RPC解除と参照回収をowner寿命へ結ぶが、閉鎖中のcleanup RPC/最終signalを早く拒否しない。自動再起動・配信再開は別機能で勝手に追加しない |
| R32 | 起動時の全資産検証の重複を解消 | 開発・配布版とも [Electron main](../main.js) が [bridge-runtime](../native/obs-bridge/runtime/bridge-runtime.cjs) で全件検証し、main window のトップフレームに検証済みパスを渡す。[RuntimeOwner](../app/obs/runtime-owner.ts) は公式 runtime 来歴検証を維持し、初回 backend 起動のみ全件再読込を省く。`--check-only` と backend 再生成では全件検証を残す | 初回起動中に検証後のファイル変更を全件再検出する保証はない。開発ステージの lease は維持。再生成用の validator の実装統合は別課題 |

シーンコレクションの復元では、[Scene.addSources](../app/services/scenes/scene.ts) が OBS から追加済みの項目を再検索せず、映像コンテキスト設定後の座標と保存属性を一度の state 登録で反映する。旧データで省略された属性の既定値と、属性取得・適用が失敗した場合の既定値での登録・例外伝播は維持する。通常のソース追加、保存形式、フォルダー復元、C10 のロールバック範囲は変更しない。
2026-11-25、同一開発ビルドで旧経路と実装後の経路を切り替え、25 ソース・2 シーン・4 フォルダーの合成データを隔離プロファイルで各 3 回復元した。中央値は項目登録・属性反映が 177 → 48 ms、復元本体が 610 → 492 ms、コレクション初期化全体が 871 → 761 ms。復元エラーはなく、アプリ状態と OBS の項目順・座標・表示は旧経路と一致した。起動全体やプレビュー描画の計測ではない。

### build・検証・登録範囲の追加候補

追加読解でR33〜R39を追加し、整理候補は計39件。不具合66件とは別台帳のまま。
旧OSN起因に限らず、official-only化後に責務や実際の接続を見直せるものを含む。

| ID | 区分 | 対象・現状の根拠 | 整理案・影響と前提 |
| --- | --- | --- | --- |
| R33 | build targetと旧cleanup入口 | [webpack](../webpack.config.js)はElectron 44依存に対しelectron29-main/renderer targetを指定する。[package scripts](../package.json)のclear:cacheは撤去済みadditional/.cacheを含み、clear-pluginsはroot pluginsを削る。一方現pluginはnative/obs-bridge/pluginsで管理される | targetを現在の実行環境に合わせるか、旧targetを維持する理由を明示。低いtargetだけでruntime不具合と断定しない。不要cleanup path/入口は非推奨化または縮小候補で、native pluginディレクトリを代わりに消す変更はしない。clear:cacheと証拠を消すnative:clearは別契約。旧利用先・script外利用を確認し、監査中に削除は実行しない |
| R34 | test runner・CIの未接続範囲 | [bin Jest](../jest.bin-config.js)は.test.jsのみ選び、[native setup](../native/obs-bridge/scripts/native-setup.test.cjs)、[native execution](../native/obs-bridge/scripts/native-execution.test.cjs)、[Node policy](../native/obs-bridge/scripts/node-runtime-policy.test.cjs)はnode:testの.test.cjs。[official verifier Jest suite](../native/obs-bridge/official/obs-bridge-official.test.js)も同configのroots/testMatch外。[標準scripts](../package.json)と[CI](../.github/workflows/test.yml)にこれらを実行する入口が見つからない。CIのnative compile/E2E/packageはあるがnative:test/CTestの直接実行はない | 既存suiteを正式な検証入口とCIへ接続し、Jestとnode:testを拡張子だけで混同しない。CTestはE2E成功の代理ではないので別のcoverageとして判断する。過去の手動成功は消さず、現在の自動gate範囲を明記。CIのstrict configure/build inlineと文書の手順も同じ契約へ整理できるが、download/buildとoffline unitの境界を維持 |
| R35 | plugin registryとSpout専用経路の二重管理 | [registry](../native/obs-bridge/plugins/deploy-registry.json)はSpoutをproviderとして含むが、[coordinator](../native/obs-bridge/plugins/obs-bridge-plugins.js)のsource implementation一覧はinputs()のあるproviderのみ。[Spout provider](../native/obs-bridge/plugins/spout/deploy.cjs)はprepare()のみで、[build/deploy](../native/obs-bridge/plugins/plugins-build.cmake)もobs_official_spoutを特別扱いする。Motion/NDIのcompiled providerとは契約が異なる | registryが列挙する役割を取得/配置/ソースbuild別に明示するか共通provider契約へ寄せ、SDK/helper/license/destinationの特別扱いを一か所へまとめる候補。Spoutは独立SDKと追加helperを持つため単にMotionの形へ合わせない。current pins/receipt/strict originを保ち、新recipeはfresh provenanceで検証。今の配置を壊れているとは判定しない |
| R36 | 型・UI・native登録inventoryの分離 | [source型](../app/services/sources/sources-api.ts)/[選択whitelist](../app/services/sources/sources.ts)/localeに旧外部typeが残り、official manifestはdecklink等を除外する。[NDI adapter](../native/obs-bridge/plugins/ndi/source/src/plugin-main.cpp)は受信以外のoutput/filterも登録するが[filter UI](../app/services/source-filters.ts)には含まれず、通常outputにはNDI選択経路がない | supported-new / restorable-legacy / virtual-app / externally-registeredを明示したinventoryへ分け、型・locale・plugin登録・受入範囲のずれを管理する候補。UIから到達しないNDI送信側等の取り込み継続/縮小は外部APIと保存復元利用を確認して判断。旧filter IDs、未知sourceのデータ保持、license・上流localeを削除対象と同一視しない。全asset consumer照合後に小整理を決める |
| R37 | mandatory package planの旧optional条件 | [stable config](../electron-builder/stable.config.js)はprepareBridgePackageを無条件実行した後、afterPackとextraMetadataをif(bridgePackage)で囲む。[preparer](../native/obs-bridge/scripts/obs-bridge-package.js)はofficial planを返すか例外を投げ、null返却のsupported branchはない。[local](../electron-builder/local.config.js)もstableを基に非公開化する | official-onlyの必須planとして無条件のmetadata設定/platform検査/copyへ整理する候補。公開許可guard、local publish禁止、mandatory addon、OSN等の残留node_modules除外は維持。条件削除だけでverify省略やruntime fallbackを作らず、全channel/local configのimportとpackage fixtureを確認する |
| R38 | encoder分類・設定名の複数管理 | [optimizer](../app/services/settings/optimizer.ts)のEncoderFamily/AllKeyDescriptions、[OutputSettings](../app/services/settings/output/output-settings.ts)のEEncoderFamily/obsEncoderToEncoderFamily/presetFields、[native SimpleSettings](../native/obs-bridge/src/encoder-config.hpp)と[列挙](../native/obs-bridge/src/settings.cpp)がmode/実ID/旧alias/presetキーを別々に管理する。optimizer Advanced QSV枝はQSVPreset、OutputSettingsはtarget_usage。NVENC presetもpresetとpreset2の選択が異なる | 実ID、UI alias、family、codec、Simple/Advanced fieldを明示して共通契約へ寄せる候補。nativeは登録propertyを確認して変換するためvendor名だけでschemaを決めない。現ニコニコ最適化はSimpleを選びAdvanced案は無効なので、未使用枝の差を現行最適化不具合と断定しない。unknown ID→x264 fallback、AMD/QSV旧ID、NVENC保存preset移行は個別に維持/拒否方針を判断。実encoder・GPU別の受入と外部保存データを確認してから縮小 |
| R39 | 未参照の製品media候補 | [media](../media)65fileを列挙し、custom-loader-icon.svg / dshow-input-icon.svg / image-source-icon.svg / nvoice_bg.png / rtvc/voice_image_back.png / test_icon.png / windows_bg.png / sound/facemask4.wavの8fileはtracked textの参照が見つからない。[SourcesShowcase](../app/components/sources/SourcesShowcase.vue.ts)のDshowInputIconは別のdisplay-icon.svgを使う | 元asset・生成bundle残留・外部保存pathを照合して小整理できる候補。OSN起因とは断定しない。Webpackのfile-loader、動的asset構築、builderのcopy範囲を確認し、license/第三者資産と実RTVC test音声は残す。現在のbundlesを監査中に削除せず、整理実装時のfresh compile/packageで残留を確認 |

### 不要と扱わないもの・既に撤去済みのもの

- [obs-api](../obs-api/index.js)やNodeObs / InputFactory等の名前、[compatibility contract](../app/obs/compatibility-contract.ts)は
  現行製品の依存境界。OSN風の名前だけで不要ではない。renameは大量のcall site変更と分けて判断する。
- [main/child reference RPC](../app/obs/reference-rpc.ts)、[product RPC](../app/obs/product-rpc.ts)、
  [CompatibilityHost](../app/obs/compatibility-host.ts)のowner寿命、lazy proxyは今も必要。
  子窓が同じbackendを使うこと、import時に未起動ownerへ問い合わせないことを維持する。
- backend選択値の拒否、runtime/stage/provenance検証、lease、mandatory Windows addonは残す。
  単一backend化は検証や旧値拒否を無くす理由にはならない。
- [Scene](../app/services/scenes/scene.ts)のfixupSceneItemWhenReady/安定待ちには旧構成を説明するコメントがあるが、
  capture sourceの寸法確定はofficial pluginでも非同期になり得る。「別processになったから待機不要」としない。
  readiness・cancel・timeoutの統合は候補だが、実deviceを確認せずfitToScreenの待機を撤去しない。
- [App startup](../app/app.ts)のobsConfigExistedと[collection初期化](../app/services/scene-collections/scene-collections.ts)の
  初期解像度補正はR07へ統合できるか確認する。preset初期導入と保存データ移行まで不要と断定しない。
- source/filter/scene/encoderの旧IDやsaved setting移行、NVENC旧preset対応、旧collection JSONの読込は
  保存データ互換のために必要。OSN runtime撤去と利用者データ移行の終了は別。
- obs-studio-node / crash-handler依存、legacy additional処理、OSN startup fallback、substreamの旧named-pipe実装、
  color-picker / node-libuiohook依存は既に撤去済み。今後の未実施cleanupとして二重計上しない。
  [SubstreamClient](../app/services/substream/SubstreamClient.ts)は現在native APIのみで、closeのno-opはsession所有を表す。
- 過去のinputs/build/receiptsと[復元資料](obs-osn-restore.md)は証拠・歴史として保持する。
  旧runtimeが不要という理由で監査中に削除したりreceiptを書き換えたりしない。

着手順の案は、R01/R02/R06の小整理→R14/R15/R16の非選択native整理→R08/R09/R17/R18の境界縮小→
R07/R10/R11/R13/R19/R20/R21の仕様・不具合対応。R22/R23/R24の残存処理も個別に縮小できるが、
R22の旧機能維持判断を先に行う。R25〜R28は製品policy・UI・状態所有の設計を伴う。
native recipe変更時は別途fresh provenance検証が必要。
各変更は直接関係するtest/typecheckと必要な製品確認を行い、互換surfaceの一括削除はしない。
この一覧は静的一巡の整理台帳であり、全未使用APIの不存在保証や外部互換廃止の承認ではない。

## 計測・追加確認候補

- 簡易配信 NVENC は FFmpeg 経由、独立録画のみ texture 版を優先する。
  [VideoCandidates](../native/obs-bridge/src/encoder-config.hpp) の選択は直ちに API 誤用ではない。
  GPU 転送・遅延を計測してから変更する。
- NDI の async 送信 buffer と planar 配置はrepository内SDKヘッダーを照合しP12/P13へ記録した。
  未定義timestampとfield情報の欠落は条件付きP14/P15へ分離した。
  framesyncは5ms毎に1024 samplesを要求するが、SDKはhostの必要cadenceでpullする契約。
  重複timestamp除外と組み合わせた実音声量・無音挿入・長時間同期はRuntimeの計測が必要。
  48kHzで1024 samples=約21.33msという算術だけで過剰再生を断定せず、件数には追加しない。
- source/filterとscene/itemの列挙はcallback内の借用pointerをvectorへ置き、列挙のlock解除後に
  descriptorを作る。固定OBSのscene列挙による一時addrefもcallback終了時にreleaseされる。
  bridge要求は直列化されており、読んだ管理pluginに独立した削除経路は見つからなかったため、
  通常製品のUAFと断定しない。外部plugin等の並行削除を許す場合は所有権の追加検証が必要。
- replayのmkv/mp4以外のcontainer/codec全組合せ、HLSの失敗時segment残存、custom muxer optionの
  拒否・詳細エラー通知は動的確認が残る。単一ファイル削除を複数segmentのcleanup保証としない。
- 多くの native fixture は `DisableAudioDucking=false`。通常ユーザーの Windows 設定を保護するため
  妥当だが、既定有効経路の検証証拠にはならない。
- RTVC は repository 内に plugin 実装ソースがなく、固定 DLL/runtime の取得・検証・配置コードのみ。
  今回の直接読解では内部の libobs 利用契約を監査できない。pin/hash 検証は runtime 正しさの証明ではなく、
  対応ソース・ビルド来歴の照合または明示同意した動的試験が必要。

## 問題と判断しなかった点

- capture plugin 登録前の D3D11 初期化、出力中の context reset guard。
- video/audio encoder の bind の区別、texture encoder の GPU rescale 設定。
- display の graphics context と callback drain、出力停止待機と timeout 時の参照保持。
- replay保存workerのjoin、packetのref保持、保存中outputのdrainは寿命保護がある。
  stop後の保存完了自体をnative不具合とせず、製品状態の不整合をO02へ分離した。
  固定OBSのoutput destroyも停止event待ち・end_capture_thread join・plugin destroyを経て解放する。
- transition.startのfalseは固定OBSでは不正transitionか「同一destかつ非active」の場合。
  通常切替の同一scene no-opを一般的な開始失敗とせず、新しい不具合IDにはしなかった。
- NDI alpha filterのbase effectはlibobs所有の借用参照であり、destroyで解放しない点は妥当。
  NDI receiverのframesync→receiverの破棄順もSDK契約と一致する。
- WASAPI の Realtime Work Queue 初期化・終了。
- NDI filter の `speaker_layout` 数値を channel count とする実装は、固定 OBS 30.2.3 の対応 enum では
  1/2/3/4/5/6/8 と一致するため、現バージョンの不具合として数えない。
- NDI RGB frame の `full_range` 初期値だけでは不具合と断定しない。libobs の video output が
  RGB 入力を full range として正規化する経路がある。
- collection の一括 scene item 追加は UI の `canAddSource` を経由しないが、固定 OBS の
  `obs_scene_add_internal` が active child の循環を検査して拒否する。
  [bridge の scene.add](../native/obs-bridge/src/backend.cpp) を自己参照 scene の無条件生成と断定しない。

これらは読んだ経路の所見であり、実機・長時間運用の受入証明ではない。

## 監査の進め方と残範囲

修正はこの監査と分離する。互換テストの期待値を盲目的に正解とせず、公式 API の契約と
N Air の意図した仕様に基づいて決める。実機試験は別途明示同意を得る。

### 静的確認の到達範囲

| 領域 | 今回読んだ経路 | 残る確認 |
| --- | --- | --- |
| host・通信・終了 | runtime owner、addon spawn/request/close、backend envelope、EventQueue、main IPC 中継、製品の終了手順 | deadline と異常終了の動的試験、第三者 editor の終了 |
| 設定・映像・音声 | 起動/reset、Advanced、Video、Audio、Output/Stream/General 保存、encoder bind、monitoring/ducking | 設定変更と全 UI 状態同期、保存失敗の動的試験 |
| source・scene・property | create/update/remove/release、scene/item registryと固定OBS列挙/削除寿命、filter変更、property descriptor とフォーム、main/child reference RPCの回収、collection の source/scene/filter ノード | 外部pluginからの並行削除、復元時の実 resource rollback、実子窓の長時間反復 |
| 出力・replay・substream | prepare/start/stop、encoder 選択、callback異常、replay packet保持/mux/save、保存中停止と製品signal対応、substream 所有権 | mux/container 全組合せ、保存要求/停止競合の製品動的試験、実接続の再接続 |
| 管理プラグイン | Spout 共有 texture、NDI 受信/output/filter、SDK送信保持・plane配置・破棄順、Motion private scenes、alpha filter | NDI framesync/field/timestampの実挙動、Motion 中断の動的再現、RTVC 内部は実装ソース不在で未監査 |
| 製品呼び出し | properties / CUSTOMCAST manager、streaming/replay 状態、performance polling、健康サービス、transitions、collection 読込・保存・manifest/backup・deloadと並行世代、作成/復元途中失敗、子警告集約、audio換算/fader/meter寿命、video settings/cache、main-process IPC と終了、meter worker 異常 | collection 切替と autosave・復元/保存失敗の製品試験、各機能の利用者通知 |

上表の読解可能な主要経路の通常系・異常系・寿命を一巡し、静的監査の初回区切りとした。
未完了箇所は残欄に保持する。全不具合不存在の保証や、外部実装・未読経路を確認済みにする意味ではない。
以降は失敗注入・製品統合・実機/長時間試験で到達条件と影響を絞り、所見を否定・限定した場合も理由を残す。

今回の追加mock probeでは、collection load/save競合2件、RootNode保存世代混合、replay stop後wrote、
VideoContextの別wrapper変更後cache、RPCのfilter/fader/meter解放後上限とitem別wrapper残存を確認した。
RPC probeの初回はmock ownerが毎回別facadeを返す不適切なfixtureで失敗し、固定facadeへ直して再実行した。
製品ソースは修正しておらず、これらを実backend・実機症状の再現として扱わない。

追加境界probeでは、実TSから抽出したScene.addSourcesとcompatibility helperの途中失敗、
SourcesService.addSourceのmanager ctor失敗、SceneItemsNodeのhotkey子errors未集約、
AudioServiceの負offset変換・faderの0無視・削除時destroy/complete不在を確認した。
NDI sentinelの100倍はBigIntでsigned int64範囲外と照合しただけで、native未定義動作の再現ではない。
今回の範囲でコードと固定契約から追加確定できた所見は上記IDへ保存した。
外部NDI/RTVC内部、実device/OS設定、GPU失敗、実mux/配信、長時間競合の到達条件は静的読解やmockでは
確定できないため、未完了の受入項目として残す。これらを検査済みや問題なしとは扱わない。
