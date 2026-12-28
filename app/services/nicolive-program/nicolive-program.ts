import * as Sentry from '@sentry/vue';
import { BehaviorSubject } from 'rxjs';
import { Inject } from 'services/core/injector';
import { mutation, StatefulService } from 'services/core/stateful-service';
import { EStreamingState, StreamingService } from 'services/streaming';
import { UserService } from 'services/user';
import { fakeScheduleSummary, isFakeMode } from 'util/fakeMode';

import { MAX_PROGRAM_DURATION_SECONDS } from './nicolive-constants';
import {
  calcServerClockOffsetSec,
  CommentModifier,
  CreateResult,
  EditResult,
  isOk,
  NicoliveClient,
} from './NicoliveClient';
import { NicoliveFailure, openErrorDialogFromFailure } from './NicoliveFailure';
import { OneCommeRelation } from './OneCommeRelation';
import { ProgramSchedules } from './ResponseTypes';
import { NicoliveProgramStateService } from './state';

type Schedules = ProgramSchedules['data'];
export type Schedule = Schedules[0];

export interface ScheduleSummaryItem {
  nicoliveProgramId: string;
  status: Schedule['status'];
  /** 番組タイトル。取得できなかった場合は undefined */
  title?: string;
  thumbnailUrl?: string;
  isMemberOnly?: boolean;
  /** 放送開始(予定)時刻 (秒) */
  onAirBeginAt: number;
  /** 放送終了予定時刻 (秒) */
  onAirEndAt: number;
}

/** パネル初期画面に表示する、放送中/テスト中の番組と直近の予約番組 */
export interface ScheduleSummary {
  current: ScheduleSummaryItem | null;
  reserved: ScheduleSummaryItem | null;
}

type ProgramState = {
  programID: string;
  status: 'reserved' | 'test' | 'onAir' | 'end';
  title: string;
  description: string;
  endTime: number;
  startTime: number;
  vposBaseTime: number; // unix time
  isMemberOnly: boolean;
  viewUri: string; // Ndgr View URL
  viewers: number;
  comments: number;
  adPoint: number;
  giftPoint: number;
  showPlaceholder: boolean;
  moderatorViewUri?: string;
  password?: string;
};

export interface INicoliveProgramState extends ProgramState {
  /**
   * 永続化された状態をコンポーネントに伝えるための一時置き場
   * 直接ここを編集してはいけない、stateService等の操作結果を反映するだけにする
   */
  autoExtensionEnabled: boolean;
  panelOpened: boolean | null; // 初期化前はnull、永続化された値の読み出し後に値が入る
  isLoggedIn: boolean | null; // 初期化前はnull、永続化された値の読み出し後に値が入る

  isFetching: boolean;
  isExtending: boolean;
  isStarting: boolean;
  isEnding: boolean;

  // 永続化しない情報だが、ProgramStateにもたせたいためここに置く
  serverClockOffsetSec?: number; // in seconds
}

export enum PanelState {
  INACTIVE = 'INACTIVE',
  OPENED = 'OPENED',
  CLOSED = 'CLOSED',
  COMPACT = 'COMPACT',
}

export class NicoliveProgramService extends StatefulService<INicoliveProgramState> {
  @Inject('NicoliveProgramStateService') private stateService: NicoliveProgramStateService;
  @Inject() userService: UserService;
  @Inject() private streamingService: StreamingService;

  private stateChangeSubject = new BehaviorSubject(this.state);
  stateChange = this.stateChangeSubject.asObservable();

  client: NicoliveClient = new NicoliveClient();

  oneCommeRelation = new OneCommeRelation(); // NicoliveProgramServiceに寄生する

  static programInitialState: ProgramState = {
    programID: '',
    status: 'end',
    title: '',
    description: '',
    endTime: NaN,
    startTime: NaN,
    vposBaseTime: NaN,
    isMemberOnly: false,
    viewUri: '',
    viewers: 0,
    comments: 0,
    adPoint: 0,
    giftPoint: 0,
    showPlaceholder: false,
  };

  static initialState: INicoliveProgramState = {
    ...NicoliveProgramService.programInitialState,
    autoExtensionEnabled: false,
    panelOpened: null,
    isLoggedIn: null,
    isFetching: false,
    isExtending: false,
    isStarting: false,
    isEnding: false,
  };

