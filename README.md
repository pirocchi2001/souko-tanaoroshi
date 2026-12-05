# 倉庫棚卸しシステム

スマホでJAN-13を読み取って棚卸しし、母艦PCで既存ハンディスキャナ用のA4バーコードシートを印刷するWebアプリです。

| 画面 | URL | 使う場所 |
| --- | --- | --- |
| 端末（スマホ） | `index.html` | iPhone（ホーム画面に追加して使用）・Android（Chrome） |
| 母艦 | `mother.html` | 会社PCのChrome |
| 導入前チェック | `bokan-check.html` | 母艦PC |

`?demo` を付けると、Firebaseなしで動作を試せます（送信は模擬、母艦はサンプルデータ。母艦デモの合言葉は `demo1234`）。

## 仕組み
- 端末 → Firebase Firestore → 母艦。送るのは棚データだけで、PDFは母艦で作り直す
- 担当・場所・明細は端末で暗号化（AES-256-GCM）してから送る。クラウド上は暗号のまま
- 端末はオフラインでも読取・入力・保存ができ、電波が戻ると自動で送信する

## 本番の準備
1. `firebase-config.js` を自分のFirebaseプロジェクトの値に書き換える
2. Firebase Authentication で「端末用」「母艦用」の2アカウントを作る
3. `firestore.rules` のメールアドレスを書き換えて、Firestoreのルールに適用する
4. 端末・母艦の両方で、同じ暗号キー（合言葉）を設定する

このリポジトリにはパスワード・合言葉・在庫データは含まれません。

## 外部ライブラリ（同梱）
Firebase JS SDK（app/firestore/auth）・jsPDF・SheetJS は `lib/` に同梱しており、外部CDNからは読み込みません（CDN経由の改ざん対策、会社PCでCDNが遮断されても動くように）。

| ファイル | 中身 | 版 |
| --- | --- | --- |
| `lib/firebase.js` | Firebase SDK（app・firestore・auth を esbuild で1本のESMに束ねたもの） | firebase 10.12.2 |
| `lib/jspdf.umd.min.js` | jsPDF | 2.5.1 |
| `lib/xlsx.full.min.js` | SheetJS | 0.20.3（公式npmに無いため、公式配布物の再公開パッケージ `@e965/xlsx` から取得） |

- 作り直し・版の更新：`cd tools && npm ci && node build-lib.mjs`（版は `tools/package.json` で固定）
- `lib/SHA256SUMS` に同梱物のハッシュを記録。更新したら `sw.js` の `VERSION` も上げる
