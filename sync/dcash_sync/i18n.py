"""桌機端訊息的語言。原始碼裡的華語字串就是鍵；英語對照在 EN。

語言來源：設定檔的 lang（"zh"、"en" 或 "auto"）；auto 時跟著作業系統的語系。
"""
import os

EN = {
    # 設定與啟動
    "找不到設定檔 %s，請參考 sync/config.example.json 建立":
        "Config file %s not found. Create it from sync/config.example.json",
    "設定檔有不認得的欄位：%s": "Unknown fields in the config file: %s",
    "設定檔缺少 %s": "The config file is missing %s",
    "設定檔的 lang 必須是 auto、zh 或 en": "lang in the config file must be auto, zh or en",
    "api_base 必須是 https": "api_base must use https",
    "設定檔缺少 access_client_id / access_client_secret":
        "The config file is missing access_client_id / access_client_secret",
    # API
    "認證失敗（HTTP %d），請檢查 service token 與 Access 政策：%s":
        "Authentication failed (HTTP %d). Check the service token and the Access policy: %s",
    "%s %s 失敗：HTTP %d %s": "%s %s failed: HTTP %d %s",
    "連不上 %s：%s": "Cannot reach %s: %s",
    "%s %s 回傳的不是 JSON（可能被導到登入頁）":
        "%s %s did not return JSON (probably redirected to the login page)",
    # 帳本
    "帳本裡沒有幣別 %s": "The book has no currency %s",
    "帳本裡找不到科目 %s": "Account %s not found in the book",
    "帳本缺少資料表 %s": "The book is missing table %s",
    "資料表 %s 缺少欄位 %s": "Table %s is missing columns %s",
    "%s 裡找不到科目：%s": "Account in %s not found: %s",
    "%s 的科目不可用（需為 %s、非佔位、非隱藏的資產或負債）：%s":
        "Account in %s cannot be used (must be a %s asset or liability, "
        "not a placeholder, not hidden): %s",
    "extra_accounts 裡找不到科目：%s": "Account in extra_accounts not found: %s",
    "extra_accounts 的科目不可用（需為 %s、非佔位、非隱藏，且不是支出或收入科目）：%s":
        "Account in extra_accounts cannot be used (must be a %s account that is not a placeholder, "
        "not hidden, and not an expense or income account): %s",
    "pay_account_types 只能填 %s，不能填：%s":
        "pay_account_types accepts only %s; not allowed: %s",
    "沒有可用的付款科目，請在設定檔填 pay_accounts":
        "No usable paying account. Set pay_accounts in the config file",
    "default_pay_account 不在 pay_accounts 裡": "default_pay_account is not in pay_accounts",
    "balance_accounts 的科目必須也在 pay_accounts 裡：%s":
        "Accounts in balance_accounts must also be in pay_accounts: %s",
    "找不到交易 %s": "Transaction %s not found",
    "交易 %s 的分錄與預期不符": "The splits of transaction %s are not what was expected",
    # 不能寫入與退回的原因
    "帳本正被 GnuCash 開啟": "the book is open in GnuCash",
    "帳本有寫入中的暫存檔": "the book has an unfinished write",
    "帳本 %s 秒前才變動，等雲端硬碟同步靜止":
        "the book changed %s s ago; waiting for cloud-drive sync to settle",
    "雲端硬碟出現衝突副本：%s": "the cloud drive made a conflicted copy: %s",
    "id 格式不對": "bad id",
    "日期格式不對": "invalid date",
    "日期在未來": "date is in the future",
    "日期太久以前": "date is too far back",
    "描述不合法": "invalid description",
    "備註不合法": "invalid note",
    "付款科目不在白名單": "the paying account is not allowed",
    "分錄數量不合法": "invalid number of splits",
    "類別科目不可用": "the category account is not available",
    "條目種類不合法": "invalid entry kind",
    "snapshot_kinds 只能填 income、transfer，不能填：%s":
        "snapshot_kinds accepts only income and transfer; not allowed: %s",
    "轉帳只能有一筆正數金額，而且轉出、轉入要是不同科目":
        "a transfer needs one positive amount and two different accounts",
    "金額必須是非零整數": "amounts must be non-zero whole numbers",
    "金額超過上限 %s": "amount exceeds the limit of %s",
    "分錄備註不合法": "invalid split memo",
    "總金額必須大於零": "the total must be greater than zero",
    "分開付款的科目或金額不合法": "invalid accounts or amounts in the split payment",
    "資料格式錯誤": "malformed entry",
    # 自我檢測
    "自我檢測：寫入後鎖沒有釋放": "Self-test: the lock was not released after writing",
    "自我檢測：寫入的交易讀不回來": "Self-test: the written transaction cannot be read back",
    "自我檢測：": "Self-test: ",
    "自我檢測：快照裡找不到剛寫入的交易":
        "Self-test: the written transaction is missing from the snapshot",
    "遇到沒驗證過的帳本結構 %s，先在副本上自我檢測":
        "Unverified book schema %s; running a self-test on a copy first",
    "自我檢測通過": "Self-test passed",
    "自我檢測通過：": "Self-test passed:",
    # 同步流程
    "dcash 同步": "dcash sync",
    "提醒：": "Notice: ",
    "有 %d 筆待入帳，但現在不能寫入：%s": "%d pending, but the book cannot be written now: %s",
    "%d 筆隨手記尚未入帳：%s": "%d phone entries not written yet: %s",
    "快照更新 %d 塊": "Snapshot: %d chunks updated",
    "快照更新 %d 塊，待入帳 %d 筆": "Snapshot: %d chunks updated, %d pending",
    "正在把 %d 筆隨手記寫入帳本，約需半分鐘…":
        "Writing %d phone entries into the book. This takes about half a minute…",
    "備份帳本 → %s": "Book backed up to %s",
    "帳本無法開啟（可能剛被 GnuCash 開啟）：%s":
        "Cannot open the book (GnuCash may have just opened it): %s",
    "沒有寫入": "not written",
    "入帳後驗證失敗：%s（帳本已備份，請檢查）":
        "Verification after writing failed: %s (the book was backed up; please check it)",
    "已入帳 %d 筆，退回 %d 筆": "%d written, %d rejected",
    "錯誤：": "Error: ",
    "同步失敗：": "Sync failed: ",
    "；": "; ",
    # 命令列
    "設定檔路徑（預設 ~/.config/dcash/config.json）":
        "config file path (default ~/.config/dcash/config.json)",
    "API 請求逾時秒數": "API request timeout in seconds",
    "入帳並更新快照（預設）": "write pending entries and update the snapshot (default)",
    "不等帳本檔案靜止（剛關掉本機的 GnuCash 時使用）":
        "do not wait for the book file to settle (use right after closing GnuCash locally)",
    "只更新快照，不寫帳本": "update the snapshot only; never write the book",
    "在帳本副本上驗證讀寫相容性": "verify read/write compatibility on a copy of the book",
    "列出可填進 pay_accounts 的科目": "list accounts that can go into pay_accounts",
    "顯示現在能不能寫入帳本": "show whether the book can be written right now",
    "結構簽章：": "Schema signature:",
    "可以寫入": "The book can be written",
    "不能寫入：": "The book cannot be written: ",
}


def detect() -> str:
    """跟著作業系統語系：zh 開頭的用華語，其餘用英語。"""
    for var in ("LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"):
        value = os.environ.get(var)
        if value:
            return "zh" if value.lower().startswith("zh") else "en"
    return "en"


_lang = detect()


def set_lang(lang: str) -> None:
    global _lang
    _lang = detect() if lang in (None, "auto") else lang


def _(text: str) -> str:
    return EN.get(text, text) if _lang == "en" else text