  init(): void {
    super.init();

    this.stateService.updated.subscribe({
      next: (persistentState) => {
        this.setState(persistentState);
      },
    });

    this.userService.userLoginState.subscribe({
      next: (user) => {
        this.setState({ isLoggedIn: Boolean(user) });
        if (!user) {
          this.setState(NicoliveProgramService.programInitialState);
        }
      },
    });

    // UserServiceのSubjectをBehaviorに変更するのは影響が広すぎる
    this.setState({
      isLoggedIn: this.userService.isLoggedIn(),
    });
  }

  private setState(partialState: Partial<INicoliveProgramState>) {
    const nextState = {
      ...this.state,
      ...partialState,
      ...(partialState.status !== undefined && partialState.status !== 'test'
        ? { showPlaceholder: false }
        : {}),
    };
    this.refreshProgramStatusTimer(this.state, nextState);
    this.refreshAutoExtensionTimer(this.state, nextState);
    this.refreshSentryProgramInfo(this.state, nextState);
    this.SET_STATE(nextState);
    this.stateChangeSubject.next(nextState);
    this.oneCommeRelation.update();
  }

  @mutation()
  private SET_STATE(nextState: INicoliveProgramState): void {
    this.state = nextState;
  }

  // corrected clock in milliseconds
  public correctedNowMs(rawNow = Date.now()): number {
    return rawNow - (this.state.serverClockOffsetSec ?? 0) * 1000;
  }

  /**
   * Statisticsメッセージから統計情報を更新する
   */
  public updateStatisticsFromMessage(stats: {
    viewers?: number;
    comments?: number;
    adPoint?: number;
    giftPoint?: number;
  }): void {
    this.setState(stats);
  }

  /**
   * 番組スケジュールから表示すべき番組を選ぶ
   * 1. テスト中または放送中の番組があればその番組を返す
   * 2. 予約番組があるなら最も近い予約番組を返す
   */
  static findSuitableProgram(schedules: Schedules): null | Schedule {
    // テスト中・放送中の番組があればそれで確定
    const currentProgram = schedules.find(
      (s) => s.socialGroupId.startsWith('co') && (s.status === 'test' || s.status === 'onAir'),
    );
    if (currentProgram) return currentProgram;

    let nearestReservedProgram: null | Schedule = null;
    for (const s of schedules) {
      // ユーザー生放送以外は無視
      if (!s.socialGroupId.startsWith('co')) continue;
      if (s.status === 'end') continue;

      // 一番近い予約放送を選ぶ
      if (!nearestReservedProgram || s.onAirBeginAt < nearestReservedProgram.onAirBeginAt) {
        nearestReservedProgram = s;
      }
    }
    return nearestReservedProgram;
  }

  static isProgramExtendable(state: INicoliveProgramState): boolean {
    return (
      state.status === 'onAir' && state.endTime - state.startTime < MAX_PROGRAM_DURATION_SECONDS
    );
  }

  static format(timeInSeconds: number): string {
    if (Number.isNaN(timeInSeconds)) return '--:--:--';
    const absTime = Math.abs(timeInSeconds);
    const s = absTime % 60;
    const m = Math.floor(absTime / 60) % 60;
    const h = Math.floor(absTime / 3600);
    const sign = Math.sign(timeInSeconds) > 0 ? '' : '-';
    const ss = s.toString(10).padStart(2, '0');
    const mm = m.toString(10).padStart(2, '0');
    const hh = h.toString(10).padStart(2, '0');
    return `${sign}${hh}:${mm}:${ss}`;
  }

  get hasProgram(): boolean {
    return Boolean(this.state.programID);
  }

  get isProgramExtendable(): boolean {
    return NicoliveProgramService.isProgramExtendable(this.state);
  }

  get isShownPlaceholder(): boolean {
    return this.state.showPlaceholder;
  }

  showPlaceholder() {
    this.setState({
      showPlaceholder: true,
    });
  }

  hidePlaceholder() {
    if (this.state.showPlaceholder) {
      this.setState({
        showPlaceholder: false,
      });
    }
  }

  async createProgram(startStreaming = false): Promise<CreateResult> {
    if (isFakeMode()) {
      await this.fetchProgram();
      return CreateResult.CREATED;
    }
    const result = await this.client.createProgram();
    if (result === 'CREATED') {
      await this.fetchProgram();
      if (startStreaming) {
        if (this.streamingService.state.streamingStatus === EStreamingState.Offline) {
          await this.streamingService.toggleStreamingAsync();
        }
      }
    }
    return result;
  }

