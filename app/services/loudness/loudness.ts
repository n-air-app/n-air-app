import * as Sentry from '@sentry/vue';
import { NodeObs } from 'obs/api';
import { BehaviorSubject, Observable } from 'rxjs';
import { distinctUntilChanged } from 'rxjs/operators';
import { Inject, mutation, PersistentStatefulService } from 'services/core';
import { $t } from 'services/i18n';
import { ObsIpcHealthService } from 'services/obs-ipc-health';
import { SettingsService } from 'services/settings';
import { ISourceFilter, SourceFiltersService } from 'services/source-filters';

import { nextGainStep, prevGainStep } from './loudness-gain';
import { loudnessLevel, nextOffTarget } from './loudness-level';

export function isLoudnessMeterSupported(): boolean {
  return NodeObs.OBS_loudness_supported();
}

/**
 * 公式 OBS バックエンドで計測した配信ミックスのラウドネス。
 * EBU R 128 / ITU-R BS.1770 準拠。単位は LUFS (range のみ LU)。
 * 値が確定していない (計測開始直後・無音) 項目は null。
 */
export interface ILoudness {
  momentary: number | null; // 400ms
  shortTerm: number | null; // 3s
  integrated: number | null; // 計測開始からの平均 (ゲート付き)
  range: number | null; // LRA
}

export type LoudnessStatus = 'stopped' | 'running' | 'unavailable';

interface ILoudnessState {
  // ガイドの目標値 (LUFS)。初期値はニコニコ動画のラウドネスノーマライゼーション基準と同じ -15
  targetLufs: number;
  showPanel: boolean;
}

const POLL_INTERVAL_MS = 200;
// 失敗したら、この間隔で計測を再試行する (最後の値で繰り返す)
const RETRY_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
// この回数続けて失敗したら、使えないと表示して Sentry に送る。起動直後の一時的な失敗では表示も送信もしない
const UNAVAILABLE_AFTER_FAILURES = 3;

const EMPTY_LOUDNESS: ILoudness = {
  momentary: null,
  shortTerm: null,
  integrated: null,
  range: null,
};

type LoudnessCommand = Parameters<typeof NodeObs.OBS_loudness_call>[0];

/** RPC エラーコードと、ネイティブトランスポートの失敗を分類する。 */
function failureKind(e: unknown): string {
  if (e instanceof Error) {
    const code = (e as NodeJS.ErrnoException).code;
    if (typeof code === 'string') return code;
    if (e.message.startsWith('Backend request timed out')) return 'timeout';
    if (e.message.startsWith('Backend disconnected')) return 'disconnected';
  }
  return 'other';
}

