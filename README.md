# 🐢 ウミガメの島 (Umigame Island Web App)

Google Apps Script (GAS) 環境で開発されたボードゲーム「ウミガメの島」のWebアプリケーション版です。
GitHub Pages を利用して、PCやiPadのブラウザ上で直接プレイできます。

## 🎮 ゲーム概要
- **プレイ人数:** 2〜10人
- **操作方法:** 基本はタッチ操作 ＋ **ワンタップで内蔵カメラ視線入力（2秒注視）に即時切替**
- **2台リアルタイム同期 (Firebase Realtime Database):**
  - **1台目（大画面用など）**で「ルーム作成」を選び、4桁のルーム番号を発行して開始
  - **2台目（操作用iPad/PCなど）**で「ルーム参加」を選び、同じ番号を入力すると、同じ画面・アニメーションがリアルタイムに連動
  - 視線入力のON/OFFは端末ごとに独立しているため、手元の端末だけカメラ視線入力を使って大画面に映す運用が可能

---
*Created by K-System Lab | Educational Tools & System Solutions*