  async fetchProgramPassword(nicoliveProgramId: string): Promise<string | undefined> {
    const programPassword = await this.client.fetchProgramPassword(nicoliveProgramId);
    if (
      !programPassword.ok
      && 'meta' in programPassword.value
      && programPassword.value.meta.errorCode !== 'NOT_PASSWORD_PROGRAM'
    ) {
      if (!isOk(programPassword)) {
        throw NicoliveFailure.fromClientError('fetchProgramPassword', programPassword);
      }
    }
    return programPassword.ok ? programPassword.value.password : undefined;
  }

  /**
   * 番組情報を state に反映せず、放送中(テスト中含む)の番組と直近の予約番組の概要だけを取得する
   */
  async fetchScheduleSummary(): Promise<ScheduleSummary> {
    if (isFakeMode()) return fakeScheduleSummary();
    const schedulesResponse = await this.client.fetchProgramSchedules();
    if (!isOk(schedulesResponse)) {
      throw NicoliveFailure.fromClientError('fetchProgramSchedules', schedulesResponse);
    }
    // 番組を取得する前でもカウントダウン(correctedNowMs)がサーバー時刻基準になるよう補正を反映する
    if (schedulesResponse.serverDateMs !== undefined) {
      this.setState({ serverClockOffsetSec: calcServerClockOffsetSec(schedulesResponse) });
    }
    const userSchedules = schedulesResponse.value.filter((s) => s.socialGroupId.startsWith('co'));
    const currentCandidates = userSchedules.filter((s) => s.status === 'test' || s.status === 'onAir');
    const reservedCandidates = userSchedules
      .filter((s) => s.status === 'reserved')
      .sort((a, b) => a.onAirBeginAt - b.onAirBeginAt);

    const toItem = async (s: Schedule): Promise<ScheduleSummaryItem | null> => {
      let title: string | undefined;
      let thumbnailUrl: string | undefined;
      let isMemberOnly: boolean | undefined;
      let status = s.status;
      try {
        const res = await this.client.fetchProgram(s.nicoliveProgramId);
        if (isOk(res)) {
          title = res.value.title ?? undefined;
          thumbnailUrl = res.value.socialGroup?.thumbnailUrl;
          isMemberOnly = res.value.isMemberOnly;
          // 番組表APIは終了の反映が遅れることがあるため、番組情報APIの状態を優先する
          status = res.value.status;
        } else if (res.diag?.httpStatus === 404) {
          // 削除された番組は番組表APIに残り続けることがあるが、番組情報APIは404を返す
          return null;
        }
      } catch {
        // タイトルが取れなくても概要は表示する
      }
      if (status === 'end') return null;
      return {
        nicoliveProgramId: s.nicoliveProgramId,
        status,
        title,
        thumbnailUrl,
        isMemberOnly,
        onAirBeginAt: s.onAirBeginAt,
        onAirEndAt: s.onAirEndAt,
      };
    };
    // 番組表APIの status は予約番組のテスト期間(開始30分前〜)に 'test' になるが、番組情報APIは
    // 開始時刻まで 'reserved' のままで、開始・終了もできない。そのため、候補の取り方は番組表APIの
    // status によるが、「放送中/予約」の振り分けは番組情報APIで確定した status で行う
    const items: ScheduleSummaryItem[] = [];
    for (const item of await Promise.all(currentCandidates.map(toItem))) {
      if (item) items.push(item);
    }
    // 予約番組は、実際に reserved と確認できる最初の1件が見つかるまで開始時刻順に確認する
    for (const s of reservedCandidates) {
      const item = await toItem(s);
      if (!item) continue;
      items.push(item);
      if (item.status === 'reserved') break;
    }

    const current = items.find((i) => i.status === 'test' || i.status === 'onAir') ?? null;
    let reserved: ScheduleSummaryItem | null = null;
    for (const i of items) {
      if (i.status !== 'reserved') continue;
      if (!reserved || i.onAirBeginAt < reserved.onAirBeginAt) reserved = i;
    }
    return { current, reserved };
  }

