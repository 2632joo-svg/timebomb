# ワイヤー・パニック(仮)

## 公開手順(ブラウザの操作だけで完了します)
1. GitHub で「New repository」を押して、空のリポジトリを作る。
2. 作成後の画面の「uploading an existing file」を押し、このフォルダの中身(public フォルダを含む)をすべてドラッグして「Commit changes」。
3. Render で「New」→「Web Service」→ 先ほどのリポジトリを選ぶ。
   Build Command は `npm install`、Start Command は `npm start`、Instance Type は Free を選んで「Create」。
4. 数分後に表示される URL(…onrender.com)を友達に送れば遊べます。

## 注意
- 無料プランは、しばらく使わないと眠り、最初のアクセスに30秒〜1分ほどかかります。
- サーバーが再起動すると、進行中の部屋は消えます。
