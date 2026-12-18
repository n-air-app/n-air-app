# 開発者向けガイド

## 目次

- [公式 OBS bridge と OSN 撤去の状態](#公式-obs-bridge-と-osn-撤去の状態)
- [ビルド・起動・検証の手順](#ビルド起動検証の手順)
- [環境変数](#環境変数)
- [dev-hosts（dev環境接続）](#dev-hostsdev環境接続)
- [主要なnpmスクリプト](#主要なnpmスクリプト)
- [設定ファイル一覧](#設定ファイル一覧)

---

## 公式 OBS bridge と OSN 撤去の状態

既定経路は公式 prebuilt OBS 30.2.3 の bridge 専用です。`package.json`／`pnpm-lock.yaml` の
OSN／crash-handler 依存、旧 `postinstall` と additional の2ファイルは削除済みで、型・enum は
アプリ側で所有します。start／stable／unstable／dev の bridge launcher と test の公式 E2E
stage への接続は実装済みです。これはコードの状態であり、クリーンインストール・native 受入の証明ではありません。

通常の開発起動は、Windows x64、Node.js 24（既定24.22.1）または26、pnpm、Git を用意し、
ルートと bin の依存を準備してから `pnpm run compile` → `pnpm start` の順に実行します。
`compile` はローカルビルドのステージを優先し、なければ[共用 ZIP](obs-bridge-prebuilt.md)を用意します。
`compile`／`compile:production` はネイティブをビルドしません。

ネイティブをローカルでビルドする場合は、MSVC v143 14.44.35207 x64/x86、Windows SDK 10.0.26100.0、
VS 2026（18.x）付属の CMake 4.1.0 以上と Ninja も必要です。
`pnpm run native:setup` で入力と選択を準備し、`pnpm run native:compile` でビルドとステージ更新を行います。

start／stable／unstable／dev は `bin/start-bridge.js` で、共用 ZIP または公式選択に対応するステージを検証・再利用します。起動時のダウンロードや OSN へのフォールバックはありません。
`pnpm test` と `native:test:e2e` は同じ `bin/test-e2e.js` で公式 E2E stage を検証・配置します。
パッケージには準備済みのアプリ資産が必要です。ネイティブは固定済みの strict ZIP を取得・検証して使い、ビルドは行いません。
通常起動は普段のデータに書き込みます。隔離には `pnpm start --profile-path path` を使います。
`pnpm start --check-only` は起動・プロファイル作成なしの検証、`pnpm start --refresh-stage` は
同じ build の更新を stage に反映します。`--build-directory path` は公式 setup の選択と一致させ、
`--node-directory path` は対応する Windows x64 Node のディレクトリを指定します。
起動オプションは kebab-case に統一し、旧 PowerShell 起動スクリプトと `native:start` は廃止しました。
ホットキー・デスクトップ採色は自前の `nair_windows.node` を必須とし、main／renderer はこの addon
だけを使用します。通常 stage・配布・E2E の manifest に addon を含め、hash 検証済みの絶対パスを
設定します。不在・改変・ロード失敗時はエラーとし、旧実装や build 直下へ戻りません。
`--windows-native` は互換用 no-op で、指定の有無は動作を変えません。
`color-picker`／`node-libuiohook` は `package.json`／`pnpm-lock.yaml` から撤去済みです。
2026-11-18 に root/bin の frozen-lockfile install、native・アプリの自動テスト、
新しいローカル配布物の隔離起動・正常終了を確認しました。新規PCへの導入、installerの実行、
実配信や全機能の受入完了を意味しません。旧 `crash-handler` は撤去済みです。
詳細は [配布・起動手順](obs-bridge-packaging.md)、旧接続の歴史的参照は [OSN 復元ガイド](obs-osn-restore.md) を参照してください。

既存 provenance 不整合は保持し、pin／verifier 変更時は入力・build 全体を保全して fresh setup します。
receipt を書き換えず、開発用 runtime の配布禁止と厳密な来歴検証を維持してください。

## ビルド・起動・検証の手順

以下はネイティブもローカルでビルドする場合の手順です。共用 ZIP を使う場合は `native:setup` と `native:compile` を省きます。リポジトリルートで実行してください。`bin` は独立した pnpm プロジェクトなので、
依存準備には `--ignore-workspace` を指定します。認証の準備は [README](../README.md#インストール-1) を参照してください。

```powershell
pnpm install --frozen-lockfile
pnpm install --dir bin --ignore-workspace --frozen-lockfile
pnpm run native:setup
pnpm run native:compile
pnpm run compile
pnpm start --check-only
pnpm start --profile-path .local\nair-obs\manual-profile
```

最後の起動は隔離データを使います。通常データを使う場合だけ `pnpm start` に替えます。
setup は同時実行しないでください。nativeビルド・stage更新も、そのstageを使うアプリやテストの終了後に行います。

### コマンドの責務と変更時の使い分け

| 操作 | コマンド | 実行すること／しないこと |
| --- | --- | --- |
| 入力準備 | `pnpm run native:setup` | 固定入力を取得・検証しpresetと選択を生成。native・アプリのbuildやtestはしない |
| native全体 | `pnpm run native:compile` | 必要時にconfigureし差分build、開発runtime・stageを更新。取得・アプリbuild・testはしない |
| 共用 ZIP 更新 | `pnpm run native:upload` | 通常の native ビルド成果物を配布検証してアップロードし、成功時に取得設定を更新。再ビルドはしない |
| アプリのみ | `pnpm run compile` | ネイティブの開発ステージまたは固定済み prebuilt を用意し、Webpack 開発資産を生成。native の再ビルドはしない |
| アプリの継続開発 | `pnpm dev` / `pnpm run watch` | HMR付き起動／Webpack監視。nativeの自動buildはしない |
| 起動前検証 | `pnpm start --check-only` | stage検証のみ。アプリ起動・profile作成はしない |
| native検証 | `pnpm run native:test` | 既存buildのCTestを直列実行。取得・buildはしない |
| アプリunit | `pnpm run test:unit:app` | アプリ型検査＋Jest。実backend/UIの受入の代替ではない |
| bin検証 | `pnpm run test:unit:bin` | bin依存install＋型検査＋Jest＋統合テスト |
| E2E/API | `pnpm test` | i18n＋テストTS生成＋検証済みE2E stageで実行。アプリ・nativeのbuildはしない |
| 配布用アプリ | `pnpm run compile:production` | Webpack本番資産を生成。native strict buildはしない |
| ローカル包装 | `pnpm run package:local` | 固定済み strict ZIP の取得・検証、bin依存install、installer生成。`dist`を削除する。アプリ・nativeのbuildはしない |

ネイティブもローカルで更新する場合は `native:compile` → `compile` です。入力準備が必要な初回は、その前に `native:setup` を行います。
現状、これらをまとめる全体ビルド専用スクリプトや、プラグイン別のpnpmビルド入口はありません。
個別nativeターゲットは、setup済みの `obs-bridge-official` presetをVS Code CMake Toolsで選択してビルドできます。
ただし個別buildだけでは通常起動stageの更新を保証しません。アプリで確認する前に `native:compile` を実行してください。

テストの絞り込み例（nativeは既存build、E2Eは事前にアプリ資産も必要）:

```powershell
pnpm run native:test --test-regex '^transport$'
pnpm run native:test:e2e --test-name-pattern '^Duplicate scene$' test-dist\test\e2e\scenes.js
```

strict nativeの準備・包装条件は [配布ドキュメント](obs-bridge-packaging.md#開発用-setupcompile)、
成功結果と検証の限界は [検証計画](nair-obs-validation-plan.md#最新の検証結果2026-11-18) を参照してください。
`package:local:install` もnativeをbuildしません。`install:dist` は既存インストールを変更するため、
単なるビルド確認には使いません（[UAC・上書き条件](#インストーラーの動作確認installdist)）。

### speech.cpp による自動文字起こしの試用（Windows x64）

1. Windows x64 ではルートの `pnpm install` が固定版のハッシュを検証し、`.local/speech` に展開する。検証済みのファイルは再利用する。スクリプトを無効にしてインストールした場合や、単独で導入したい場合は `pnpm run speech:setup` を使う。
2. OBS のマイクソースを試す場合は `sourceAudio` 対応ブリッジが必要。ローカル開発では `pnpm run native:compile` でステージを更新してから `pnpm run compile` → `pnpm start`。既存設定への影響を避ける場合は `--profile-path` を付ける。
3. 自動文字起こしの設定で音声認識モデルを選び、モデルをダウンロードして有効にする。入力は「既定のマイク（speech.cpp）」のままでよい。変更する場合は、現在のシーンコレクションの音声入力キャプチャやボイスチェンジャー（グローバルのマイクを含む）から選ぶ。

固定バージョン、公式 Windows x64 ZIP と本体ライセンスの取得先・SHA-256 は [`scripts/speech-runtime.json`](../scripts/speech-runtime.json) に記載する。`pnpm run speech:update` で最新の正式リリース、`pnpm run speech:update v0.19.0` のようにタグを指定するとその版を確認する。新しい固定候補は公式 SHA-256、起動、モデルカタログを検証してから JSON に反映する。ライセンスに変更があれば更新を止める。JSON の差分を確認し、N Air を停止して `pnpm install` で適用する。通常のインストールは最新版を検索しない。

Windows x64 のローカル・社内・公開パッケージは、同じ固定版の `speech.exe`、DLL、本体と第三者のライセンスを `resources/speech` に同梱する。取得・検証に失敗するとパッケージ作成を中止する。利用者による `speech.cpp` の別途インストールは不要。

モデル一覧は同梱版の ASR カタログから取得する。重みは同梱せず、利用者が設定画面からダウンロードすると N Air のプロファイル内の `speech-models` に保存される。非商用限定のモデルはダウンロードできない。旧モデルのキャッシュは削除しない。

既定のマイクでは `speech.exe --live` の入力を使い、OBS を経由しない。OBS のフィルターやミュートは反映されない。OBS ソースを選んだ場合だけ、フィルター適用後・フェーダー適用前の音声を 16 kHz・モノラル・符号付き 16-bit リトルエンディアン PCM としてメインレンダラーから `speech.exe` の標準入力に渡す。ソースのミュート中は文字起こしを停止し、削除・取得エラー時も既定マイクには切り替えない。

旧「システム既定のマイク」は speech.cpp の既定のマイクに引き継ぐ。旧設定の個別デバイス ID は、読み込み済みシーンコレクションの音声入力キャプチャで完全一致が 1 件だけの場合に OBS ソース ID に移行する。一致なし、複数一致の場合は選び直す。

配布前には `sourceAudio` 対応の OBS ブリッジを含む strict native ZIP に固定先を更新する。未対応のランタイムではキャプチャエラーを表示し、文字起こしを停止する。

## 環境変数

### 開発・デバッグ用

| 変数名                            | 用途                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEV_SERVER`                      | webpack devServer の URL（`pnpm dev` で自動設定。`http://localhost:8080/index.dev.html`）。設定するとlocalhost APIプロキシ・フェイクモード・DevTools自動起動が有効になる         |
| `NAIR_DEV_HOSTS`                  | dev-hosts設定ファイルの選択インデックス（`.dev-hosts-path` の行番号、1始まり）。詳細は[dev-hostsセクション](#dev-hostsdev環境接続)を参照                                         |
| `NAIR_LOGIN_URL`                  | OAuth ログインURLのオーバーライド                                                                                                                                                |
| `NAIR_PRODUCTION_DEBUG`           | 本番ビルドでも DevTools や dev機能を有効化                                                                                                                                       |
| `NAIR_REPORT_TO_SENTRY`           | 非本番ビルドで Sentry への送信を有効化                                                                                                                                           |
| `NAIR_DISABLE_MAIN_LOGGING`       | メインプロセスの `console.log` 転送を抑制                                                                                                                                        |
| `NAIR_DEBUG_CRASH_HANDLER`        | 旧 OSN crash-handler 用の歴史的変数。現行 bridge の監視を有効化する変数ではない                                                                                                  |
| `NAIR_FORCE_AUTO_UPDATE`          | 非本番ビルドで自動更新を強制有効化                                                                                                                                               |
| `NAIR_FAKE_PROGRAM`               | フェイク番組モードを有効化（`DEV_SERVER` と組み合わせて使用）                                                                                                                    |
| `NAIR_FAKE_SCHEDULE`              | フェイクモードで初期画面に表示する番組概要を選ぶ（`current` / `reserved` / `both` / `countdown`。未指定は表示なし）。`countdown` は最初の取得から29分50秒後に開始する予約番組で、開始時刻になると放送中に切り替わる（カウントダウンの見た目の確認用）。`countdown:10` のように秒数を指定でき、0になって切り替わる瞬間の確認ができる。例: `NAIR_FAKE_SCHEDULE=countdown pnpm dev` |
| `NAIR_ENABLE_TCP_API`             | 本番ビルドで TCP API (`127.0.0.1:28194`) を有効化（`1`/`true` のみ有効）。開発ビルドでは常に有効。一般ユーザー向けには設定画面「一般」タブの「TCP API を有効にする」トグルを使用 |
| `NAIR_UPDATE_I18N_NOT_FOUND_KEYS` | 未翻訳キーを `i18n-not-found-keys.txt` に出力                                                                                                                                    |
| `NDGR_SERVER`                     | モデレーター表示サーバー URL のオーバーライド                                                                                                                                    |

### チャンネル・ブランディング（自動設定）

以下は `main.js` が `package.json` の内容を元に自動設定するため、手動設定は通常不要です。

| 変数名              | 用途                                                                 |
| ------------------- | -------------------------------------------------------------------- |
| `NAIR_UNSTABLE`     | unstable チャンネル（`pnpm start:unstable` / `pnpm dev` で自動設定） |
| `NAIR_VERSION`      | `package.json` の `version` から自動設定                             |
| `NAIR_PRODUCT_NAME` | `package.json` の `buildProductName` から自動設定                    |

### ビルド・リリース（CI / ローカルリリース）

| 変数名                     | 用途                                                 |
| -------------------------- | ---------------------------------------------------- |
| `SENTRY_AUTH_TOKEN`        | webpack ビルド時の Sentry ソースマップアップロード用 |
| `INTERNAL_PUBLISH_URL`     | 社内版配布先のベース URL                             |
| `CERTIFICATE_SUBJECT_NAME` | Windows コード署名証明書のサブジェクト名             |

### テスト用

| 変数名                    | 用途                                         |
| ------------------------- | -------------------------------------------- |
| `NAIR_TEST_STREAM_SERVER` | E2E ストリーミングテスト用 RTMP サーバー URL |
| `NAIR_TEST_STREAM_KEY`    | E2E ストリーミングテスト用ストリームキー     |

### OBS bridge

| 変数名                                                                          | 用途                                                                                                             |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `NAIR_OBS_BACKEND`                                                              | 未指定でも bridge 専用。`bridge` 以外は拒否。OSN 切替スイッチではない                                            |
| `NAIR_OBS_BRIDGE_BUILD`                                                         | 配布／E2E用の明示 build。公式 provenance 検証は必須。通常起動の build は setup の選択と一致させる                |
| `NAIR_OBS_BRIDGE_ADDON` / `NAIR_OBS_BRIDGE_BACKEND` / `NAIR_OBS_BRIDGE_RUNTIME` | 検証済み launcher／packaged helper が設定する絶対パス。任意 DLL の手動指定で検証を迂回しない                     |
| `NAIR_OBS_BRIDGE_PACKAGE_SHA256`                                                | stage manifest の整合性検証用                                                                                    |
| `NAIR_WINDOWS_ADDON`                                                            | launcher／packaged helper／E2E が検証済み `nair_windows.node` の絶対パスを設定。継承値を使う opt-in ではなく必須 |
| `NDI_RUNTIME_DIR_V5`                                                            | 外部 NDI runtime のディレクトリ。DLL は同梱せず、ユーザー指定を保持                                              |

---

## dev-hosts（dev環境接続）

dev-hosts は本番ドメイン（`*.nicovideo.jp` 等）を dev 環境ドメインに置換して接続する仕組みです。
設定は gitignored のファイルで管理するため、通常のビルドには一切影響しません。

### 設定ファイルの形式

`.dev-hosts.example.json` を参考に、以下の形式で設定ファイルを作成します（任意の場所に配置可）:

```json
{
  "domainMap": {
    "nicovideo.jp": "dev.nicovideo.jp"
  },
  "overrides": {
    "https://api.live2.nicovideo.jp": "https://api01.live2.dev.nicovideo.jp"
  },
  "cookieDomain": ".nicovideo.jp"
}
```

| フィールド     | 説明                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `domainMap`    | ドメインサフィックスの一括置換。`"nicovideo.jp": "dev.nicovideo.jp"` なら `account.nicovideo.jp` → `account.dev.nicovideo.jp` |
| `overrides`    | 特定 URL プレフィックスの例外置換（`domainMap` より優先）。longest prefix match で適用                                        |
| `cookieDomain` | dev 環境の cookie が有効なドメイン（通常は本番と同じ `.nicovideo.jp`）                                                        |

### セットアップ手順

1. **設定ファイルを作成する**

   上記の形式で設定ファイルを作成し、プロジェクト外の任意の場所（例: 秘匿リポジトリ）に置きます。

2. **`.dev-hosts-path` を作成する**

   プロジェクトルートに `.dev-hosts-path`（gitignored）を作成し、設定ファイルへの相対パスを記載します:

   ```
   ../your-private-repo/dev-hosts-staging.json
   ../your-private-repo/dev-hosts-test.json
   ```

   複数行で複数環境を列挙でき、`NAIR_DEV_HOSTS=N`（1始まり）で選択します。

3. **コンパイルして起動する**

   ```bash
   NAIR_DEV_HOSTS=1 pnpm compile && pnpm start
   ```

   コンパイル時に `dev-hosts.json` がプロジェクトルートに生成され、以後は **`pnpm start` だけ**で dev 環境として起動します（`NAIR_DEV_HOSTS` の指定不要）。公式 bridge の setup／native build は事前に済ませてください。例の環境変数構文は bash 用です。

4. **通常環境に戻す**

   ```bash
   pnpm compile   # NAIR_DEV_HOSTS なし
   ```

   フラグなしでコンパイルすると `dev-hosts.json` が自動削除され、次回 `pnpm start` から本番環境として起動します。

### パッケージビルド

`dev-hosts.json` がプロジェクトルートに存在する状態でパッケージビルドを行うと、自動的に asar にバンドルされます:

厳密検証済みの既存公式 build が必要です。社内版は `INTERNAL_PUBLISH_URL` を指定します。
インストーラー実行は UAC 確認と既存インストールへの影響があるため、人間が立ち会って行ってください。

```bash
# ローカルインストーラー
NAIR_DEV_HOSTS=1 pnpm compile:production && pnpm package:local

# ローカルインストーラー（無人インストール＋起動も含めて一括実行）
NAIR_DEV_HOSTS=1 pnpm run package:local:install

# 既に dist/ にあるインストーラーだけを無人インストール＋起動（package:local 以外の成果物でも可）
pnpm run install:dist

# 社内版インストーラー
NAIR_DEV_HOSTS=1 pnpm compile:production && pnpm package:internal-stable
```

### 動作上の特徴

- **Cookie 分離**: dev / 本番で独立した Electron session partition（`persist:dev-hosts`）を使用。ビルドを切り替えてもログイン状態が干渉しない
- **タイトルバー**: シアン色（`#009af4`）+「dev環境」バッジで視覚的に区別
- **通常ビルドへの影響なし**: `dev-hosts.json` がなければ全て本番動作

---

## 主要なnpmスクリプト

### 開発

| スクリプト                                  | 用途                                                             |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `pnpm compile`                              | 開発用ビルド（webpack development モード）                       |
| `pnpm run compile:production`               | 本番用ビルド（webpack production モード）                        |
| `pnpm run watch`                            | ウォッチモード（変更時に自動再ビルド）                           |
| `pnpm start`                                | stable / unstable を自動選択し、検証済み公式 bridge stage で起動 |
| `pnpm start:stable` / `pnpm start:unstable` | 指定チャンネルを同じ bridge launcher で起動                      |
| `pnpm dev`                                  | webpack HMR サーバーの接続を待ってから unstable の bridge launcher で起動 |
| `pnpm run native:setup`                     | 公式入力の準備・検証・成功時の選択更新（build なし）             |
| `pnpm run native:compile`                   | 選択済み native build・stage 更新（アプリ資産のbuildなし）      |

### テスト・品質

| スクリプト                 | 用途                                                                          |
| -------------------------- | ----------------------------------------------------------------------------- |
| `pnpm test`                | i18n・テスト TypeScript compile 後、公式 bridge を検証・配置して E2E/API 実行 |
| `pnpm run native:test:e2e` | 公式 bridge を検証・配置して E2E/API 実行（native build なし）                |
| `pnpm run native:test`     | 既存 build の CTest（取得・build なし）                                       |
| `pnpm run test:unit`       | ユニットテスト（Jest）                                                        |
| `pnpm lint`                | ESLint + Stylelint                                                            |
| `pnpm format`              | ESLint fix + Stylelint fix                                                    |
| `pnpm screentest`          | ビジュアルリグレッションテスト                                                |

### ネイティブホットキーの実動作テスト（Windows x64）

`test/e2e/hotkeys.ts` は通常の E2E スイート（`pnpm test`）の1つです。
テスト用の N Air にシーン切り替えホットキーを1件登録し、Windows の `SendInput`
で F24 を1回押下・解放して、対象のシーンがアクティブになることを確認します。
実物の `nair_windows.node` とアプリのホットキーサービスを通るテストです。

このテストだけ実行する場合:

```powershell
pnpm run native:test:e2e --test-name-pattern '^A native hotkey switches to the bound scene$'
```

ほかの E2E テストと同様、事前に `pnpm run native:compile` と `pnpm run compile` を実行してください。

- 対話可能な Windows デスクトップと Windows PowerShell が必要です。
- **F24 の入力はデスクトップ全体に届きます。他アプリに F24 の割り当てがないことを確認してください。**
  実行中は修飾キーを押さず、他のキー操作を控えてください。
- 既存の E2E ヘルパーの一時プロファイルで起動し、通常使用の設定は変更しません。
- ホットキーの登録は API 経由です。設定画面でのキー割り当て操作自体は対象外です。

### パッケージビルド

[ビルド済み ZIP](obs-bridge-prebuilt.md) を使います。CI などでは `NAIR_OBS_BRIDGE_BUILD` で既存の strict ビルドを明示できます。配布処理ではネイティブのビルドは行いません。
`NAIR_OBS_BACKEND=bridge` の opt-in は不要で、OSN／crash-handler は配布対象から除外します。
厳密検証済みの公式配布 manifest は `licenseReview.releaseReady: true` となり、
公開版・社内版の構成と release script を利用できます。開発用 runtime は配布できません。
`package:local` は公開せずローカル検証に使用します。配布可能な設定であることと、
署名・インストール・実配信などの製品動作の検証成功は区別してください。

| スクリプト                       | 用途                                                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `pnpm package:local`             | ローカル用インストーラー（コード署名なし）。`dev-hosts.json` があれば自動で dev 対応                            |
| `pnpm run install:dist`          | `dist/` にある既存インストーラーを無人インストール＋アプリ起動（再ビルド不要。どの `package:*` の成果物でも可） |
| `pnpm run package:local:install` | `compile:production` → `package:local` → `install:dist` を一括実行                                              |
| `pnpm package:internal-stable`   | 社内版 stable インストーラー（`INTERNAL_PUBLISH_URL` 必須）。`dev-hosts.json` があれば自動で dev 対応           |
| `pnpm package:internal-unstable` | 社内版 unstable インストーラー（`INTERNAL_PUBLISH_URL` 必須）。`dev-hosts.json` があれば自動で dev 対応         |
| `pnpm package:public-stable`     | 公開版 stable インストーラー                                                                                    |
| `pnpm package:public-unstable`   | 公開版 unstable インストーラー                                                                                  |

### インストーラーの動作確認（`install:dist`）

`pnpm run install:dist` は `dist/` に既にあるインストーラーを `/S --updated --force-run` 付きで実行し、無人インストール後にアプリを起動します。`package:local` に限らず `package:public-stable` などどの `package:*` が作った `n-air-app-setup.*.exe` でも動作します。再ビルドが不要なため、インストール手順だけを繰り返し試したいときは対象の `package:*` の直後にこれだけを使うと速いです（ローカルビルドを最初から通す場合は `package:local:install` を使ってください）。

- **UAC 確認ダイアログが1回表示されます。** `nsis.perMachine: true` のため昇格が必須で、これは抑制できません。管理者権限のシェルから実行すればダイアログは出ません
- `--updated` により VC++ ランタイムのダウンロードと、起動中の N Air の確認なし終了をスキップしています
- ライセンス同意ページ・インストール先選択・完了ページはサイレントインストールのため検証されません。それらを確認したい場合は `dist/` の exe を直接ダブルクリックしてください
- 失敗パス（旧バージョンのアンインストール失敗、vc_redist ダウンロード失敗）のエラーダイアログはサイレントでも表示されます。固まったように見えたら裏に隠れたダイアログを探してください。Ctrl+C では昇格したインストーラーを止められません
- **`appId` が同じチャンネル同士は既存インストールを上書き/アンインストールします。** `public-stable` / `internal-stable` / `local` は同一 appId (`jp.nicovideo.nair`)、`public-unstable` / `internal-unstable` は別の同一 appId (`jp.nicovideo.nair-unstable`) を共有しています。実行時に `dist/win-unpacked` の exe 名を表示するので、意図したチャンネルかを確認してください
- `pnpm run install:dist -- --no-run` でインストールのみ行い、アプリを起動しないようにできます

### コード署名のハッシュアルゴリズム

`electron-builder/stable.config.js`（unstable / internal も継承）では `win.signtoolOptions.signingHashAlgorithms: ['sha256']` を指定し、署名を SHA256 のみにしています。未指定だと electron-builder は `['sha1', 'sha256']` で2重署名し、ファイルごとに signtool とタイムスタンプ取得が2回走るため、署名工程が約2倍かかります。SHA1 署名が必要なのは SHA2 未対応の Windows 7 / Vista だけで、Electron 23 以降は Windows 7 / 8 / 8.1 のサポートが終了し Windows 10 以上が前提のため、不要です（Electron を上げても、23 未満に戻さない限りこの前提は変わりません）。

- **署名鍵の種類（RSA → ECDSA など）を変えるときは、この設定との整合を確認してください。** `signingHashAlgorithms` はダイジェスト（ファイルハッシュ・タイムスタンプ）のアルゴリズムを固定するもので、署名鍵の種類とは別物です。ただし証明書やツール（Azure Trusted Signing 等の `azureSignOptions` への移行を含む）を変える際は、`signtoolOptions` 自体が使われなくなる／アルゴリズム指定の方法が変わる可能性があります
- 署名後は `signtool verify /pa /all <file>` で、`Algorithm` が `sha256`、`Timestamp` が `RFC3161` の1行だけになっていることを確認できます
- 計測値（ローカル署名ビルド、`package:local` に `CERTIFICATE_SUBJECT_NAME` を設定、署名対象 24 ファイル）: 5分24秒 → 3分34秒（約1分50秒短縮）

### 同梱 exe の署名キャッシュ

`CERTIFICATE_SUBJECT_NAME` が設定されているときは、`win.signtoolOptions.sign` に `electron-builder/sign-with-cache.js` を指定し、同梱 exe（n-voice、elevate.exe など）の署名済みファイルをキャッシュします。2回目以降のビルドでは signtool を呼ばずにコピーで済ませます（PIN 入力も不要）。

- キャッシュのキーは「署名前ファイルの sha256」と「入力パスと説明文（`/d`、`/du`）を除いた signtool の引数」（証明書の thumbprint、ハッシュアルゴリズム、タイムスタンプサーバなど）。説明文（チャンネルごとの製品名）はキーに含めず、キャッシュ対象のファイルは説明文を付けずに署名するので、stable / unstable / 社内版 / local で同じファイルの署名結果が共有されます（正式リリースの署名に「社内版」などの名前が混ざることはありません。メイン exe・インストーラ・アンインストーラは従来どおり説明文付きで署名します）。証明書を更新するとキーが変わり、全部署名し直します
- バージョンが埋め込まれるメイン exe・インストーラ・アンインストーラは毎回署名します
- キャッシュの場所は `%LOCALAPPDATA%\n-air-app\sign-cache`（`NAIR_SIGN_CACHE_DIR` で変更可）。署名し直したいときはこのディレクトリを削除してください
- 掃除は自動です。キャッシュを使うたびにエントリの更新日時を更新し、ビルドごとに1回、90 日以上使われていないエントリ（依存更新で不要になったファイルなど）、壊れたエントリ、古い一時ファイルを削除します（ログに `pruned sign cache`）。キャッシュのキーの作り方を変えたときの旧エントリは、即削除せず 90 日の期限切れを待ちます（古いコードのビルドと同じキャッシュディレクトリを使っていても影響しません）。新しい形式への切り替え後は、各ファイルが 1 回だけ署名し直しになります
- ビルドログの `sign cache hit` / `sign cache stored` でキャッシュの利用状況を確認できます
- 計測値（`package:local`、署名あり）: 初回 3分22秒 → 2回目 2分11秒（同梱 exe 21 ファイルがキャッシュから取得、約70秒短縮）

### 同梱 DLL などの署名

Electron 同梱の `ffmpeg.dll` など、未署名の DLL は Smart App Control / WDAC が有効な環境で読み込みをブロックされることがあります（issue #1632）。署名時（`CERTIFICATE_SUBJECT_NAME` 設定時）は、`win.signExts` に `sign-with-cache.js` の `SIGN_EXTS`（`.dll`、`.node`、`.vvfx`）を指定して、electron-builder の走査対象にある EXE 以外のバイナリも署名します。

- electron-builder の走査対象（アプリ直下や `resources/app.asar.unpacked` など）では、これらの拡張子のうち署名が埋め込まれていないファイルだけを署名する
- `.vvfx` はボイスチェンジャーの本体（`rtvc.vvfx`）で、拡張子は違うが中身は DLL。このように `.dll` 以外の拡張子を持つ DLL を新しく同梱するときは、`SIGN_EXTS` に加える
- Intel や Microsoft などが署名済みのファイル（`d3dcompiler_47.dll` など）は、自社の証明書で上書きしない。electron-builder はこれらにも先に `signing` とログを出すが、続けて `skip signing: already signed` が出ていれば署名していない
- 署名キャッシュの対象。中身が変わるのは依存を更新したときだけなので、各チャンネルの初回以外は署名時間がほとんど増えない
- 計測値（`package:local`、署名あり）: 新規に 70 ファイルを署名した初回 7分4秒 → 全 95 ファイルがキャッシュから取得された2回目 2分26秒
- 署名されたかは `signtool verify /pa <ファイル>` で確認できる

公式 OBS ブリッジの `resources/obs-bridge` は通常の署名走査対象外です。`CERTIFICATE_SUBJECT_NAME` が設定された Windows x64 パッケージでは、検証済みのブリッジを一時ディレクトリにコピーし、未署名の `.exe` / `.dll` / `.node` / `.vvfx` を ASAR の作成前に署名します。既存の有効な埋め込み署名はそのまま残し、無効・不明な署名状態はエラーにします。起動時に公式の来歴と直接照合するバイナリは、既存の有効な署名を必須とし変更しません。

新規署名の証明書、タイムスタンプ、署名領域以外の一致を確認した後、配布用コピーからマニフェストを再生成します。パッケージ作成時に ASAR のメタデータと照合し、配置後の資産ハッシュも検証します。元の ZIP、開発ステージ、ビルド成果物や来歴の記録は変更しません。証明書未指定時は従来どおり署名せずに配置します。Smart App Control / WDAC が有効な端末での起動・機能確認は別途必要です。

---

## 設定ファイル一覧

| ファイル                  | git管理    | 用途                                                                     |
| ------------------------- | ---------- | ------------------------------------------------------------------------ |
| `.dev-hosts-path`         | gitignored | dev-hosts 設定ファイルへのパス一覧（1行1パス）                           |
| `dev-hosts.json`          | gitignored | `pnpm compile`（`NAIR_DEV_HOSTS` 指定時）に自動生成される dev-hosts 設定 |
| `.dev-hosts.example.json` | tracked    | dev-hosts 設定ファイルのテンプレート                                     |
| `.npmrc`                  | tracked    | pnpm 設定（`node-linker=hoisted` でネイティブモジュール対応）            |
| `sentry-defs.js`          | tracked    | Sentry 組織・プロジェクト定義                                            |