  /**
   * @param targetProgramId 指定した場合、スケジュールからの自動選択を行わずその番組を取得する
   */
  async fetchProgram(targetProgramId?: string): Promise<void> {
    this.setState({ isFetching: true });
    if (isFakeMode()) {
      const now = Math.floor(Date.now() / 1000);
      this.setState({
        programID: 'lvDEBUG',
        status: 'onAir',
        title: 'DEBUG番組',
        description: 'N Airデザイン作業用番組',
        startTime: now,
        vposBaseTime: now,
        endTime: now + 60 * 60,
        isMemberOnly: true,
        viewUri: 'viewUri',
        serverClockOffsetSec: 0,
      });
      return;
    }
    try {
      const schedulesResponse = await this.client.fetchProgramSchedules();
      if (!isOk(schedulesResponse)) {
        throw NicoliveFailure.fromClientError('fetchProgramSchedules', schedulesResponse);
      }

      const programSchedule = targetProgramId
        ? schedulesResponse.value.find((s) => s.nicoliveProgramId === targetProgramId) ?? null
        : NicoliveProgramService.findSuitableProgram(schedulesResponse.value);

      if (!programSchedule) {
        this.setState({ status: 'end' });
        Sentry.addBreadcrumb({
          category: 'program',
          message: 'suitable program not found',
          data: { schedulesResponse: schedulesResponse.value },
        });
        throw NicoliveFailure.fromConditionalError('fetchProgram', 'no_suitable_program');
      }
      const { nicoliveProgramId } = programSchedule;

      const programResponse = await this.client.fetchProgram(nicoliveProgramId);
      if (!isOk(programResponse)) {
        throw NicoliveFailure.fromClientError('fetchProgram', programResponse);
      }

      const password: string | undefined = await this.fetchProgramPassword(nicoliveProgramId);

      const program = programResponse.value;

      const room = program.rooms.length > 0 ? program.rooms[0] : undefined;

      const newViewUri = room ? room.viewUri : '';

      // setState 前に「同じ番組をすでに接続済みでコメントを受信していたか」を保存
      // viewUri != '' はコメント接続済みであることを示す
      const isRefetchSameProgram = this.state.programID === nicoliveProgramId
        && this.state.viewUri !== ''
        && !this.state.showPlaceholder;

      this.setState({
        programID: nicoliveProgramId,
        status: program.status,
        title: program.title ?? '',
        description: program.description,
        startTime: program.beginAt,
        vposBaseTime: program.vposBaseAt,
        endTime: program.endAt,
        isMemberOnly: program.isMemberOnly,
        viewUri: newViewUri,
        ...(program.moderatorViewUri && !isFakeMode()
          ? { moderatorViewUri: program.moderatorViewUri }
          : {}),
        serverClockOffsetSec: calcServerClockOffsetSec(programResponse),
        ...(password ? { password } : {}),
      });
      if (program.status === 'test' && !isRefetchSameProgram) {
        // 同じ番組の再取得でコメント受信済みの場合は showPlaceholder を再セットしない
        this.showPlaceholder();
      }
    } finally {
      this.setState({ isFetching: false });
    }
  }

  /**
   * @param options.endedNotified コメントサーバーから番組終了の通知を受けて呼ぶとき true にする。
   *   終了は確定しているので、番組情報を取得できなくても終了予定時刻を待たずに終了扱いにする
   */
  async refreshProgram({ endedNotified = false }: { endedNotified?: boolean } = {}): Promise<void> {
    if (isFakeMode()) {
      await this.fetchProgram();
      return;
    }
    const { programID, status, endTime } = this.state;
    const pastEndTime = status === 'onAir' && this.correctedNowMs() >= endTime * 1000;
    const programResponse = await this.client.fetchProgram(programID);
    if (!isOk(programResponse)) {
      // 終了後に番組情報が404になることがある。取得中に延長された番組には反映しない。
      const endedOnSchedule = programResponse.diag?.httpStatus === 404
        && pastEndTime
        && this.state.status === 'onAir'
        && this.state.endTime === endTime;
      // 取得中に切り替えられた番組には反映しない。
      if (
        (endedNotified || endedOnSchedule)
        && this.state.status !== 'end'
        && this.state.programID === programID
      ) {
        this.setState({ status: 'end' });
      }
      throw NicoliveFailure.fromClientError('fetchProgram', programResponse);
    }

    const program = programResponse.value;
    const room = program.rooms.length > 0 ? program.rooms[0] : undefined;
    const newViewUri = room ? room.viewUri : '';

    this.setState({
      status: program.status,
      title: program.title ?? '',
      description: program.description,
      startTime: program.beginAt,
      endTime: program.endAt,
      isMemberOnly: program.isMemberOnly,
      viewUri: newViewUri,
      serverClockOffsetSec: calcServerClockOffsetSec(programResponse),
    });
  }

  async editProgram(): Promise<EditResult> {
    if (isFakeMode()) {
      return EditResult.OTHER;
    }
    const result = await this.client.editProgram(this.state.programID);
    if (result === 'EDITED') {
      await this.refreshProgram();
    }
    return result;
  }