/** 計測のどの操作が、どれだけ待って失敗したかを持つ。 */
class LoudnessCallError extends Error {
  constructor(
    readonly fn: string,
    readonly kind: string,
    readonly elapsedMs: number,
    cause: unknown,
  ) {
    super(`OBS loudness ${fn}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'LoudnessCallError';
  }
}

export class LoudnessService extends PersistentStatefulService<ILoudnessState> {
  @Inject() private settingsService: SettingsService;
  @Inject() private sourceFiltersService: SourceFiltersService;
  @Inject() private obsIpcHealthService: ObsIpcHealthService;

  static defaultState: ILoudnessState = {
    targetLufs: -15,
    showPanel: true,
  };

  private loudnessSubject = new BehaviorSubject<ILoudness>(EMPTY_LOUDNESS);
  /** 配信トラックのラウドネス */
  loudness: Observable<ILoudness> = this.loudnessSubject.asObservable();

  private statusSubject = new BehaviorSubject<LoudnessStatus>('stopped');
  status: Observable<LoudnessStatus> = this.statusSubject.asObservable();

  private offTargetSubject = new BehaviorSubject<boolean>(false);
  /** 配信音声が目標から外れている (小さい・大きい) か。ミキサーのゲインの色分けに使う。無音の間は直前の状態を保つ */
  offTarget: Observable<boolean> = this.offTargetSubject.pipe(distinctUntilChanged());

  // 計測するか (enable / disable で切り替える)
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  // 続けて失敗した回数。値を取得できたら 0 に戻す
  private failures = 0;
  private firstFailureAt: number | null = null;
  private firstEnabledAt: number | null = null;
  // Sentry に送るのは1回の起動で1回だけ
  private unavailableReported = false;
  private recoveryReported = false;
  private meterId: number | null = null;
  private meterTrack: number | null = null;
  // enable/disable が連続しても start/stop が並行しないように直列化する
  private lifecycle: Promise<void> = Promise.resolve();

  get targetLufs(): number {
    return this.state.targetLufs;
  }

  get showPanel(): boolean {
    return this.state.showPanel ?? true;
  }

  setShowPanel(showPanel: boolean): void {
    this.SET_SHOW_PANEL(showPanel);
    // 再表示したときは、パネルの表示 (mount) で enable される
    if (!showPanel) this.disable();
  }

  @mutation()
  private SET_SHOW_PANEL(showPanel: boolean): void {
    this.state = { ...this.state, showPanel };
  }

  setTargetLufs(targetLufs: number): void {
    if (!Number.isFinite(targetLufs)) return;
    this.SET_TARGET_LUFS(targetLufs);
  }

  @mutation()
  private SET_TARGET_LUFS(targetLufs: number): void {
    this.state = { ...this.state, targetLufs };
  }

  /**
  * 計測を始める。パネルが表示されたときに呼ぶ (すでに有効なら何もしない)。
   * パネルが作り直されても (コンパクトモードの切り替えなど) 計測を続けるため、パネルが消えても止めない。
   * 止めるのはパネルを非表示に設定したときだけ
   */
  enable(): void {
    if (this.running) return;
    this.running = true;
    this.firstEnabledAt ??= Date.now();
    this.lifecycle = this.lifecycle.then(() => this.start());
  }

  /** 計測を止める */
  disable(): Promise<void> {
    if (this.running) {
      this.running = false;
      this.lifecycle = this.lifecycle.then(() => this.stop());
    }
    return this.lifecycle;
  }

  /**
   * 配信に乗る音声トラック (0 始まり)。
    * 公式 OBS ブリッジの配信出力と同じ規則:
   * シンプルモードは 0 固定、詳細モードは AdvOut.TrackIndex - 1。
   * native の設定読み出しを避けるため、SettingsService の state (保存時に更新される) から読む
   */
  getStreamingTrack(): number {
    const output = this.settingsService.state.Output ?? {};
    if (output.Mode !== 'Advanced') return 0;
    const trackIndex = Number(output.TrackIndex);
    return Number.isInteger(trackIndex) && trackIndex >= 1 ? trackIndex - 1 : 0;
  }

  /**
   * ゲイン (ゲインフィルタ) の現在値 (dB)。ユーザーが自分で追加したゲインフィルタも同じものとして扱う。
   * 複数あれば先頭のもの。ゲインフィルタがない、または無効なら 0
   */
  getGain(sourceId: string): number {
    const filter = this.findGainFilter(sourceId);
    return filter?.visible ? Number(filter.settings.db ?? 0) : 0;
  }

  /**
   * ゲインを設定する。ゲインフィルタがあれば値を更新し (無効なら有効にする)、なければ先頭 (他のフィルタより前) に追加する。
   * 0 にしてもゲインフィルタは削除しない (ユーザーが自分で追加したものかもしれないため)
   */
  setGain(sourceId: string, db: number): void {
    if (!Number.isFinite(db)) return;
    const existing = this.findGainFilter(sourceId);
    if (existing) {
      this.sourceFiltersService.updateSettings(sourceId, existing.name, { db });
      if (!existing.visible && db !== 0) this.sourceFiltersService.setVisibility(sourceId, existing.name, true);
      return;
    }
    if (db === 0) return;

    const name = this.sourceFiltersService.suggestName(sourceId, $t('filters.gain'));
    this.sourceFiltersService.add(sourceId, 'gain_filter', name, { db });
    const count = this.sourceFiltersService.getFilters(sourceId).length;
    if (count > 1) this.sourceFiltersService.setOrder(sourceId, name, -(count - 1));
  }

  /** ゲインを次の段階に上げ、上げた後の値を返す。上限に達していれば何もせず null */
  gainUp(sourceId: string): number | null {
    const next = nextGainStep(this.getGain(sourceId));
    if (next === null) return null;
    this.setGain(sourceId, next);
    return next;
  }

  /** ゲインを前の段階に下げ、下げた後の値を返す。下限に達していれば何もせず null */
  gainDown(sourceId: string): number | null {
    const prev = prevGainStep(this.getGain(sourceId));
    if (prev === null) return null;
    this.setGain(sourceId, prev);
    return prev;
  }

  private findGainFilter(sourceId: string): ISourceFilter | undefined {
    return this.sourceFiltersService.getFilters(sourceId).find((filter) => filter.type === 'gain_filter');
  }

  private async start(): Promise<void> {
    this.clearRetry();
    if (!this.running || this.meterId !== null) return;
    try {
      // 所有レンダラーを再読み込みした場合に残ったメーターもリセットする
      this.call('destroyAll');
      await this.createMeter();
    } catch (e) {
      this.handleFailure(e);
      return;
    }
    if (this.statusSubject.getValue() !== 'unavailable') this.statusSubject.next('running');
    this.schedulePoll();
  }

  private async stop(): Promise<void> {
    if (this.running) return;
    this.clearRetry();
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    await this.destroyMeter();
    this.failures = 0;
    this.firstFailureAt = null;
    this.loudnessSubject.next(EMPTY_LOUDNESS);
    this.offTargetSubject.next(false);
    if (this.statusSubject.getValue() !== 'unavailable') {
      this.statusSubject.next('stopped');
    }
  }

  private async createMeter(): Promise<void> {
    const track = this.getStreamingTrack();
    const res = this.call('create', track);
    this.meterId = res.meterId;
    this.meterTrack = track;
  }

  private async destroyMeter(): Promise<void> {
    if (this.meterId === null) return;
    const meterId = this.meterId;
    this.meterId = null;
    this.meterTrack = null;
    try {
      NodeObs.OBS_loudness_call('destroy', meterId);
    } catch {
      // 切断済みならバックエンド終了時に片付く
    }
  }

  private schedulePoll(): void {
    // poll も start/stop と同じ lifecycle で直列化し、stop の途中でメーターを触らないようにする
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      this.lifecycle = this.lifecycle.then(() => this.poll());
    }, POLL_INTERVAL_MS);
  }

  private async poll(): Promise<void> {
    if (!this.running || this.meterId === null) return;

    try {
      // 出力設定で配信トラックが変わっていたらメーターを作り直す
      if (this.getStreamingTrack() !== this.meterTrack) {
        await this.destroyMeter();
        await this.createMeter();
      }
      const res = this.call('get', this.meterId ?? undefined);
      const loudness: ILoudness = {
        momentary: res.momentary ?? null,
        shortTerm: res.shortTerm ?? null,
        integrated: res.integrated ?? null,
        range: res.range ?? null,
      };
      this.loudnessSubject.next(loudness);
      const level = loudnessLevel(loudness.shortTerm, this.targetLufs);
      this.offTargetSubject.next(nextOffTarget(this.offTargetSubject.getValue(), level));
    } catch (e) {
      await this.destroyMeter();
      this.handleFailure(e);
      return;
    }

    // メーターを作れても値を取れないことがあるので、失敗の回数は値を取れてから戻す
    if (this.statusSubject.getValue() !== 'running') this.statusSubject.next('running');
    if (this.failures > 0) this.handleRecovered();
    if (this.running) this.schedulePoll();
  }

  private call(fn: LoudnessCommand, arg?: number) {
    const startedAt = Date.now();
    let res: ReturnType<typeof NodeObs.OBS_loudness_call>;
    try {
      res = arg === undefined ? NodeObs.OBS_loudness_call(fn) : NodeObs.OBS_loudness_call(fn, arg);
    } catch (e) {
      throw new LoudnessCallError(fn, failureKind(e), Date.now() - startedAt, e);
    }
    if (fn === 'create' && !Number.isSafeInteger(res?.meterId)) {
      throw new LoudnessCallError(fn, 'invalid_reply', Date.now() - startedAt, new Error('Invalid loudness meter ID'));
    }
    if (fn === 'get' && !res) {
      throw new LoudnessCallError(fn, 'invalid_reply', Date.now() - startedAt, new Error('Missing loudness snapshot'));
    }
    return res ?? {};
  }

  private clearRetry(): void {
    if (this.retryTimer === null) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /**
  * 失敗したら間隔を空けて計測を再試行する。OBS セッション自体は再接続しない。
   * 起動直後は一時的に失敗しうるので、何回か続けて失敗してから使えないと表示する
   */
  private handleFailure(e: unknown): void {
    this.meterId = null;
    this.meterTrack = null;
    this.loudnessSubject.next(EMPTY_LOUDNESS);
    this.offTargetSubject.next(false);

    this.failures += 1;
    this.firstFailureAt ??= Date.now();
    // 接続し直し続けるので、ログに出すのは使えないと判断するまで
    if (this.failures <= UNAVAILABLE_AFTER_FAILURES) {
      console.warn(`LoudnessService: nair-loudness call failed (${this.failures})`, e);
    }
    if (this.failures >= UNAVAILABLE_AFTER_FAILURES) {
      if (this.statusSubject.getValue() !== 'unavailable') this.statusSubject.next('unavailable');
      this.reportUnavailable(e);
    }

    if (!this.running) return;
    const delay = RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length) - 1];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.lifecycle = this.lifecycle.then(() => this.start());
    }, delay);
  }

  private handleRecovered(): void {
    const failures = this.failures;
    const sinceFirstFailureMs = this.firstFailureAt === null ? null : Date.now() - this.firstFailureAt;
    this.failures = 0;
    this.firstFailureAt = null;
    console.info('LoudnessService: nair-loudness recovered', { failures, sinceFirstFailureMs });

    // 使えないと送った後に直ったなら、ずっと使えないのか一時的だったのかを知るために送る
    if (!this.unavailableReported || this.recoveryReported) return;
    this.recoveryReported = true;
    Sentry.withScope((scope) => {
      scope.setLevel('warning');
      scope.setFingerprint(['nair-loudness-recovered']);
      scope.setExtras({ failures, sinceFirstFailureMs });
      Sentry.captureMessage('nair-loudness recovered after being unavailable');
    });
  }

  private reportUnavailable(e: unknown): void {
    if (this.unavailableReported) return;
    // バックエンドが落ちると計測もできなくなる。そのことは ObsIpcHealthService が送るので、重ねて送らない
    if (this.obsIpcHealthService.isLost) return;
    this.unavailableReported = true;

    const kind = e instanceof LoudnessCallError ? e.kind : failureKind(e);
    const fn = e instanceof LoudnessCallError ? e.fn : 'unknown';
    const now = Date.now();

    Sentry.withScope((scope) => {
      scope.setFingerprint(['nair-loudness-unavailable', kind]);
      scope.setTags({
        'loudness.kind': kind,
        'loudness.fn': fn,
        'loudness.backend': 'official-bridge',
      });
      scope.setExtras({
        failures: this.failures,
        elapsedMs: e instanceof LoudnessCallError ? e.elapsedMs : null,
        sinceFirstFailureMs: this.firstFailureAt === null ? null : now - this.firstFailureAt,
        sinceFirstEnabledMs: this.firstEnabledAt === null ? null : now - this.firstEnabledAt,
        uptimeMs: Math.round(performance.now()),
      });
      Sentry.captureException(e);
    });
  }
}
