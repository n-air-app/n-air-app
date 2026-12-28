# OBS Bridge のビルド済み ZIP ガイド

配布検証済みの OBS Bridge を ZIP にして、開発起動、ローカルパッケージ、公開・社内配布で共用します。現在の native 入力に対応する ZIP があれば、利用側でネイティブをビルドする必要はありません。

## ZIP を取得して起動する

依存パッケージをインストールしてから実行します。

```powershell
pnpm compile
pnpm start
```

`pnpm compile` は `native:compile` で作成したローカルステージを優先します。ローカルステージがなければ、[取得設定](../native/obs-bridge/scripts/obs-bridge-prebuilt.json)の `url` と `sha256` で指定した ZIP を使います。ただし、ビルド時の native 入力ハッシュ `nativeSha256` が現在のソース・ビルド設定・依存ピンなどに一致する場合に限ります。ハッシュがない旧ピンや一致しないピンは、展開済みでも起動・パッケージには使われません。自動ビルドは行いません。

ZIP を取得する場合は、SHA-256 を照合してから展開し、マニフェストと全ファイルを検証します。配置先は `native:compile` と同じ `.local/obs-bridge-stage/resources/obs-bridge` です。進捗は標準エラーに表示します。`pnpm start` はダウンロードせず、そのステージで起動します。起動せずに検証するには `pnpm start --check-only` を使います。

ZIP が未登録の場合やネイティブを変更した場合は、次の手順でローカルステージを用意してください。

## OBS Bridge をローカルでビルドする

依存パッケージのインストール後に実行します。Windows x64 と MSVC v143 14.44 などの必要環境は[詳細手順](obs-bridge-packaging.md#別pcでの開発ビルド)を参照してください。

```powershell
pnpm native:setup   # 入力を取得・検証してビルド先を選択（取得済みの入力は再利用）
pnpm native:compile # OBS Bridge と Windows addon をビルドし、起動用ステージを更新
pnpm compile        # N Air の画面側資産をビルド
pnpm start          # 起動（stable / unstable を自動選択）
pnpm native:test    # ビルド済みネイティブのテスト（任意）
```

`native:setup` は OBS 自体をビルドしません。`pnpm compile` はネイティブをビルドせず、`pnpm start` は OSN やビルドディレクトリ直下にフォールバックしません。

## 起動オプション

- `--profile-path .local\nair-obs\manual-profile`：普段の保存データと分けて試します。指定しない場合は普段の保存先に設定を書き込みます。
- `--check-only`：起動やプロファイルの作成をせずにステージを検証します。
- `--refresh-stage`：同じローカルビルドの更新をステージに反映します。
- `--build-directory path`：`native:setup` で選択したビルドディレクトリを指定します。
- `--node-directory path`：対応する Windows x64 Node のディレクトリを指定します。

ホットキーと画面全体のスポイトには、ハッシュ検証済みの `nair_windows.node` が必要です。`--windows-native` は互換用オプションで、指定は不要です。旧 PowerShell 起動スクリプトと `native:start` は廃止済みです。

## ZIP を使ってパッケージを作る

```powershell
pnpm run compile:production
pnpm run package:local
```

`pnpm run package` や公開・社内用コマンドも同じ取得設定を使います。パッケージ処理は、固定された ZIP とステージ済みのマニフェスト・全ファイルが一致し、配布要件を満たしていることを検証します。`native:compile` で作ったステージがある場合も、パッケージには ZIP を使うため、そのステージを ZIP の内容で置き換えます。CI などでローカルの strict ビルドを明示的に使用するには `NAIR_OBS_BRIDGE_BUILD` にビルドディレクトリを指定します。

## 共用 ZIP をアップロードする

ネイティブを変更したら、通常の `pnpm native:compile` でビルドし、`pnpm native:upload` で共用 ZIP を更新してください。アップロード後に更新される[取得設定](../native/obs-bridge/scripts/obs-bridge-prebuilt.json)は、ネイティブの変更と同じ PR に含めてください。

`native:upload` は選択済みのビルドを使います。`native:compile` が記録した入力ハッシュと成果物ハッシュを照合し、入力または成果物が変わっていれば再ビルドを要求します。検証済みの公式ランタイムを一時ディレクトリにコピーし、ビルド済み DLL を配置して配布用の記録を作り、検証します。既存のランタイムと検証記録は変更しません。まず ZIP の作成・再展開・検証を試せます。

```powershell
pnpm native:upload --dry-run
```

ZIP には製品パッケージと同じ OBS Bridge の内容を入れます。実行用バイナリ、ランタイムデータ、出所検証の結果を記録したマニフェスト、ライセンスと告知を含みます。ファイル名は日本時間の日時（ミリ秒まで）から自動生成します。必要なら `YYYYMMDD-NN` を引数で指定できます。

アップロードするには、認証済みの `gh` と、[アップロード設定](../native/obs-bridge/scripts/obs-bridge-upload.json)の `repository` と `tag` が指す既存の GitHub Release が必要です。コマンドは Release やタグを作成せず、同名の添付も上書きしません。

```powershell
pnpm native:upload
```

実アップロードに成功すると、取得設定の `url`、`sha256`、`nativeSha256` が自動で更新されます。dry-run やアップロード失敗時は取得設定を変更しません。
