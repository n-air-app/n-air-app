/**
 * TODO(#1579): OSN 専用の暫定回避策 (issue #1613)。公式 OBS ベースのブリッジ (#1579) を取り込むときは、
 * このファイル・Scene.removeItem() の呼び出し・scene.test.ts の `Scene.removeItem` のテストをまとめて削除すること。
 * ブリッジの Scene.getItems() は毎回バックエンドに問い合わせてキャッシュを持たないため、この問題は起きない
 * (feature/nair-obs-upstream で同じ手順を実行し、回避策なしで並べ替えが成功することを確認済み)。
 * 関連箇所は `TODO(#1579)` で検索できる。
 *
 * obs-studio-node 0.25.56 のクライアントは、シーンの getItems() の結果(並び順)をキャッシュしている。
 * このキャッシュには次の不具合があり、upstream の master でも直っていない:
 * - SceneItem.remove() は無効の印を付けるだけで、削除した item をキャッシュから除かない
 * - 続く Scene.add() がキャッシュに新しい item を足し、有効の印を戻してしまう
 * - getItems() の「消えた item があれば取り直す」確認は引くキーが違うため素通りする
 *
 * その結果、getItems() が削除済みの item を含む一覧を返し、並べ替え (Scene.reconcileNodeOrderWithObs) の
 * moveItem が "Index not found in Scene." で失敗する (N-AIR-APP-GGY)。
 * 削除の直後はキャッシュが無効の印になっているので、ここで getItems() を呼べば必ず取り直される。
 */

type TObsScene = {
  getItems(): unknown;
};

/**
 * SceneItem.remove() の直後に呼び、OSN のシーンアイテムのキャッシュを OBS の実際の内容で取り直させる。
 *
 * ベストエフォートの回避策なので例外は投げない (呼び出し元の削除処理を途中で止めないため)。
 */
export function refreshSceneItemsCacheAfterRemove(obsScene: TObsScene): void {
  try {
    obsScene.getItems();
  } catch (e) {
    console.warn('refreshSceneItemsCacheAfterRemove: failed to refresh scene items cache', e);
  }
}
