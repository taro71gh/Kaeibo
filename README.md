# 家計簿

スマホで使う自分用の家計簿 Web アプリ（PWA）。

- データはスマホのブラウザ内（localStorage）にだけ保存され、サーバーには送信されません
- ホーム画面に追加するとオフラインでも使えます
- 設定タブからバックアップ（JSON）の保存・復元、CSV 書き出しができます

## 構成

| パス | 内容 |
|---|---|
| `public/` | アプリ本体（GitHub Pages で公開される部分） |
| `server.js` / `start.bat` | PC で動作確認するための簡易サーバー |
| `.github/workflows/pages.yml` | `main` に push すると `public/` を GitHub Pages に公開 |
| `docs/spec.md` | 仕様書（画面・機能・データの仕様と変更履歴） |

## PCでの動作確認

`start.bat` をダブルクリック（Node.js が必要）。同じ Wi-Fi のスマホからも、表示されたアドレスで確認できます。
