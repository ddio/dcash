# dcash：GnuCash 的手機隨手記

> A phone-friendly companion for [GnuCash](https://gnucash.org/) books stored as SQLite.
> Jot down expenses (with splits), cash income and transfers, and search your history from a mobile web page;
> a small desktop script writes the entries back into the book through the official Python bindings.
> Runs on Cloudflare's free tier behind email one-time-PIN login. This README is in Mandarin; see the [English landing page](https://dcash.ddio.io/en/).

介紹頁：[華語](https://dcash.ddio.io/)｜[English](https://dcash.ddio.io/en/)

GnuCash 只有桌面版，現金花費很容易忘記記。dcash 讓你：

- 用手機網頁隨手記下支出，支援分割交易（一筆跨多個類別），也能分開付款（例如一部分付現、一部分轉帳）。
- 記現金收入（例如簽領據拿到的講師費，放進錢包或戶頭），以及領錢、存錢這類付款科目之間的轉帳。
- 用關鍵字查歷史：某類花了多少、某樣東西以前買多少錢；收入和領錢、存錢的紀錄也查得到。
- 看現金錢包「應該剩多少」，隨時和實體錢包對帳。
- 沒訊號也能記、也能查，恢復連線後自動補送。
- 介面有華語與英語：網頁依瀏覽器語言、桌機依作業系統語系自動切換，也可以手動指定。

它不是線上版 GnuCash。帳本仍是唯一的正本，只在你的電腦上被寫入；
雲端只放「待入帳的條目」和「查詢用的支出快照」，隨時可以砍掉重建。

```
手機 ──(Cloudflare Access：email 驗證碼)──> Worker + D1
                                             ├ entries：待入帳條目
                                             └ chunks ：查詢用快照（每年一塊）
                                                 ▲ 上傳快照        │ 領取條目
                                         桌機 sync/dcash-sync（開關 GnuCash 時執行）
                                                 │ 官方 Python bindings
                                           你的 .gnucash 帳本
```

- `worker/`：Cloudflare Worker（API 與網頁）。`public/` 是不需要建置的純 HTML/JS。
- `sync/`：桌機同步腳本，只用 Python 標準函式庫和 `python3-gnucash`。

## 需求與限制

- 帳本以 **SQLite** 格式儲存（XML 格式不支援）。
- Linux 桌機，GnuCash 帶有 Python bindings。開發與測試環境是 Ubuntu 上的 GnuCash 4.8。
  - 有 bindings：Debian／Ubuntu（`apt install python3-gnucash`）、Fedora、Arch 的套件，或自行編譯（`-DWITH_PYTHON=ON`）。
  - 沒有 bindings：GnuCash 官方的 Flatpak、Windows 安裝檔、macOS 的 dmg（Homebrew 也是包同一個 app）。
    原因與各平台現況見 [GnuCash wiki](https://wiki.gnucash.org/wiki/Python_Bindings)。
- **macOS 尚未測試**。MacPorts 有獨立的 bindings 套件（`py312-gnucash` 等），理論上可行，
  但 `dcash-sync` 目前寫死使用 `/usr/bin/python3`，啟動包裝與桌面通知也只做了 Linux 版。歡迎幫忙驗證或送 PR。
- **Windows 不支援**：只能自行編譯帶 bindings 的 GnuCash，官方沒有測試過這條路。
- 一個 Cloudflare 帳號，免費方案即可（Workers、D1、Zero Trust Access）。
- 只記**單一幣別**（預設 TWD、整數金額）的支出、收入，以及付款科目之間的轉帳。外幣、投資買賣請回 GnuCash 記。
- 假設同一時間只有一個地方在寫帳本。帳本放在雲端硬碟同步資料夾沒問題，
  但 dcash 不處理兩台電腦同時編輯的情況，只會在偵測到衝突副本時停手並提醒。
- 支出、收入與轉帳的歷史會上傳到你自己的 Cloudflare 帳號，並快取在手機瀏覽器裡。介意的話請不要使用。

## 同步規則

`dcash-sync run` 每次執行：

1. 用唯讀 SQL 核對帳本結構（欄位、`versions` 表）。
2. 有待入帳條目時，檢查能不能寫：帳本沒被 GnuCash 開啟（`gnclock` 為空）、沒有寫入中的暫存檔、
   檔案已靜止 `quiet_seconds` 秒、資料夾裡沒有雲端硬碟的衝突副本。
   任一項不符就跳過寫入，原因會顯示在網頁上，桌面也會跳通知（同一原因一天一次）。
3. 可以寫的時候：逐筆驗證（科目白名單、金額上限、日期範圍）→ 壓縮備份帳本 →
   透過官方 bindings 寫入 → 用 SQL 讀回來核對。
4. 上傳有變動的快照區塊，最後才把條目標成已入帳。

每筆寫入的交易，備註欄尾端會有 `[dcash:xxxxxxxxxxxx]` 標記，用來防止重複入帳；
在 GnuCash 裡搜尋備註含 `dcash:` 就能列出所有手機記的帳。

## 同步時機

帳本只會在 GnuCash 或同步腳本裡變動，所以不需要定時執行。`sync/gnucash-with-dcash` 是 GnuCash 的啟動包裝：

- **開啟 GnuCash 前**：把手機記的帳寫進帳本（有條目時約半分鐘，期間會顯示進度視窗；沒有的話一兩秒）。
- **關閉 GnuCash 後**：上傳更新過的快照與錢包餘額；GnuCash 開著期間手機新記的帳也在這時入帳。

同步失敗或沒網路都不會擋住 GnuCash 開啟（API 逾時 10 秒），紀錄在 `~/.local/state/dcash/sync.log`。
從終端機直接執行 `gnucash` 不會經過包裝；需要時手動跑 `sync/dcash-sync run`。

## GnuCash 升級時

- 寫入只走官方 bindings（`sync/dcash_sync/bookwrite.py`，API 有變只需改這一個檔）。
- 讀取只碰 `accounts`、`commodities`、`transactions`、`splits`、`slots` 幾張核心表。
- 遇到沒看過的資料表版本，腳本會先複製一份帳本、實際寫一筆再讀回來（`dcash-sync selftest`），
  通過才會動正本；不通過就停下來並通知。

## 部署

安裝需要熟悉終端機與 Cloudflare 後台。如果你有在用 coding agent（Claude Code 之類），
可以讓它照 [docs/agent-install.md](docs/agent-install.md) 一路做完：你只需要開帳號、啟用 Zero Trust、
給一組 API token，其餘由 agent 用 API 設定並逐步驗證。以下是手動步驟。

### 1. Worker

```sh
cd worker
npm install
cp wrangler.example.toml wrangler.toml      # 你的設定，不進版控

# 部署憑證放在 worker/.cloudflare.env（不進版控），內容：
#   CLOUDFLARE_API_TOKEN=...
#   CLOUDFLARE_ACCOUNT_ID=...
# token 需要 Workers Scripts: Edit 與 D1: Edit
npm run cf -- d1 create dcash       # 把印出的 database_id 填進 wrangler.toml
npm run db:remote
npm run deploy                      # 得到 https://dcash.<子網域>.workers.dev
```

`npm run cf -- <指令>` 會帶著 `.cloudflare.env` 的憑證執行任意 wrangler 指令。

此時網站會回 503：Worker 在 Access 設定完成前一律拒絕請求。

### 2. Cloudflare Access

在 Cloudflare 後台（選單名稱可能隨改版略有不同）：

1. 第一次使用要先啟用 **Zero Trust**（選團隊名稱、Free 方案）。
2. 登入方式啟用 **One-time PIN**。
3. 建立一個 self-hosted 應用程式，網域填 Worker 的 `workers.dev` 網址，Session Duration 可設 1 個月。
   - 政策一：Action = Allow，Include = Emails = 你的 email。
   - 記下 **Application Audience (AUD) Tag** 和團隊網域（`xxx.cloudflareaccess.com`）。
4. **Access → Service Auth** 建立一組 service token，記下 Client ID 與 Client Secret。
   回到應用程式加政策二：Action = Service Auth，Include = 這組 service token。
5. 把 `ALLOWED_EMAIL`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`、`SYNC_CLIENT_ID` 填進 `wrangler.toml`，再 `npm run deploy` 一次。

### 3. 桌機

```sh
mkdir -p ~/.config/dcash
cp sync/config.example.json ~/.config/dcash/config.json
chmod 600 ~/.config/dcash/config.json     # 裡面有 service token
$EDITOR ~/.config/dcash/config.json

sync/dcash-sync accounts    # 列出可當付款來源的科目與類型（信用卡、電子支付等）
sync/dcash-sync check       # 現在能不能寫入
sync/dcash-sync run         # 第一次會上傳完整快照

# 讓應用程式選單裡的 GnuCash 改走啟動包裝
sed "s|^Exec=gnucash %f|Exec=$PWD/sync/gnucash-with-dcash %f|" \
  /usr/share/applications/gnucash.desktop > ~/.local/share/applications/gnucash.desktop
```

手機用瀏覽器打開網址，輸入 email 收驗證碼登入，再「加入主畫面」即可。

## 設定檔欄位

`~/.config/dcash/config.json`：

| 欄位 | 預設 | 說明 |
| --- | --- | --- |
| `book` | 必填 | 帳本絕對路徑 |
| `api_base` | 必填 | Worker 網址 |
| `access_client_id` / `access_client_secret` | 必填 | Access service token |
| `currency` | `TWD` | 記帳幣別；只有這個幣別的科目可選 |
| `pay_accounts` | `[]` | 可當付款來源的科目全名清單。留空就依下面兩項自動挑 |
| `pay_account_types` | `["CASH"]` | 自動挑的科目類型，可填 `CASH`、`BANK`、`CREDIT`、`ASSET`、`LIABILITY`。例如 `["CASH", "CREDIT"]` 會列出現金和所有信用卡。只用來分組的科目（有子科目、自己沒記過帳）不列 |
| `pay_exclude` | `[]` | 自動挑時要跳過的科目：全名含有清單裡任一段文字就不列，例如已停用的卡。在 GnuCash 把科目設成隱藏也有同樣效果 |
| `pay_include` | `[]` | 自動挑之外，另外要列出的科目全名清單，接在自動挑的後面。例如只想多列常用來轉帳的那一個銀行帳戶，而不是所有 `BANK` 類科目 |
| `default_pay_account` | 清單第一個 | 表單預設的付款來源 |
| `extra_accounts` | `[]` | 支出以外、也要能選成類別的科目全名清單，例如幫人代墊的應收帳款。這些科目的分錄也會進快照、可以查詢 |
| `snapshot_kinds` | `["income", "transfer"]` | 支出以外，也要上傳供查帳的交易：`income` 是收入科目的分錄，`transfer` 是付款科目之間的轉帳（領錢、存錢、繳卡費）。不想上傳收入就拿掉 `income`；`[]` = 只上傳支出 |
| `balance_accounts` | 付款科目中的 CASH 類 | 要在網頁顯示餘額的科目全名清單；`[]` = 都不顯示 |
| `quiet_seconds` | 120 | 帳本檔案要靜止多久才寫入 |
| `max_amount` | 200000 | 單一分錄金額上限 |
| `max_entry_age_days` | 400 | 可接受的最早日期 |
| `backup_dir` / `backup_keep` | `~/.local/share/dcash/backups` / 10 | 寫入前的壓縮備份 |
| `notify` | true | 是否用 `notify-send` 提醒 |
| `http_timeout` | 30 | API 請求逾時秒數 |
| `lang` | `auto` | 桌機訊息與通知的語言：`auto`（跟著作業系統語系）、`zh`、`en` |

## 安全設計

- Access 擋在最前面；Worker 另外自行驗證 Access 簽發的 JWT（簽章、AUD、email），未設定時一律 503。
- 網頁身分只能讀快照、寫 inbox；`/sync/*` 只接受 service token。
- 雲端資料不被信任：桌機入帳前會重新驗證每一筆，科目必須在帳本實際存在的白名單內。
  即使雲端被攻破，最壞情況是多出幾筆有標記、可從備份還原的支出。
- 快照只包含支出科目（以及你在 `extra_accounts` 指定的科目）的分錄（日期、描述、備註、科目、金額）。
  預設也包含收入科目的分錄，以及付款科目之間的轉帳，可以用 `snapshot_kinds` 關掉。投資買賣、其他資產之間的往來不上傳。
- 收入科目的名稱一律會上傳（記收入時要選類別）。
- 資產餘額只上傳 `balance_accounts` 指定的科目（預設只有現金錢包）。
- 變更類請求檢查 Origin；嚴格 CSP、不載入第三方資源；預覽網址關閉。

## 開發

```sh
# 桌機端測試：用 bindings 建一本暫時的帳本來跑（需要系統的 python3-gnucash）
cd sync && /usr/bin/python3 -m unittest discover tests

# Worker
cd worker
cp .dev.vars.example .dev.vars
npm run db:local
npm run dev            # http://127.0.0.1:8787，DEV_IDENTITY 只在 localhost 生效
```

介紹頁的原稿是 `tools/landing.src.html`（華語和英語寫在一起），改完執行 `python3 tools/build_landing.py`
產生 `docs/index.html` 和 `docs/en/index.html`。

`tools/make_demo_book.py <路徑> [zh|en]` 會建一本虛構的示範帳本（介紹頁的截圖就是用它拍的）。
`zh` 是台幣與台灣的日常店家；`en` 是美元與歐美常見的店家，設定檔要加 `"currency": "USD"`。

把設定檔的 `api_base` 指到 `http://127.0.0.1:8787`、`book` 指到帳本的**副本**
（`DCASH_CONFIG=/path/to/test-config.json sync/dcash-sync run`），就能整套測試。

## 授權

[MIT](LICENSE)
