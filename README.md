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
pnpm install --dir bin --ignore-workspace # binは独立したpnpmプロジェクト(pnpm start に必要)
```

4. ビルド済みの OBS bridge を用意し、画面側をビルドする。

```powershell
pnpm run compile
```

ローカルの `native:compile` で用意した stage があればそれを優先し、なければ[取得設定](native/obs-bridge/scripts/obs-bridge-prebuilt.json)で指定した ZIP を取得・検証して、同じ stage に配置します。通常の開発起動にネイティブのビルドツールは不要です。

### 実行

OBS の実行経路は公式 prebuilt OBS 30.2.3 の bridge のみです。検証済み stage を使って起動します。
デバッガから起動する場合も、同じ検証済み資産と環境設定が必要です。Electron の直接起動は代用になりません。

```powershell
pnpm start
```

OBS Bridge をローカルでビルドする場合や、開発・パッケージ共用の ZIP を更新する場合は、[OBS Bridge のビルド済み ZIP ガイド](docs/obs-bridge-prebuilt.md)を参照してください。

### 開発者向け設定

全体／個別ビルドの使い分け、各コマンドの責務は [開発手順](docs/development.md#ビルド起動検証の手順) を参照してください。
環境変数、dev環境接続（dev-hosts）、npmスクリプト、設定ファイル等も [開発者ガイド](docs/development.md) にまとめています。

### OBS bridge のローカル配布検証

配布処理は公式 bridge を既定として、構築済み addon / backend / runtime を
hash 検証して asar 外へ配置します。`NAIR_OBS_BACKEND=bridge` の opt-in は不要です。
`nair_windows.node` も必須の検証・配置対象で、継承された `NAIR_WINDOWS_ADDON` は
検証済み配布先の絶対パスで上書きします。旧パッケージや build 直下への fallback はありません。
取得・native build は自動実行しません。厳密検証済みの公式配布 manifest は
`licenseReview.releaseReady: true` とし、公開・社内配布・リリース処理を利用できます。
開発用 runtime の配布禁止と、配布資産・来歴の検証は維持します。
`package:local` はローカル検証用であり、配布受入の完了を意味しません。
詳細な構成・配布条件は [配布資産の手順](docs/obs-bridge-packaging.md)、
検証結果・残件は [検証計画](docs/nair-obs-validation-plan.md) を参照してください。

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
