/**
 * TODO(#1579): OSN 専用の暫定回避策 (issue #1609)。公式 OBS ベースのブリッジ (#1579) を取り込むときは、
 * services/audio-lag-recovery ディレクトリごと削除し、app-services.ts の登録も消すこと。
 * 関連箇所は `TODO(#1579)` で検索できる。
 * #1579 のブランチではこのディレクトリを削除済み。n-air_development を取り込んだときに
 * このファイルが変更/削除の競合になったら、変更を取り込まずに削除のほうを選ぶこと
 * (#1579 では原因が解消しているので、この回避策は要らない)。
 *
 * obs-studio-node 0.25.56 同梱の libobs (Streamlabs 版 30.2.4sl41) は、obs_reset_audio2() で
 * 音声バッファリングの上限が 0 になってしまう (issue #1608)。そのため、ソースの音声が少しでも
 * 遅れて届くと吸収できず、OBS はそのソースを配信・録画に混ぜずに捨て続ける
 * (ログに「audio is lagging ... Restarting source audio.」が約21msごとに出続ける)。
 * 音量メーターとモニタリングは動き続けるので、ユーザーは気づけない。
 *
 * この状態を OBS ログから検知し、そのソースの同期オフセットを遅れの分だけ OBS 側で上げて戻す。
 * - 警告のたびの再始動で音声の配置がやり直されるので、上げた同期オフセットはすぐに反映される
 * - AudioService の state は変えないので、シーンコレクションには保存されず、再起動で元の値に戻る
 * - 代わりに、そのソースの音は上げた分だけ遅れる
 * 発生したことは Sentry に warning で送る。戻せたときはユーザーに知らせない。
 * 上げる量が上限を超えて戻せなかったときは、そのソースの音が配信・録画に乗らないままになるので、
 * ダイアログで知らせて再起動を勧める (ソースを作り直さない限り、遅れの元は消えないため)。
 */
import fs from 'fs';
import path from 'path';

import * as remote from '@electron/remote';
import { AppService } from 'services/app';
import { AudioService } from 'services/audio';
import { Inject } from 'services/core/injector';
import { Service } from 'services/core/service';
import { InitAfter } from 'services/core/service-initialization-observer';
import { $t } from 'services/i18n';
import { SourcesService } from 'services/sources';
import { StreamingService } from 'services/streaming';
import { WindowsService } from 'services/windows';
import { StringDecoder } from 'string_decoder';
import { SentryReport } from 'util/sentry-report';

import * as obs from '../../../obs-api';

import { LagDetector, LineSplitter, parseLagLine, planRecovery, TLagTrigger } from './lag-detector';

const POLL_INTERVAL_MS = 1000;
/** 1回の読み取りの上限。これを超えた分は次の読み取りに回す */
const MAX_READ_BYTES = 4 * 1024 * 1024;
/** 1回の起動で Sentry に送る回数の上限 */
const MAX_REPORTS_PER_SESSION = 5;

async function findLatestLogFile(logDir: string): Promise<string | null> {
  // OSN のログのファイル名は 'yyyy-mm-dd hh-mm-ss.txt' なので、名前が最大のものが最新。
  // 毎秒呼ぶので、並べ替えずに1回なめて最大を求める
  let latest: string | null = null;
  for (const f of await fs.promises.readdir(logDir)) {
    if (f.endsWith('.txt') && (latest === null || f > latest)) latest = f;
  }
  return latest ? path.join(logDir, latest) : null;
}

@InitAfter('AudioService')
export class AudioLagRecoveryService extends Service {
  @Inject() private audioService: AudioService;
  @Inject() private sourcesService: SourcesService;
  @Inject() private streamingService: StreamingService;
  @Inject() private windowsService: WindowsService;
  @Inject() private appService: AppService;

  private logDir = path.join(remote.app.getPath('userData'), 'node-obs', 'logs');
  private logFile: string | null = null;
  private position = 0;
  private decoder = new StringDecoder('utf8');
  private splitter = new LineSplitter();
  private detector = new LagDetector();
  private polling = false;
  private startedAt = Date.now();

  private recoveries = new Map<string, number>();
  /** 諦めたソースの、諦めたときの OBS 側の同期オフセットと保存値 (ms) */
  private gaveUp = new Map<string, { obsMs: number; savedMs: number }>();
  /** 諦めたことを Sentry に送ったソース */
  private giveUpReported = new Set<string>();
  private reportCount = 0;
  private pollErrorLogged = false;

  init() {
    window.setInterval(() => {
      this.poll().catch((e) => {
        // ログフォルダがないなど、毎秒同じ失敗を繰り返しうるので1回だけ出す
        if (this.pollErrorLogged) return;
        this.pollErrorLogged = true;
        console.warn('AudioLagRecoveryService: poll failed', e);
      });
    }, POLL_INTERVAL_MS);
  }

  private async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const latest = await findLatestLogFile(this.logDir);
      if (!latest) return;
      if (latest !== this.logFile) {
        // OBS が起動し直すと新しいログファイルになる。OBS 側のソースも作り直されて
        // 上げた同期オフセットは失われるので、ソースごとの記録も捨てる
        this.logFile = latest;
        this.position = 0;
        this.decoder = new StringDecoder('utf8');
        this.splitter.reset();
        this.detector.reset();
        this.recoveries.clear();
        this.gaveUp.clear();
        this.giveUpReported.clear();
      }

      const { size } = await fs.promises.stat(latest);
      if (size < this.position) this.position = 0;
      if (size === this.position) return;

