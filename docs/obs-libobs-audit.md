# OBS bridge・libobs 連携全体の静的監査

更新: 2026-11-18。対象: `870283860` の公式 OBS 30.2.3 bridge。

## 状態と範囲

**監査継続中・未修正。** この文書は検出事項の台帳であり、製品受入完了や全不具合の網羅を示さない。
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

## ホスト・映像設定

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| H01 | 確認 | `obs_set_ui_task_handler` の登録がない。公式 WASAPI が既定再生 endpoint 変更時に投入する `OBS_TASK_UI` の音声モニタリング reset は、handler 不在では libobs に破棄される。全 WASAPI キャプチャの切替不良と一般化しない | [Qt host](../native/obs-bridge/src/qt-host.hpp)、[backend](../native/obs-bridge/src/backend.cpp)。OBS 原典 `plugins/win-wasapi/plugin-main.cpp`、`libobs/obs.c` | UI task の実行・寿命・終了時 drain を確認し、既定再生先切替のモニタリング試験を追加 |
| H02 | 確認 | `video.set` が `SetVideo` の失敗を応答へ反映せず、`invalid_argument` も無視する。GPU/reset 失敗でも通常応答となる。libobs の reset 失敗時に旧コンテキストが残る保証はない | [VideoOperation](../native/obs-bridge/src/backend.cpp)、[ResetVideo](../native/obs-bridge/src/obs-adapter.hpp)、[facade](../app/obs/video-facade.ts) | 互換テストを見直し、不正設定と初期化失敗を区別して通知する試験 |
| H03 | 確認 | `ForceGPUAsRenderDevice` はフォーム・保存には存在するが、描画初期化への反映がない。adapter 0 固定そのものを API 誤用とは断定しない | [Advanced](../native/obs-bridge/src/settings.cpp)、[backend](../native/obs-bridge/src/backend.cpp) | 意図した設定仕様を確認。iGPU/dGPU と capture/encoder の組合せを実機検証 |
| H04 | 互換 | `ConfigRange` が Full と Partial の両方を `VIDEO_RANGE_PARTIAL` にする。旧 getter の再現が実際の映像設定にも使われる | [ConfigRange](../native/obs-bridge/src/video-settings.cpp)、[互換試験](../native/obs-bridge/tests/video-facade.test.cjs) | getter 互換と実設定を分離する方針を決め、Full/Limited の画素・保存復元を確認 |
| H05 | 確認 | フォームの RGB は `ConfigFormat` に対応せず I420 に落ちる。公式 OBS 側は BGRA に対応する | [Advanced](../native/obs-bridge/src/settings.cpp)、[ConfigFormat](../native/obs-bridge/src/video-settings.cpp) | RGB 選択後の実コンテキスト・保存復元・encoder 対応を確認 |
| H06 | 確認 | 詳細設定は config を変更・保存してから映像 reset 等を実行する。適用失敗を返しても保存値を戻さず、保存・UI・実コンテキストが不一致になり得る | [SaveAdvanced](../native/obs-bridge/src/settings.cpp)、[ApplyAdvancedVideo](../native/obs-bridge/src/backend.cpp) | 適用失敗時の状態保持方針を決め、失敗直後と再起動後の整合を試験 |
| H07 | 確認 | 設定 schema 検証は構造・型中心で min/max・選択肢を検証しない。SDR/HDR レベル等の範囲外が native 適用へ進む。Audio 保存も任意の非ゼロ sample rate・未知のチャンネル文字列を受理する | [ValidateAgainst / SaveAudio](../native/obs-bridge/src/settings.cpp) | repository の許容仕様を確定し、境界値・未知値の保存拒否と無変更を確認 |
| H08 | 確認 | 分数 FPS フォームは分子100万まで提示するが保存は500未満に限定。`30000/1001` 等で分子だけ旧値のまま、分母だけ更新され得る。共通 FPS 選択・直接 config 読込とは別経路 | [Video / SaveVideo](../native/obs-bridge/src/settings.cpp) | 30000/1001、60000/1001、既約/非既約分数の保存・適用・復元を確認 |
| H09 | 条件付き | 起動時 `ResetConfiguredVideo` は `OBS_VIDEO_FAIL` も不正設定と同じ default 解像度・30 FPS 再試行に回し、成功時は保存設定を変更する。hardware 失敗と設定修復の区別が不足 | [ResetConfiguredVideo](../native/obs-bridge/src/backend.cpp) | 戻り値ごとの原因・通知・保存値保持を確認 |
| H10 | 確認 | 詳細出力設定はメモリ上 config / encoder settings を変更後、streamEncoder.json、recordEncoder.json、basic.ini を順番に保存する。途中の書込み失敗に rollback がなく、実行中設定と次回起動、配信と録画の設定世代が分かれ得る。個々の safe save は複数ファイルの一括成功を保証しない | [SaveOutput / PersistDocument](../native/obs-bridge/src/settings.cpp)、[SetEncoderSettings](../native/obs-bridge/src/outputs.cpp) | 各保存段階の失敗を注入し、メモリ・全ファイル・再起動後の整合を確認。既報の Windows rename 失敗の原因と同一とは断定しない |
| H11 | 確認 | 配信設定の保存は先に runtime の service を置換し、次に service.json を保存する。ファイル保存失敗でも旧 service を戻さず、操作は失敗応答なのに次の配信には新設定、再起動後には旧設定が使われ得る | [SaveStream](../native/obs-bridge/src/settings.cpp)、[SetService](../native/obs-bridge/src/outputs.cpp) | 保存失敗時の service identity・保存値・再起動後の復元を確認。H10 の複数ファイル問題とは別 |
| H12 | 確認 | `refrectLegacy` は video setter の例外を warning にした後も frontend を要求した safeSettings へ更新する。`output_active` 等で適用が拒否された場合でも、UI の解像度・FPS と実 context が一致しない。H02 の native 正常応答化とは別に、例外が届いた経路にも不整合がある | [refrectLegacy](../app/services/settings-v2/video.ts)、[setSettings](../app/services/settings/settings.ts)、[RootNode.load](../app/services/scene-collections/nodes/root.ts) | setter 拒否後の実 context・UI・collection の baseResolution とレイアウトを確認。warning を出すこと自体を無通知と扱わない |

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

