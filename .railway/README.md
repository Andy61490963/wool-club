# 薅分論羊毛的 Railway 設定

[專案設定](railway.ts) 定義一個名為 `wool` 的專案、一個 `web` 服務與一顆掛載至 `/data` 的 `wool-data` 持久磁碟。SQLite 由單一服務實例使用。磁碟上的資料會跨部署保留，仍應另外安排備份。

## 日常發版

推送到 `main` 後，[GitHub Actions](https://github.com/Andy61490963/wool-club/actions/workflows/ci.yml) 會跑測試。Railway 的 `web` 服務透過 GitHub App 監聽同一分支，已開啟 **Wait for CI**。測試成功才會自動部署，拉取請求只跑測試。

查看發版時，比對 Actions 與 Railway 的提交版本，確認部署狀態為 `SUCCESS`，再檢查 [正式站健康狀態](https://web-production-6ea45286.up.railway.app/healthz)。日常發版不用執行 `railway up`，也不用在 GitHub 儲存 Railway 金鑰。

## 檢查連線與設定

在含有 `server.js` 的 `wool` 資料夾開啟 PowerShell，使用 Node.js 24 與 [Railway CLI](https://railway.com/agents/codex)。第一次在新電腦設定時，可執行 `npm install -g @railway/cli`，接著執行 `railway login` 並在瀏覽器授權。

```powershell
npm ci
npm test
railway whoami
railway status
```

若尚未連結，先執行 `railway list` 查看所屬工作區。已有本網站的專用專案可用 `railway link` 選取。首次建立才使用 `railway init --name wool`。確認 `railway status` 顯示預期的專案與環境後，再執行 `railway config plan`。

## 首次部署

1. 檢視變更清單。預期只有網站和掛載磁碟。若出現不相關的服務、刪除資源或更換磁碟，先停下來確認目標環境。[專案設定](https://docs.railway.com/infrastructure-as-code) 可能涵蓋整個環境。
2. 確認方案和費用後執行 `railway config apply`。使用 `railway service link web` 選取網站，確認 `wool-data` 掛載到 `/data`。
3. 從 `wool` 目錄執行 `railway up --service web`。保留 `.railwayignore`，避免上傳本機會員資料、重設信和環境設定檔。初次啟動時，雲端資料庫為空。
4. 執行 `railway deployment list --service web` 查看該次部署。狀態為 `SUCCESS` 後，如需公開網站，才在服務的 Networking 設定產生 HTTPS 網址。開啟該網址的 `/healthz`，應收到 HTTP 200 與 `{"ok":true}`。
5. 參照下方設定 Google 登入及寄信。金鑰僅填在平台內。未設定時，會員仍可用密碼登入，但不能透過信箱重設密碼。

## 登入與密碼重設

在 Railway 的 `web` 服務設定 `WOOL_PUBLIC_URL`，填入公開網站的 HTTPS 根網址，結尾不含斜線。服務變數獨立管理，專案配置不會同步或刪除密鑰。

將 `WOOL_SUPPORT_EMAIL` 設為可公開的支援信箱，供會員從隱私權頁面聯絡。請確認寄信腳本的 `SITE` 已由範例網址換成自己的網站，避免將個別部署的設定提交到公開儲存庫。

- **Google 登入**　建立網頁用戶端，將公開根網址加上 `/auth/google/callback` 登記為重新導向 URI。設定 `WOOL_GOOGLE_CLIENT_ID` 和 `WOOL_GOOGLE_CLIENT_SECRET`。只請求基本身分、電子信箱與個人檔案，伺服器不保存 Google 存取權杖。更換網址後必須同步更新 Google 的重新導向設定。
- **Apps Script 寄信**　把 [重設信腳本](../mail/重設信.gs) 的 `SITE` 設為同一個根網址。用寄件帳戶部署為網頁應用程式，以擁有者身分執行並允許外部呼叫。設定 `WOOL_MAIL_MODE=apps-script` 和 `WOOL_APPS_SCRIPT_URL`，後者使用結尾為 `/exec` 的部署網址。本站與腳本以 30 秒內有效的一次性票券交付寄件資料，腳本不接受呼叫者指定收件人或信件內容。寄送受 [Google 寄件配額](https://developers.google.com/apps-script/guides/services/quotas) 限制。更新腳本後請將新版本套用到原部署。
- **Resend 寄信**　可改採 [Resend 設定](../README.md#選用實際寄信)。兩種寄信模式只需啟用一種。

## 執行方式

Railway 提供 `RAILWAY_DEPLOYMENT_ID`、`PORT` 和 [磁碟掛載位置](https://docs.railway.com/volumes) `RAILWAY_VOLUME_MOUNT_PATH`。網站會在該磁碟讀寫 `wool.sqlite`，監聽 `0.0.0.0`，要求 HTTPS 來源並使用安全的工作階段 Cookie。若缺少掛載位置，網站會停止啟動，避免將會員和積分寫入暫存空間。

部署之後，請用測試信箱建立帳戶、群組與一筆模擬需求，記下積分再重新部署。使用同一信箱登入並確認群組和紀錄仍在。實際寄信設定完成後，再測試忘記密碼與一次性重設連結。
