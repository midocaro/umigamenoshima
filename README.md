# 🐢 ウミガメの島 (Umigame Island Web App)

Google Apps Script (GAS) 環境で開発されたボードゲーム「ウミガメの島」のWebアプリケーション版です。
GitHub Pages を利用して、ブラウザ上で直接プレイできます。

## 🎮 ゲーム概要
- **プレイ人数:** 2〜7人
- **対応環境:** PC / タブレット (iPad等) / スマートフォン
- **主な機能:**
  - カメのコマのおんぶ（スタック）と連動移動
  - 最大3個まで振れるダイスシステム（合計8以上でバーストしてスタートに戻る）
  - 移動計算：`出目の合計 × サイコロの個数`
  - 産卵場（0番マス）通過時の卵カード（得点）獲得判定
  - Web Audio API による完全合成効果音（ロール音・移動音・バースト音・ファンファーレ等）
  - 画面自動フィット機能（`#zoom-container`）

## 🚀 公開方法 (GitHub Pages)
1. 本リポジトリの **Settings** を開きます。
2. 左側メニューの **Pages** を選択します。
3. **Branch** を `main` (または `master`)、フォルダを `/ (root)` に設定して **Save** をクリックします。
4. 数分後に発行される公開URLにアクセスすると、ゲームを遊ぶことができます。

---
*Created by K-System Lab | Educational Tools & System Solutions*