      const length = Math.min(size - this.position, MAX_READ_BYTES);
      const buffer = Buffer.alloc(length);
      const handle = await fs.promises.open(latest, 'r');
      let bytesRead = 0;
      try {
        ({ bytesRead } = await handle.read(buffer, 0, length, this.position));
      } finally {
        await handle.close();
      }
      this.position += bytesRead;

      const lines = this.splitter.push(this.decoder.write(buffer.subarray(0, bytesRead)));
      const now = Date.now() - this.startedAt;
      for (const line of lines) {
        const lag = parseLagLine(line);
        if (!lag) continue;
        const trigger = this.detector.record(lag.sourceName, lag.overByMs, lag.elapsedMs ?? now);
        if (trigger) this.recover(trigger);
      }
    } finally {
      this.polling = false;
    }
  }

  private recover(trigger: TLagTrigger) {
    const sourceId = trigger.sourceName;
    const source = this.sourcesService.getSource(sourceId);
    // ログには N Air が管理しないソース (設定画面の一時ソースなど) も出るので、それは無視する
    if (!source || !source.audio) return;

    const audioSource = this.audioService.getSource(sourceId);
    if (!audioSource) return;

    let obsInput: obs.IInput;
    let obsMs: number;
    try {
      obsInput = source.getObsInput();
      obsMs = AudioService.timeSpecToMs(obsInput.syncOffset);
    } catch (e) {
      console.warn('AudioLagRecoveryService: failed to read sync offset', e);
      return;
    }

    // 諦めたあとにユーザーが音声遅延を変えると、保存値と OBS 側の値が変わり、上げた分も消える。
    // そのときは諦めを解除して、次の検知から新しい値で判定し直す。
    // OBS 側の値だけを比べると、上げた後の値とたまたま同じ値に変えられたときに解除できないので、
    // 保存値も比べる。
    // 今回の検知は変える前に出た行を含みうる (遅れ幅が古い) ので使わない。
    // 検知のあとの待ち時間 (cooldownMs) のあいだに、残りの古い行も読み捨てられる。
    // 値が変わっていなければ、何度検知しても結果は同じなので何もしない
    const savedMs = audioSource.syncOffset;
    const gaveUpAt = this.gaveUp.get(sourceId);
    if (gaveUpAt !== undefined) {
      if (gaveUpAt.obsMs !== obsMs || gaveUpAt.savedMs !== savedMs) this.gaveUp.delete(sourceId);
      return;
    }

    const plan = planRecovery(obsMs, savedMs, trigger.overByMs);
    const recoveryCount = (this.recoveries.get(sourceId) ?? 0) + 1;
    const report = {
      sourceType: source.type,
      overByMs: trigger.overByMs,
      count: trigger.count,
      addMs: plan.addMs,
      totalBumpMs: plan.totalBumpMs,
      recoveryCount,
      logElapsedMs: trigger.elapsedMs,
    };

    if (plan.nextObsMs === null) {
      this.gaveUp.set(sourceId, { obsMs, savedMs });
      console.warn('AudioLagRecoveryService: gave up recovering lagging audio source', report);
      // 音声遅延を変えるたびに諦め直すことがあるので、Sentry にはソースごとに1回だけ送る。
      // ダイアログは、まだ音が乗っていないことを知らせるために毎回出す
      if (!this.giveUpReported.has(sourceId)) {
        this.giveUpReported.add(sourceId);
        this.report('give-up', 'audio lagging source could not be recovered', report);
      }
      this.notifyGaveUp(source.name).catch((e) => {
        console.warn('AudioLagRecoveryService: failed to show dialog', e);
      });
      return;
    }

    try {
      obsInput.syncOffset = AudioService.msToTimeSpec(plan.nextObsMs);
    } catch (e) {
      console.warn('AudioLagRecoveryService: failed to update sync offset', e);
      return;
    }

    this.recoveries.set(sourceId, recoveryCount);
    console.warn('AudioLagRecoveryService: recovered lagging audio source by sync offset', report);
    this.report('recover', 'audio lagging source recovered by sync offset', report);
  }

  private getDialogParent(): Electron.BrowserWindow {
    if (this.windowsService.isChildWindowShown()) {
      const child = this.windowsService.getWindow('child');
      if (child) return child;
    }
    return this.windowsService.getWindow('main') ?? remote.getCurrentWindow();
  }

  /** 戻せなかったソースを知らせ、再起動を勧める。配信中なら止まることも伝え、既定は「後で」にする */
  private async notifyGaveUp(sourceName: string) {
    const choice = await remote.dialog.showMessageBox(this.getDialogParent(), {
      type: 'warning',
      buttons: [$t('audio.lagRecoveryRestart'), $t('common.later')],
      title: $t('common.confirm'),
      message: $t('audio.lagRecoveryGaveUpMessage', { name: sourceName }),
      detail: $t('audio.lagRecoveryGaveUpDetail'),
      noLink: true,
      cancelId: 1,
      defaultId: 1,
    });
    if (choice.response === 0) {
      this.appService.relaunch();
    }
  }

  private report(kind: 'recover' | 'give-up', message: string, report: Record<string, unknown>) {
    // 戻せなかったときはソースごとに1回だけなので、件数の上限にかかわらず送る
    if (kind === 'recover') {
      if (this.reportCount >= MAX_REPORTS_PER_SESSION) return;
      this.reportCount += 1;
    }
    const state = this.streamingService.state;
    SentryReport.message('AudioLagRecoveryService', kind, message, {
      level: 'warning',
      fingerprint: ['AudioLagRecoveryService', kind],
      tags: {
        'audioLag.sourceType': String(report.sourceType),
        'audioLag.streaming': String(state.streamingStatus),
        'audioLag.recording': String(state.recordingStatus),
      },
      extra: report,
    });
  }
}