## Spout・NDI

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| P01 | 確認 | Spout sender 変更判定はサイズ・形式だけで共有 handle を比較しない。同名・同寸法・同形式の resource 再作成で旧 texture を保持する経路がある | [win_spout_sender_has_changed](../native/obs-bridge/plugins/spout/source/win-spout-source.cpp) | 同名 sender の共有 handle 差替え・再起動を試験 |
| P02 | 確認 | Spout の共有 texture open 失敗でも initialized=true。sender 情報が不変なら通常再試行に戻れず黒画面になる経路がある | [win_spout_source_init](../native/obs-bridge/plugins/spout/source/win-spout-source.cpp) | open 失敗→同じ sender の復帰と retry 間隔を確認 |
| P03 | 確認 | NDI 未対応 FourCC はログのみで処理を続け、再利用 frame の旧 format のまま出力し得る | [ndi_source_thread_process_video2](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 未対応形式のフレームを拒否し、次の対応形式へ復帰する試験 |
| P04 | 条件付き | NDI I420/NV12 分岐は plane 0 のみ設定し、必要な追加 plane/stride を設定しない。受信設定で実際にこれらが返る条件は未確認 | [ndi_source_thread_process_video2](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 固定 NDI API の返却形式契約を確認し、到達可能な形式の plane を試験 |
| P05 | 確認 | NDI video filter の destroy は graphics context を取得せず stage surface / texrender を破棄する。公式 libobs の source destroy callback は graphics context を自動取得しないため、GPU resource の破棄が実行されない経路がある | [ndi_filter_destroy](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp)。OBS 原典 `libobs/obs-source.c`、`libobs/graphics/graphics.c`、`texture-render.c` | filter 作成・描画・削除の反復で resource 解放と graphics 診断を確認 |
| P06 | 確認 | NDI video filter は `gs_stagesurface_map` の失敗を確認せず、map 先を memcpy に使う。直前に pointer を null に戻すため map 失敗で不正アクセスへ進む経路がある。サイズ変更時も旧 mapped surface を先に破棄し、その後新 surface を unmap する | [ndi_filter_offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp)。OBS 原典 `libobs-d3d11/d3d11-subsystem.cpp` | map/create 失敗の frame 解放・送信抑止、mapped 状態での resize を試験 |
| P07 | 確認 | NDI output は sender 作成または data capture 開始失敗後の cleanup が不足。`started=false` では stop が戻り、destroy も sender / I444 変換 buffer を解放しない。再 start で pointer を上書きし得る | [ndi_output_start / stop / destroy](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp) | 失敗後 destroy・再 start の sender/buffer 解放を試験。製品の通常配信経路はこの output を選んでいない |
| P08 | 確認 | NDI output は FPS を double から `int(fps * 100)/100` に変換し、分数 FPS を正確に伝えない。例: 24000/1001 が 2397/100 になる | [ndi_output_rawvideo](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-output.cpp) | OBS の分子・分母を保持し、24000/1001・30000/1001 等の送信 metadata を確認 |
| P09 | 確認 | NDI filter の sender 再作成、stage surface 作成、video output open/connect の戻り値を確認せず通常処理を継続する。sender null を送信 API に渡すなど、初期化失敗を利用者へ報告しない経路がある。SDK が null をどう処理するかは未確認 | [ndi_filter_update / offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp) | 段階ごとの失敗を注入し、callback 登録・frame lock・送信を開始しないことを確認 |
| P10 | 確認 | NDI video filter の専用 video output は寸法変更時だけ再作成される。一方 tick は現在の FPS を更新し、送信 metadata はその新 FPS を使うため、同寸法で FPS を変更すると専用 output の cadence と申告 FPS が不一致になる | [ndi_filter_tick / raw_video / offscreen_render](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-filter.cpp) | 同じ解像度で30→60 FPS等へ変更し、output info・送信頻度・metadata の一致を確認 |

## プロパティ・参照寿命・Motion

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| S01 | 確認 | checkable group の native descriptor に `longDescription` がなく、facade は必須 string として検証する。NDI source の PTZ group が該当し、properties 取得で `invalid_reply` → session close に進む。NDI Runtime 不在では source 自体が登録されず、この経路には到達しない | [Properties](../native/obs-bridge/src/source-properties.cpp)、[validDescriptor](../app/obs/source-properties.ts)、[PTZ group](../native/obs-bridge/plugins/ndi/source/src/obs-ndi-source.cpp) | 実際の native descriptor を通す契約試験と、NDI / CUSTOMCAST 設定表示を確認 |
| S02 | 確認 | main RPC registry は wrapper を強参照する。properties snapshot と property の個別 wrapper は独立 handle を持ち release 経路がないため、child 経由の反復取得で stale pruning の対象にならず、10000件の上限に達し得る。子窓終了時の registry 解放もない | [register / isLive](../app/obs/reference-rpc.ts)、[SourceProperties / SourceProperty](../app/obs/source-properties.ts)、[hasHandle](../app/obs/bridge-session.ts) | child の properties 表示・再取得・窓開閉を反復。snapshot 参照寿命と所有権を定義し、上限到達と解放を試験 |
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
| C07 | 確認 | scene filter の読込は ScenesNode.loadItem から await せず呼び、SceneFiltersNode の loadErrors を親へ収集しない。filter 作成失敗を子 node が記録しても親 scene は成功扱いになり、RootNode の部分読込警告へ載らない。非同期 beforeLoad 等の拒否にも呼出し側 catch がない | [ScenesNode.loadItem](../app/services/scene-collections/nodes/scenes.ts)、[SceneFiltersNode](../app/services/scene-collections/nodes/scene-filters.ts)、[ArrayNode.load](../app/services/scene-collections/nodes/array-node.ts)、[RootNode.load](../app/services/scene-collections/nodes/root.ts) | filter.add 失敗の実コード mock probe で子 errors=1 / 親 errors=0 を確認。source filter 側の明示的集約と区別し、scene filter の警告と復元完了待ちを試験 |
| C08 | 確認 | collection の duplicate は指定 ID の JSON を新 ID に copy した後、insertCollection が現在の application state を同じ新 ID へ保存して上書きする。非アクティブ collection の一覧から複製すると、選んだ collection ではなく現在開いている内容の複製になる。失敗時に autosave を再開する finally もない | [duplicate / insertCollection](../app/services/scene-collections/scene-collections.ts)、[一覧からの複製](../app/components/studio/EditableSceneCollection.vue.ts) | 実コードの2 method を抽出した mock probe で inactive 指定の copy が active 状態で置換されることを確認。異なる2 collection の UI 複製と保存失敗後の autosave を試験 |

## 出力・イベント・製品側の異常処理

| ID | 分類 | 所見・影響条件 | 根拠 | 必要な検証・対応 |
| --- | --- | --- | --- | --- |
| O01 | 確認 | app の replay 保存は先に Saving へ変更し、同期例外は runObsOp が報告して握り戻すだけ。output_inactive / output_events_failed / 通信断などで native completion signal が来ないと Saving が残り、再保存操作ができない。非同期 writing_error には Running への復帰処理がある | [saveReplay / handleOBSOutputSignal](../app/services/streaming/streaming.ts)、[runObsOp](../app/util/sentry-obs-breadcrumb.ts)、[output.saveReplay](../native/obs-bridge/src/outputs.cpp) | 保存要求の同期拒否と通信断で UI 状態・利用者通知を確認。native の非同期保存失敗と区別 |
| E01 | 確認 | 切断判定の正規表現は `Backend disconnected` 完全一致だが native transport は診断 suffix 付きで投げ、timeout 文言も対象外。その最初の失敗は健康サービスで切断として認識されない。session は閉じるため、次の polling で `Backend session is closed` を受ければ認識する。永久無通知とは断定しない | [isObsBackendIpcLostMessage](../app/util/obs-ipc-error.ts)、[Connection::Request](../native/obs-bridge/src/transport.cpp)、[getState](../app/services/performance/performance.ts) | 実際の native エラー形と code を使う試験。初回検知と次回 polling による遅延検知を分ける |
| E02 | 確認 | Outputs 内部の queue overflow / callback 例外は failed を立てるが、外側 EventQueue のような backend 終了通知に直結せず、次の操作へ `output_events_failed` を返す。BridgeSession はこの code で close せず、健康サービスも切断と判定しないため、output signal を失ったまま製品状態が残り得る | [Enqueue / Callback / Check / GetPerformanceCounters](../native/obs-bridge/src/outputs.cpp)、[request](../app/obs/bridge-session.ts)、[切断判定](../app/util/obs-ipc-error.ts) | 内側 output queue の失敗を注入して健康通知・UI・停止/終了を確認。外側 queue の fail-closed と区別 |
| E03 | 条件付き | SourceEvents の worker は snapshot/vector/JSON 作成等を外側で catch しないため、allocation 例外が thread から脱出すると backend terminate に至る。一方 publish 例外は generation を消して通知なく購読を止める。正常な外側 queue overflow は別途強制終了処理がある | [Run / Created](../native/obs-bridge/src/source-events.cpp)、[EventQueue](../native/obs-bridge/src/event-queue.hpp) | allocation/publisher 失敗注入で worker の失敗方針・健康通知を確認。通常操作の再現済み crash として扱わない |
| E04 | 確認 | child→main の bridge RPC timeout は一律10秒だが、owner の substream.start/stop は既存出力 drain のため60秒まで待つ。10秒を超える正常な停止で child は owner_unavailable を受け、owner は処理を継続し結果応答は破棄される。child の失敗表示と実際の出力状態が分かれ得る | [IPC 中継](../main.js)、[NativeBridgeTransport.request](../app/obs/native-transport.ts)、[Substream::Shutdown](../native/obs-bridge/src/substream.cpp) | main/child の停止遅延を注入し deadline と実状態を確認。timeout 後の無条件 retry は二重操作になるため避ける |
| E05 | 確認 | app の通常終了は広い try 内で collection 保存・解放等を行い、途中例外で残りの callback 解除と IPC.disconnect を飛ばすが finally は shutdownComplete を送る。renderer が閉じれば job により backend は強制終了するため、backend の graceful Stop と録画/replay 終端処理を実行しない経路がある | [shutdownHandler](../app/services/app/app.ts)、[shutdownComplete](../main.js)、[Connection::Close](../native/obs-bridge/src/transport.cpp) | collection 保存・transition 解放等の段階別失敗で、保存失敗通知と独立した backend cleanup を確認。正常終了の既存成功とは別 |
| E06 | 条件付き | AudioMeters の Batch/JSON 作成等の例外は worker が catch して stopped=true にするが、ログ・失敗イベント・全体の健康状態へ通知しない。performance polling は meter 状態を参照しないため、backend が動いたまま meter 更新だけ止まり得る。後続の meter 操作は session_closed / Audio meters are stopped を返すが、BridgeSession を閉じず現行切断判定の文言にも一致しない | [PublishLoop / Operation](../native/obs-bridge/src/audio-meters.hpp)、[Sample](../native/obs-bridge/src/performance.cpp)、[request](../app/obs/bridge-session.ts)、[切断判定](../app/util/obs-ipc-error.ts) | allocation 例外等を注入し meter 停止の健康通知を確認。外側 EventQueue overflow による backend 強制終了は別経路であり、これを無通知停止と一般化しない |

## 計測・追加確認候補

- 簡易配信 NVENC は FFmpeg 経由、独立録画のみ texture 版を優先する。
  [VideoCandidates](../native/obs-bridge/src/encoder-config.hpp) の選択は直ちに API 誤用ではない。
  GPU 転送・遅延を計測してから変更する。
- NDI のインターレース受信、framesync とタイムスタンプ、async 送信 buffer の保持契約、
  planar 送信の連続配置契約は SDK 契約の追加照合が必要。断定した件数には含めない。
- 多くの native fixture は `DisableAudioDucking=false`。通常ユーザーの Windows 設定を保護するため
  妥当だが、既定有効経路の検証証拠にはならない。
- RTVC は repository 内に plugin 実装ソースがなく、固定 DLL/runtime の取得・検証・配置コードのみ。
  今回の直接読解では内部の libobs 利用契約を監査できない。pin/hash 検証は runtime 正しさの証明ではなく、
  対応ソース・ビルド来歴の照合または明示同意した動的試験が必要。

## 問題と判断しなかった点

- capture plugin 登録前の D3D11 初期化、出力中の context reset guard。
- video/audio encoder の bind の区別、texture encoder の GPU rescale 設定。
- display の graphics context と callback drain、出力停止待機と timeout 時の参照保持。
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
| source・scene・property | create/update/remove/release、scene/item registry、property descriptor とフォーム、main/child reference RPC、collection の source/scene/filter ノード | 非同期 filter 変更、borrowed item の最終寿命、復元時の実 resource rollback |
| 出力・replay・substream | prepare/start/stop、encoder 選択、callback、replay packet保持/mux/save、substream 所有権 | mux/container 全組合せ、保存要求と停止競合、実接続の再接続 |
| 管理プラグイン | Spout 共有 texture、NDI 受信/output/filter、Motion private scenes、alpha filter | NDI SDK 契約、Motion 中断の動的再現、RTVC 内部は実装ソース不在で未監査 |
| 製品呼び出し | properties / CUSTOMCAST manager、streaming/replay 状態、performance polling、健康サービス、transitions、collection 読込・保存・manifest/backup・deload、video settings、main-process IPC と終了、meter worker 異常 | collection 切替と autosave の競合、復元・保存失敗の製品試験、各機能の通知 |

未完了箇所は上表に残す。範囲ごとに通常系・異常系・寿命を一巡し、新しい独立所見が出ない
段階を静的監査の区切りとする。全不具合不存在の保証や、未読経路を確認済みにする意味ではない。
追加確認で所見を否定・限定した場合も理由を残す。
