# Motion transition

N Air が必要とするシーン間の Motion transition のみを管理します。
本家は [CatxFish/motion-effect](https://github.com/CatxFish/motion-effect)、
取り込み元は `inputs.json` の固定 revision です。ソースは GPL-2.0-or-later、
著作権表示と全文 license は `source/` に保持します。

## 取り込み範囲と変更

- 本家の `src/motion-transition/motion-transition.c` を `source/motion-transition.c` に配置。
- `src/helper.c` / `src/helper.h` は transition が使う変換比較・補間処理だけを保持。
  motion-filter、filter 用 hotkey・scene 操作、画像、上流ビルド・CI は取り込みません。
- `data/motion-transition/*.ini` を `source/data/locale/` に配置し、`LICENSE` を保持。
- OBS 非公開ヘッダー・構造体参照を使わず、`obs_sceneitem_visible()` と
  `obs_sceneitem_get_info2()` を使います。
- N Air の保存 ID `motion_transition`、Bezier 設定キー・既定値 0、
  生成時の設定反映と crop 補間の明示的な型変換を維持します。

## ビルド・検証

CMake はリポジトリ内の `source/` を直接コンパイルします。
setup は Motion の外部 checkout や置換パッチ、派生ソースを作りません。
NDI の固定 Streamlabs 親 gitlink の検証とは独立しています。
ソース・locale・license の inventory と入力・ビルド定義を provenance に含め、
strict 配布では変更を検出します。配布物にもコンパイル対象ソースと license を保持します。
既存の Motion checkout・派生ソース・receipt は履歴資料として保存し、ビルドには使いません。

上流更新時は固定 revision と取り込み範囲を更新し、上記の N Air 互換差分を再評価します。
`pnpm run native:compile` と `pnpm run native:test --test-regex '^plugins-official-motion$'`
を分けて実行します。旧 provenance が不一致になる場合は旧 receipt を書き換えず、
別世代の入力・ビルドで strict runtime を準備してください。
