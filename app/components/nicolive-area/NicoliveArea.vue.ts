import CommentViewer from 'components/nicolive-area/CommentViewer.vue';
import ProgramInfo from 'components/nicolive-area/ProgramInfo.vue';
import ProgramStatistics from 'components/nicolive-area/ProgramStatistics.vue';
import ToolBar from 'components/nicolive-area/ToolBar.vue';
import PerformanceMetrics from 'components/studio/PerformanceMetrics.vue';
import { DateTime } from 'luxon';
import { CustomizationService } from 'services/customization';
import { $t } from 'services/i18n';
import {
  NicoliveProgramService,
  ScheduleSummary,
  ScheduleSummaryItem,
} from 'services/nicolive-program/nicolive-program';
import {
  NicoliveFailure,
  openErrorDialogFromFailure,
} from 'services/nicolive-program/NicoliveFailure';
import { formatCountdown } from 'util/countdown';
import { defineComponent } from 'vue';

/** 開始時刻を過ぎても予約番組が返ってきた場合(API反映の遅れ)に、概要を再取得し直す間隔 (秒) */
export const COUNTDOWN_REFRESH_RETRY_SECONDS = 5;

/** 予約番組の開始まで、この秒数以内になったらカウントダウンを表示する */
export const COUNTDOWN_VISIBLE_SECONDS = 30 * 60;