  async startProgram(): Promise<void> {
    this.setState({ isStarting: true });
    try {
      const result = await this.client.startProgram(this.state.programID);
      if (!isOk(result)) {
        throw NicoliveFailure.fromClientError('startProgram', result);
      }

      const endTime = result.value.end_time;
      const startTime = result.value.start_time;
      this.setState({ status: 'onAir', endTime, startTime });
    } finally {
      this.setState({ isStarting: false });
    }
  }

  async endProgram(): Promise<void> {
    if (isFakeMode()) {
      this.setState({ status: 'end' });
      return;
    }
    this.setState({ isEnding: true });
    try {
      const result = await this.client.endProgram(this.state.programID);
      if (!isOk(result)) {
        throw NicoliveFailure.fromClientError('endProgram', result);
      }

      const endTime = result.value.end_time;
      this.setState({ status: 'end', endTime });
    } finally {
      this.setState({ isEnding: false });
    }
  }

  releaseProgram(): void {
    this.setState(NicoliveProgramService.programInitialState);
  }

  toggleAutoExtension(): void {
    this.stateService.toggleAutoExtension();
  }

  async extendProgram(): Promise<void> {
    this.setState({ isExtending: true });
    try {
      if (isFakeMode()) {
        const endTime = this.state.endTime + 30 * 60;
        this.setState({ endTime });
        return;
      }

      return await this.internalExtendProgram(this.state);
    } finally {
      this.setState({ isExtending: false });
    }
  }

  private async internalExtendProgram(state: INicoliveProgramState): Promise<void> {
    const result = await this.client.extendProgram(state.programID);
    if (!isOk(result)) {
      throw NicoliveFailure.fromClientError('extendProgram', result);
    }

    const endTime = result.value.end_time;
    this.setState({ endTime });
  }

  async sendOperatorComment(text: string, isPermanent: boolean): Promise<void> {
    if (isFakeMode()) {
      // TODO
      return;
    }
    const result = await this.client.sendOperatorComment(this.state.programID, {
      text,
      isPermCommand: isPermanent,
    });
    if (!isOk(result)) {
      throw NicoliveFailure.fromClientError('sendOperatorComment', result);
    }
  }

  /**
   *
   * @param time Date
   * @returns ProgramState の vposBaseTimeを基準として、1/100秒単位の整数
   */
  getVposFromDate(time: Date): number {
    if (!this.state.vposBaseTime) {
      throw new Error('vposBaseTime is not set');
    }
    // convert ms to 1/100s
    const vpos = Math.floor((time.getTime() - this.state.vposBaseTime * 1000) / 10);
    return vpos;
  }

  /**
   * 通常コメントを送信する
   * @param text コメント本文
   * @param vpos vposBaseTimeを基準として、1/100秒単位の整数
   * @param modifier コメント装飾
   * @returns
   */
  async sendNormalComment(text: string, vpos: number, modifier: CommentModifier): Promise<void> {
    const result = await this.client.sendNormalComment(this.state.programID, text, vpos, modifier);
    if (!isOk(result)) {
      throw NicoliveFailure.fromClientError('sendNormalComment', result);
    }
  }

  static TIMER_PADDING_SECONDS = 3 as const;
  static REFRESH_TARGET_TIME_TABLE: { [state: string]: 'startTime' | 'endTime' } = {
    reserved: 'startTime',
    test: 'startTime',
    onAir: 'endTime',
  };
  private refreshProgramTimer = 0;
  refreshProgramStatusTimer(
    prevState: INicoliveProgramState,
    nextState: INicoliveProgramState,
  ): void {
    const programUpdated = prevState.programID !== nextState.programID;
    const statusUpdated = prevState.status !== nextState.status;

    const now = this.correctedNowMs();

    /** 放送状態が変化しなかった前提で、放送状態が次に変化するであろう時刻 */
    const prevTargetTime: number = prevState[NicoliveProgramService.REFRESH_TARGET_TIME_TABLE[nextState.status]];
    /*: 予約番組で現在時刻が開始時刻より30分以上前なら、30分を切ったときに再取得するための補正項 */
    const readyTimeTermIfReserved = nextState.status === 'reserved' && nextState.startTime - Math.floor(now / 1000) > 30 * 60
      ? -30 * 60
      : 0;
    const nextTargetTime: number = nextState[NicoliveProgramService.REFRESH_TARGET_TIME_TABLE[nextState.status]]
      + readyTimeTermIfReserved;
    const targetTimeUpdated = !statusUpdated && prevTargetTime !== nextTargetTime;

    const prev = prevState.status !== 'end';
    const next = nextState.status !== 'end';

    if (
      next
      && (!prev
        || programUpdated
        || statusUpdated
        || targetTimeUpdated
        || nextState.status === 'reserved') // 予約中は30分前境界を越えたときに status が 'reserved' のまま変わらないためタイマーを再設定できていなかったので雑に予約中なら毎回設定する
    ) {
      const waitTime = (nextTargetTime + NicoliveProgramService.TIMER_PADDING_SECONDS) * 1000 - now;

      // 次に放送状態が変化する予定の時刻（より少し後）に放送情報を更新するタイマーを仕込む
      clearTimeout(this.refreshProgramTimer);
      this.refreshProgramTimer = window.setTimeout(() => {
        this.refreshProgram().catch((caught) => {
          if (caught instanceof NicoliveFailure) {
            console.warn('refreshProgram failed:', caught);
          } else {
            throw new Error('refreshProgram failed unexpectedly', { cause: caught });
          }
        });
      }, waitTime);
    } else if (prev && !next) {
      clearTimeout(this.refreshProgramTimer);
    }
  }

