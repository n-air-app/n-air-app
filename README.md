# N Air

[![Build status](https://github.com/n-air-app/n-air-app/actions/workflows/test.yml/badge.svg)](https://github.com/n-air-app/n-air-app/actions/workflows/test.yml)

N Air は Streamlabs OBS をベースにした、生放送に便利な機能が豊富に組み込まれた高画質配信ソフトです。NLE（Niconico Live Encoder）よりも、さらに便利になって生まれ変わりました。
![image](https://github.com/user-attachments/assets/5e53d0da-1751-4d37-8d39-4aac7588224e)

## 動作条件

- DirectX 10.1 互換の GPU
- Windows 11 以降(64 ビット版)
- メモリ：8GB 以上
- CPU：Core i5 第四世代相当
- インターネット接続環境が必要です。

## インストール

<https://n-air-app.nicovideo.jp/>

## ビルド方法

### Node.js

npm パッケージをインストールし、さまざまなスクリプトを実行するには Node が必要です。

Node.js 24（24.14.0 以上、25 未満）または 26（27 未満）を使用します。既定は `.node-version` の 24.22.1 です：<https://nodejs.org/>

リポジトリルートの `.node-version` に厳密なバージョンを固定しています。[fnm](https://github.com/Schniz/fnm) や [nvm](https://github.com/nvm-sh/nvm) など `.node-version` に対応したバージョン管理ツールを使っていれば、`cd` するだけで自動的に切り替わります(`--use-on-cd` 相当の設定が必要です)。

### pnpm

各ノードモジュールの正しいバージョンを使用するためには、pnpm パッケージマネージャーを使用する必要があります。

Corepack が有効なら自動的にインストールされます。
手動インストール方法については、こちらを参照してください：<https://pnpm.io/ja/installation>

### インストール

1. [N Voice](https://github.com/n-air-app/n-voice-package) のモジュールが GitHub Repository を使っているため、GitHub の[Personal Access token(classic)を read:packages スコープをつけて作成](https://github.com/settings/tokens)し、npm login する。

```bash
npm login --scope=@n-air-app --registry=https://npm.pkg.github.com
> Username: USERNAME (of GitHub)
> Password: TOKEN (GitHub Personal Access Token(classic) with read:packages scope)
```

2. GitHub への SSH 鍵登録（git 依存関係を使用するため必要）

一部の依存関係は GitHub リポジトリから直接取得されます。
これらは SSH 経由でクローンされるため、GitHub に SSH 公開鍵を登録する必要があります。

**症状**: pnpm install 実行時に以下のようなエラーが出る場合は、SSH 鍵の設定が必要です:

```
Host key verification failed.
fatal: Could not read from remote repository.
Please make sure you have the correct access rights
```

**設定手順**:

- SSH 鍵の生成と GitHub への登録方法は、GitHub 公式ドキュメントを参照してください
  - [SSH 鍵の生成](https://docs.github.com/ja/authentication/connecting-to-github-with-ssh/generating-a-new-ssh-key-and-adding-it-to-the-ssh-agent)
  - [GitHub アカウントへの SSH 鍵の追加](https://docs.github.com/ja/authentication/connecting-to-github-with-ssh/adding-a-new-ssh-key-to-your-github-account)

**注意**: CI 環境では `git config` で HTTPS へ自動変換されるため、SSH 鍵設定は不要です。

3. pnpm を介してすべての node モジュールをインストールする。

```bash
pnpm install
pnpm install --dir bin # binディレクトリのpnpm installも実行する(pnpm start に必要)
```

4. 公式 OBS bridge の入力を準備し、native と画面側をビルドする。

```powershell
pnpm run native:setup
pnpm run native:compile
pnpm run compile
```

### 実行

OBS の実行経路は公式 prebuilt OBS 30.2.3 の bridge のみです。検証済み stage を使って起動します。
デバッガから起動する場合も、同じ検証済み資産と環境設定が必要です。Electron の直接起動は代用になりません。

```powershell
pnpm start
```

### 公式 OBS bridge の準備と起動

**作業ツリーの OSN 依存撤去と bridge 接続は実装済みです。** `package.json`／`pnpm-lock.yaml` の
OSN／crash-handler 依存、旧 `postinstall` と additional の2ファイルは削除され、型・enum は
アプリ側で所有します。`pnpm start`／stable／unstable／dev は検証済み bridge launcher、
`pnpm test`／`native:test:e2e` は公式 bridge の E2E stage を使用し、OSN へ戻りません。
通常起動・テストの前提となる入力・native は `native:*`、画面側資産は `compile` で準備します。

依存パッケージのインストール後、次のコマンドで取得・ビルド・起動できます。
Windows x64 と MSVC v143 14.44 などの必要環境は [詳細手順](docs/obs-bridge-packaging.md#別pcでの開発ビルド) を参照してください。

```powershell
pnpm run native:setup   # 初回の材料取得・設定（取得済みなら再利用）
pnpm run native:compile # native bridge・Windows addonをビルドし開発用stageを更新
pnpm run compile        # N Airの画面側資産をビルド
pnpm start              # 起動（stable / unstable を自動選択）
pnpm run native:test    # ビルド済み native のテスト（任意）
```

起動は普段の保存データを使用し、設定変更も同じ保存先に書き込みます。
隔離して試す場合は `pnpm start --profile-path .local\nair-obs\manual-profile` を使ってください。
`pnpm start --check-only` は起動・プロファイル作成なしで stage を検証します。
同じ build の更新を stage に反映するには `pnpm start --refresh-stage` を使います。
`--build-directory path` は公式 setup の選択と一致する build、`--node-directory path` は
対応する Windows x64 Node のディレクトリを指定します。起動オプションは kebab-case に統一し、
旧 PowerShell 起動スクリプトと `native:start` は廃止しました。
setup は入力の取得・検証・選択のみで、OBS 自体をビルドしません。compile は native のビルドと
stage 更新、start は stage の検証・再利用を行います。未選択・不整合・旧供給元はエラーとなり、
OSN／旧 stage／ビルド直下へフォールバックしません。画面側だけの `pnpm run compile` では native は更新されません。

ホットキーと画面全体のスポイトは、自前の `nair_windows.node` を全起動モードで必須とします。
main／renderer はこの addon 専用で、旧キー・色取得実装へ戻りません。通常 stage・配布・E2E では
manifest の hash 検証済み addon パスを設定し、不在・改変・ロード失敗はエラーにします。
`--windows-native` は互換用 no-op で、指定は不要です。
`color-picker`／`node-libuiohook` は `package.json`／`pnpm-lock.yaml` から撤去済みです。
`pnpm install` は lockfile を更新しましたが、Electron の `default_app.asar` の `EBUSY` で
停止しており、実際の依存インストール完了は未確認です。これは撤去の実装済み状態であり、
受入完了ではありません。過去の opt-in 実機確認は、この必須構成の再ビルド・
実起動・E2E・新配布物の受入を証明しません。

### 開発者向け設定

環境変数、dev環境接続（dev-hosts）、npmスクリプト、設定ファイル等の詳細は [docs/development.md](docs/development.md) を参照してください。

### OBS bridge のローカル配布検証

配布処理は公式 bridge を既定として、構築済み addon / backend / runtime を
hash 検証して asar 外へ配置します。`NAIR_OBS_BACKEND=bridge` の opt-in は不要です。
`nair_windows.node` も必須の検証・配置対象で、継承された `NAIR_WINDOWS_ADDON` は
検証済み配布先の絶対パスで上書きします。旧パッケージや build 直下への fallback はありません。
取得・native build は自動実行しません。厳密検証済みの公式配布 manifest は
`licenseReview.releaseReady: true` とし、公開・社内配布・リリース処理を利用できます。
開発用 runtime の配布禁止と、配布資産・来歴の検証は維持します。
`package:local` はローカル検証用であり、配布受入の完了を意味しません。
入力、main 接続 API、installer 不要の検証、未受入項目は [配布資産の手順](docs/obs-bridge-packaging.md) を参照してください。

`pnpm install --frozen-lockfile` は Electron の `default_app.asar` に対する `EBUSY` で停止しました。
ローカルの OSN／crash-handler ディレクトリはありませんが、クリーンインストール成功は未確認です。
今回の撤去後の native 再ビルド／CTest／E2E／新配布物の受入も未確認です。旧 receipt は pin／verifier の
変更で無効になり得るため、入力・build を保全して新規 setup し、receipt の書換えで回避しないでください。
旧 OSN の将来的な再導入は [OSN 復元ガイド](docs/obs-osn-restore.md) にまとめています。
これは現行の実行手順や依存パッケージだけの再インストール手順ではありません。

## ライセンス

N Air 本体は GPLv3 で公開しています。

N Air には外部の多くのソフトウェアを利用しております。それらに関しては各パッケージのライセンス条項を御確認ください。

## Special Thanks

This Open Source Program is forked from Streamlabs OBS, a software originally created by Streamlabs.

## 開発への参加について

N Air はオープンソースであり、どなたでも開発に参加できます。プルリクエストは n-air_development ブランチに出すようお願いいたします。

## バグ報告

- フィードバックへのリンク
  - <https://form.nicovideo.jp/forms/n_air_feedback>
- issue
  - <https://github.com/n-air-app/n-air-app/issues>

## ヘルプページへのリンク

<https://qa.nicovideo.jp/faq/show/11857>