export default defineComponent({
  name: 'NicolivePanelRoot',

  components: {
    ProgramInfo,
    CommentViewer,
    ProgramStatistics,
    ToolBar,
    PerformanceMetrics,
  },

  data() {
    return {
      isFetching: false,
      isLoadingSummary: false,
      summary: null as ScheduleSummary | null,
      summaryError: false,
      onWindowFocus: null as (() => void) | null,
      /** 予約番組のカウントダウン用の現在時刻 (秒、サーバー時刻補正済み) */
      nowSec: 0,
      countdownTimer: null as ReturnType<typeof setInterval> | null,
      /** 開始時刻到達による概要再取得を最後に試みた時刻 (秒) */
      lastExpiredRefreshSec: 0,
    };
  },

  mounted() {
    this.onWindowFocus = () => {
      if (!this.hasProgram) this.refreshSummary();
    };
    window.addEventListener('focus', this.onWindowFocus);
    this.refreshSummary();
  },

  watch: {
    // 番組が解放されて初期画面に戻ったときも再取得する
    hasProgram(has: boolean) {
      if (!has) {
        // 古い概要を見せないよう、いったん捨ててから再取得する
        this.summary = null;
        this.refreshSummary();
      }
    },

    // 予約番組が表示されている間だけカウントダウンのタイマーを動かす
    isCountdownActive(active: boolean) {
      if (active) this.startCountdown();
      else this.stopCountdown();
    },
  },

  unmounted() {
    this.stopCountdown();
    if (this.onWindowFocus) window.removeEventListener('focus', this.onWindowFocus);
    NicoliveProgramService.instance().hidePlaceholder();
  },

  computed: {
    opened(): boolean {
      return NicoliveProgramService.instance().state.panelOpened ?? false;
    },

    /** 放送中・テスト中の番組があるときは新規作成できない */
    hasCurrentProgram(): boolean {
      return Boolean(this.summary?.current);
    },

    /** 予約番組が表示されていて、カウントダウンを動かすべきか */
    isCountdownActive(): boolean {
      return !this.hasProgram && Boolean(this.summary?.reserved);
    },

    /** 予約番組の放送開始までの残り秒数。予約番組がなければ null。開始時刻を過ぎたら 0 */
    reservedRemainingSeconds(): number | null {
      const reserved = this.summary?.reserved;
      if (!reserved) return null;
      return Math.max(0, reserved.onAirBeginAt - this.nowSec);
    },

    /** カウントダウンを表示するか (開始まで COUNTDOWN_VISIBLE_SECONDS 以内のときだけ) */
    isCountdownVisible(): boolean {
      const remaining = this.reservedRemainingSeconds;
      return remaining !== null && remaining <= COUNTDOWN_VISIBLE_SECONDS;
    },

    /** 表示用の残り時間 (例: `29:59`)。予約番組がなければ空文字 */
    reservedCountdown(): string {
      const remaining = this.reservedRemainingSeconds;
      return remaining === null ? '' : formatCountdown(remaining);
    },

    isCompactMode(): boolean {
      return CustomizationService.instance().state.compactMode;
    },

    hasProgram(): boolean {
      return NicoliveProgramService.instance().hasProgram;
    },

    showPlaceholder(): boolean {
      return NicoliveProgramService.instance().isShownPlaceholder;
    },
  },

  methods: {
    t(key: string): string {
      return $t(`nicolive-program.scheduleSummary.${key}`);
    },

    itemLabel(item: ScheduleSummaryItem): string {
      if (item.status === 'reserved') return this.t('reserved');
      return this.t(item.status === 'test' ? 'test' : 'current');
    },

    formatRange(item: ScheduleSummaryItem): string {
      const fmt = 'yyyy/MM/dd HH:mm';
      const start = DateTime.fromSeconds(item.onAirBeginAt).toFormat(fmt);
      if (item.status === 'reserved') {
        return $t('nicolive-program.scheduleSummary.reservedStart', { start });
      }
      const end = DateTime.fromSeconds(item.onAirEndAt).toFormat(fmt);
      return $t('nicolive-program.scheduleSummary.schedule', { start, end });
    },

    currentSeconds(): number {
      return Math.floor(NicoliveProgramService.instance().correctedNowMs() / 1000);
    },

    startCountdown(): void {
      this.stopCountdown();
      this.lastExpiredRefreshSec = 0;
      this.nowSec = this.currentSeconds();
      this.countdownTimer = setInterval(() => this.tickCountdown(), 1000);
    },

    stopCountdown(): void {
      if (this.countdownTimer === null) return;
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    },

    /**
     * 毎秒呼ばれる。現在時刻を更新し、予約番組の開始時刻に達したら概要を再取得する
     * (開始した番組は「放送中」側に移る)。
     * API の反映が遅れて同じ予約番組が返ってきても連打しないよう、再取得は一定間隔を空ける
     */
    tickCountdown(): void {
      this.nowSec = this.currentSeconds();
      const reserved = this.summary?.reserved;
      if (!reserved || this.nowSec < reserved.onAirBeginAt) return;
      if (this.nowSec - this.lastExpiredRefreshSec < COUNTDOWN_REFRESH_RETRY_SECONDS) return;
      this.lastExpiredRefreshSec = this.nowSec;
      this.refreshSummary();
    },

    async refreshSummary(): Promise<void> {
      if (this.isLoadingSummary || this.isFetching || this.hasProgram) return;
      this.isLoadingSummary = true;
      try {
        this.summary = await NicoliveProgramService.instance().fetchScheduleSummary();
        this.summaryError = false;
      } catch (caught) {
        // 自動確認の失敗ではダイアログを出さず、表示だけ控えめに知らせる
        console.warn('[NicoliveArea] fetchScheduleSummary failed', caught);
        this.summaryError = true;
      } finally {
        this.isLoadingSummary = false;
      }
    },

    onToggle(): void {
      NicoliveProgramService.instance().togglePanelOpened();
    },

    /** 既存番組の有無にかかわらず新規番組を作成する */
    async createNewProgram(): Promise<void> {
      if (this.isFetching || this.isLoadingSummary || this.hasCurrentProgram) return;
      try {
        this.isFetching = true;
        await NicoliveProgramService.instance().createProgram();
      } catch (caught) {
        if (caught instanceof NicoliveFailure) {
          await openErrorDialogFromFailure(caught);
        } else {
          console.error(caught);
        }
      } finally {
        this.isFetching = false;
      }
    },

    /**
     * @param targetProgramId 指定時はその番組だけを取得する（見つからない・終了済みの場合は新規作成せず概要を再取得する）。
     *   未指定時は従来通り自動選択し、なければ新規作成する
     */
    async prepareProgram(targetProgramId?: string): Promise<void> {
      if (this.isFetching) throw new Error('prepareProgram is running');
      try {
        this.isFetching = true;
        let needsCreate = false;
        // 指定した番組が既に存在しない・終了済みだった場合（表示中の概要が古い）
        let staleTarget = false;
        try {
          await NicoliveProgramService.instance().fetchProgram(targetProgramId);
          // fetchProgram 成功後でも status が end の場合は終了済み番組を掴んでいる
          // (N Air で手動終了した直後はスケジュール API がまだ onAir を返すことがある)
          // programID がセットされたままだと hasProgram=true でパネルが切り替わるためクリアする
          if (NicoliveProgramService.instance().state.status === 'end') {
            NicoliveProgramService.instance().releaseProgram();
            needsCreate = !targetProgramId;
            if (targetProgramId) staleTarget = true;
          }
        } catch (caught) {
          if (
            caught instanceof NicoliveFailure
            && caught.type === 'logic'
            && caught.reason === 'no_suitable_program'
          ) {
            needsCreate = !targetProgramId;
            if (targetProgramId) staleTarget = true;
          } else {
            throw caught;
          }
        }
        if (needsCreate) {
          await NicoliveProgramService.instance().createProgram();
        }
        if (staleTarget) {
          // 概要が古かったので、誤って新規作成せず表示を更新する
          this.isFetching = false;
          await this.refreshSummary();
        }
      } catch (caught) {
        if (caught instanceof NicoliveFailure) {
          await openErrorDialogFromFailure(caught);
        } else {
          console.error(caught);
        }
      } finally {
        this.isFetching = false;
      }
    },
  },
});