  private autoExtensionTimer = 0;
  refreshAutoExtensionTimer(
    prevState: INicoliveProgramState,
    nextState: INicoliveProgramState,
  ): void {
    const now = Date.now();
    const endTimeUpdated = prevState.endTime !== nextState.endTime;

    /** 更新前の状態でタイマーが動作しているべきか */
    const prev = prevState.autoExtensionEnabled && NicoliveProgramService.isProgramExtendable(prevState);
    /** 更新後の状態でタイマーが動作しているべきか */
    const next = nextState.autoExtensionEnabled && NicoliveProgramService.isProgramExtendable(nextState);

    // 動作すべき状態になる OR 終了時刻が変わったら再設定
    if ((next && !prev) || (next && endTimeUpdated)) {
      clearTimeout(this.autoExtensionTimer);
      const timeout = (nextState.endTime - 5 * 60) * 1000 - now;
      // 5分前をすでに過ぎていたら即延長
      if (timeout <= 0) {
        this.extendProgramForAutoExtension(nextState);
      } else {
        this.autoExtensionTimer = window.setTimeout(() => {
          this.extendProgramForAutoExtension(nextState);
        }, timeout);
        console.log(
          '自動延長タイマーが（再）設定されました ',
          Math.floor(((nextState.endTime - 5 * 60) * 1000 - now) / 1000),
          '秒後に自動延長します',
        );
      }
      return;
    }

    // 動作すべきでない状態になるなら解除
    if (prev && !next) {
      clearTimeout(this.autoExtensionTimer);
      console.log('自動延長タイマーが解除されました');
    }
  }

  private refreshSentryProgramInfo(
    prevState: INicoliveProgramState,
    nextState: INicoliveProgramState,
  ) {
    if (prevState.programID !== nextState.programID) {
      const scope = Sentry.getCurrentScope();
      scope.setTag('nicolive.programID', nextState.programID);
    }
    if (prevState.status !== nextState.status) {
      Sentry.getCurrentScope().setTag('nicolive.status', nextState.status);
    }
  }

  private async extendProgramForAutoExtension(state: INicoliveProgramState) {
    try {
      return await this.internalExtendProgram(state);
    } catch (caught) {
      if (caught instanceof NicoliveFailure) {
        await openErrorDialogFromFailure(caught);
      } else {
        throw caught;
      }
    }
  }

  togglePanelOpened(): void {
    this.stateService.togglePanelOpened();
  }

  checkNameplateHint(commentNo: number) {
    if (this.stateService.state.nameplateHint === undefined) {
      this.stateService.updateNameplateHint({ programID: this.state.programID, commentNo });
    }
  }

  async deleteCommentRaw(commentId: string): Promise<void> {
    if (isFakeMode()) {
      return;
    }

    const result = await this.client.deleteComment(this.state.programID, commentId);
    if (!isOk(result)) {
      throw NicoliveFailure.fromClientError('deleteComment', result);
    }
  }

  async undoDeleteCommentRaw(commentId: string): Promise<void> {
    if (isFakeMode()) {
      return;
    }

    const result = await this.client.undoDeleteComment(this.state.programID, commentId);
    if (!isOk(result)) {
      throw NicoliveFailure.fromClientError('undoDeleteComment', result);
    }
  }

  isBroadcaster(userId: string): boolean {
    return userId === this.userService.platform?.id;
  }
}
