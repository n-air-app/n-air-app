/**
 * TODO(#1579): OSN 専用の暫定回避策。公式 OBS ベースのブリッジ (#1579) を取り込むときは、
 * このファイル・テスト・Source.setPropertiesFormData() の呼び出しをまとめて削除すること。
 * 公式 OBS の media-playback にはキャッシュ再生がなく、#1579 のキャッシュ管理は
 * 繰り返し OFF でキャッシュを解除するため不要になる。
 * 関連箇所は `TODO(#1579)` で検索できる。
 *
 * obs-studio-node 0.25.56 同梱のメディアソースで、繰り返しを OFF にしても
 * 繰り返し再生が止まらない問題 (issue #1574) の暫定回避策。
 *
 * 原因はネイティブ側にあり、アプリからは直せない:
 * - OSN の MemoryManager は繰り返し ON で `caching: true` をセットするが、
 *   繰り返し OFF になっても解除しない
 * - Streamlabs 版 media-playback のキャッシュ再生は終端で looping を見ずに先頭へ戻る。
 *   また、キャッシュの有効/無効はメディア生成時にしか反映されない
 *
 * そのため「繰り返し OFF なのに caching が残っている」状態を見つけたら、
 * caching を解除したうえで、再生成の条件になる speed_percent を一時的に変えて
 * メディアを開き直させる。開き直すので再生は先頭に戻る。
 */

type TMediaSource = {
  readonly id: string;
  readonly settings: Dictionary<any>;
  update(settings: Dictionary<any>): void;
};

const DEFAULT_SPEED_PERCENT = 100;

/**
 * 映像ソースの obs_source_update は次の描画フレームでまとめて1回だけ反映されるため、
 * 一時的な値を同じフレーム内で戻すと打ち消し合ってメディアが開き直されない。
 * 低フレームレート設定でも1フレーム以上空くように、戻すまでの待ち時間をとる。
 */
export const RESTORE_DELAY_MS = 250;

/** obs-ffmpeg-source.c と同じ正規化 (範囲外は 100 扱い) */
function effectiveSpeedPercent(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 200) {
    return DEFAULT_SPEED_PERCENT;
  }
  return Math.trunc(value);
}

/**
 * 繰り返し OFF なのに OSN のファイルキャッシュが残っていたら解除し、メディアを開き直す。
 * 再生速度は RESTORE_DELAY_MS 後に元の値へ戻し、そのあと onRestored を呼ぶ。
 *
 * ベストエフォートの回避策なので例外は投げない (呼び出し元のプロパティ適用処理を妨げないため)。
 * @returns 回避策を適用したら true
 */
export function releaseStaleMediaCache(source: TMediaSource, onRestored?: () => void): boolean {
  let restore: (() => void) | undefined;
  try {
    if (source.id !== 'ffmpeg_source') return false;

    const settings = source.settings;
    if (settings.looping || !settings.caching) return false;

    // 既定値のままの項目は settings に含まれないことがあるので、その場合は既定値で戻す
    const originalSpeed = settings.speed_percent ?? DEFAULT_SPEED_PERCENT;
    const temporarySpeed =
      effectiveSpeedPercent(originalSpeed) === DEFAULT_SPEED_PERCENT
        ? DEFAULT_SPEED_PERCENT - 1
        : DEFAULT_SPEED_PERCENT;
    restore = () => source.update({ speed_percent: originalSpeed });

    source.update({ caching: false, speed_percent: temporarySpeed });
  } catch (e) {
    console.warn('releaseStaleMediaCache: failed to release media cache', e);
    try {
      // 一時的な再生速度が残らないよう、失敗時も元に戻す
      restore?.();
    } catch {
      // 戻せなかった場合も、呼び出し元の処理は続けさせる
    }
    return false;
  }

  setTimeout(() => {
    try {
      restore?.();
      onRestored?.();
    } catch (e) {
      // 待っている間にソースが削除された場合など
      console.warn('releaseStaleMediaCache: failed to restore speed_percent', e);
    }
  }, RESTORE_DELAY_MS);
  return true;
}
