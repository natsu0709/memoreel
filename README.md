# memoreel (仮)

1日1ページの絵日記を友達と見せ合うSNSのデモ版。

## 構成
- `app/` … ソース(Vite + Firebase)。`cd app && npm i && npx vite build` で `app/dist` に出力し、中身をルートへコピー
- `index.html` `assets/` … 公開用ビルド
- `demo.html` … 最初のデモ版
- `firestore.rules` … Firestoreのセキュリティルール(別アプリと同居のため、実際は合体版を適用)
