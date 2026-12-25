"use strict";
// 介面文字（華語 zh、英語 en）。語言偏好存在 localStorage；沒設定時依瀏覽器語言，zh 開頭的用華語，其餘用英語。
// 帳本裡的科目名稱、描述、備註是使用者自己的資料，不翻譯。

const I18N = {
  zh: {
    langName: "華語",
    switchTo: "English",
    tabAdd: "記帳", tabSearch: "查帳", tabInbox: "待入帳",
    date: "日期", paidFrom: "付款來源", period: "期間",
    kindExpense: "支出", kindIncome: "收入", kindTransfer: "領錢／存錢",
    depositTo: "存入的科目", transferFrom: "轉出的科目", transferTo: "轉入的科目",
    descPh: "描述（店家、買了什麼）",
    descPhIncome: "描述（誰給的、什麼收入）",
    descPhTransfer: "描述（選填，例如：領錢）",
    addPayIn: "＋ 分開存入（再加一個科目）",
    payRestIn: "其餘 {1} 存入「{0}」",
    balPendingIn: " ＋ 待入帳 {0}",
    toastSameAccount: "轉出和轉入要選不同的科目",
    addSplit: "＋ 再加一個類別",
    addPay: "＋ 分開付款（再加一個付款來源）",
    payRest: "其餘 {1} 由「{0}」付",
    notePh: "整筆備註（選填）",
    total: "合計",
    save: "記下來", saveEdit: "儲存修改", cancelEdit: "取消修改", cancel: "取消",
    amount: "金額", memoPh: "品項備註（選填）", removeRow: "移除這一列",
    pickCategory: "選類別", unknownCategory: "（未知類別）",
    pickerPh: "篩選類別", frequent: "常用", all: "全部",
    searchPh: "關鍵字（空白分隔 = 同時符合）",
    rangeAll: "全部", range3m: "近 3 個月", range1y: "近 1 年", range3y: "近 3 年",
    otherItems: "＋ 同一筆的其他 {0} 項　{1}",
    itemCount: "{0} 項", noMemo: "（未填品項）",
    byYear: "各年合計", showMore: "顯示更多", noDesc: "（無描述）",
    searchSummary: "{0} 筆，合計 {1}",
    searchForeign: "（另有 {0} 筆外幣未計入）",
    noHistory: "還沒有歷史資料，請先讓桌機同步一次。",
    installText: "把 dcash 安裝到主畫面，下次一點就開。",
    installIos: "要安裝到主畫面：點瀏覽器的「分享」按鈕，再選「加入主畫面」。",
    installMenu: "要安裝到主畫面：點瀏覽器的選單（三個點的按鈕），選「安裝」或「加到主畫面」。",
    installBtn: "安裝", installDismiss: "不用了",
    loading: "載入中…",
    loadingHistory: "正在下載歷史資料（{0}/{1}）…",
    expected: "{0} 應有",
    balBook: "帳本 {0}", balPending: " − 待入帳 {0}", balAsOf: "帳本資料 {0}",
    minsAgo: "{0} 分鐘前", hoursAgo: "{0} 小時前", daysAgo: "{0} 天前",
    days: "{0} 天",
    bannerAuth: "登入已過期，記的帳會先留在手機上。", relogin: "重新登入",
    bannerOffline: "目前離線，記的帳會先留在手機上。",
    bannerOutbox: "{0} 筆還沒上傳到雲端。",
    bannerNeverSynced: "桌機還沒同步過。",
    bannerSyncFailed: "桌機同步失敗（{0}）：{1}",
    bannerSkipped: "{0} 筆待入帳，桌機暫時無法寫入：{1}",
    bannerStale: "{0} 筆待入帳，桌機已經 {1}沒開 GnuCash 了；下次開啟時會自動入帳。",
    bannerRejected: "{0} 筆被桌機退回，請到「待入帳」修正。",
    bannerUpdate: "dcash 有新版。", updateNow: "立即更新",
    unknownError: "未知錯誤",
    toastNoMeta: "還沒有科目資料，請先讓桌機同步一次",
    toastNeedCategory: "每一列都要選類別",
    toastBadAmount: "金額請填整數",
    toastTotal: "合計必須大於零",
    toastPayDup: "付款來源不能重複",
    toastPayOver: "分開付款的金額加起來要小於合計",
    toastNeedFields: "請填日期和描述",
    toastSaved: "已記下 {0}",
    toastEditLost: "修改沒有套用：這筆已經入帳了",
    toastAlreadySynced: "這筆已經入帳，請到 GnuCash 修改",
    toastDeleteFailed: "刪除失敗：{0}",
    statusNever: "桌機還沒同步過。",
    statusLast: "上次桌機同步：{0}",
    statusFailed: "失敗：{0}",
    statusSkipped: "未寫入：{0}",
    statusWrote: "入帳 {0} 筆", statusRejected: "、退回 {0} 筆",
    inboxEmpty: "沒有待入帳的條目。",
    stLocal: "尚未上傳", stPending: "待入帳", stSyncing: "入帳中", stRejected: "被退回", stSynced: "已入帳",
    reason: "原因：{0}",
    edit: "修改", del: "刪除", delConfirm: "再點一次確認刪除",
    listSep: "、", joinSep: "；",
    codes: {
      locked: "帳本正被 GnuCash 開啟",
      journal: "帳本有寫入中的暫存檔",
      recent: "帳本 {0} 秒前才變動，等雲端硬碟同步靜止",
      conflict: "雲端硬碟出現衝突副本：{0}",
      bad_id: "id 格式不對", bad_date: "日期不合法", future_date: "日期在未來", too_old: "日期太久以前",
      bad_desc: "描述不合法", bad_note: "備註太長", pay_not_allowed: "付款科目不在桌機的白名單",
      bad_pay: "付款科目不合法", bad_splits: "分錄數量不合法", bad_account: "請選支出類別",
      account_not_allowed: "類別或科目不可用", bad_kind: "條目種類不合法",
      bad_transfer: "轉帳只能有一筆金額，而且轉出、轉入要是不同科目", bad_amount: "金額必須是非零整數",
      over_limit: "金額超過上限 {0}", bad_memo: "品項備註太長", nonpositive_total: "合計必須大於零",
      bad_pay_extra: "分開付款的科目或金額不合法",
      malformed: "資料格式錯誤", rejected: "桌機拒收",
      too_many_pending: "待入帳條目太多，請先讓桌機同步", already_synced: "這筆已經入帳，不能再修改",
      no_meta: "桌機還沒上傳過科目資料", forbidden: "沒有權限", server_error: "伺服器錯誤",
    },
  },
  en: {
    langName: "English",
    switchTo: "華語",
    tabAdd: "Add", tabSearch: "Search", tabInbox: "Inbox",
    date: "Date", paidFrom: "Paid from", period: "Period",
    kindExpense: "Expense", kindIncome: "Income", kindTransfer: "Transfer",
    depositTo: "Deposit to", transferFrom: "Transfer from", transferTo: "Transfer to",
    descPh: "Description (shop, what you bought)",
    descPhIncome: "Description (who paid you, what for)",
    descPhTransfer: "Description (optional, e.g. ATM withdrawal)",
    addPayIn: "+ Split the deposit (add an account)",
    payRestIn: "The remaining {1} goes to {0}",
    balPendingIn: " + pending {0}",
    toastSameAccount: "Pick two different accounts for a transfer",
    addSplit: "+ Add another category",
    addPay: "+ Split the payment (add a paying account)",
    payRest: "{0} pays the remaining {1}",
    notePh: "Note for the whole entry (optional)",
    total: "Total",
    save: "Save", saveEdit: "Save changes", cancelEdit: "Cancel edit", cancel: "Cancel",
    amount: "Amount", memoPh: "Item memo (optional)", removeRow: "Remove this row",
    pickCategory: "Pick a category", unknownCategory: "(unknown category)",
    pickerPh: "Filter categories", frequent: "Frequent", all: "All",
    searchPh: "Keywords (space-separated = match all)",
    rangeAll: "All time", range3m: "Last 3 months", range1y: "Last year", range3y: "Last 3 years",
    otherItems: "+ {0} more in this purchase, {1}",
    itemCount: "{0} items", noMemo: "(no memo)",
    byYear: "Totals by year", showMore: "Show more", noDesc: "(no description)",
    searchSummary: "{0} items, total {1}",
    searchForeign: " ({0} in other currencies not counted)",
    noHistory: "No history yet. Run a sync on the desktop first.",
    installText: "Install dcash on your home screen for one-tap access.",
    installIos: "To install: tap the browser's Share button, then “Add to Home Screen”.",
    installMenu: "To install: open the browser menu (the three-dot button) and choose “Install” or “Add to Home screen”.",
    installBtn: "Install", installDismiss: "Not now",
    loading: "Loading…",
    loadingHistory: "Downloading history ({0}/{1})…",
    expected: "{0} should hold",
    balBook: "Book {0}", balPending: " − pending {0}", balAsOf: "book data from {0}",
    minsAgo: "{0} min ago", hoursAgo: "{0} h ago", daysAgo: "{0} d ago",
    days: "{0} days",
    bannerAuth: "Your login expired. New entries stay on this phone for now.", relogin: "Log in again",
    bannerOffline: "You are offline. New entries stay on this phone for now.",
    bannerOutbox: "{0} not uploaded yet.",
    bannerNeverSynced: "The desktop has not synced yet.",
    bannerSyncFailed: "Desktop sync failed ({0}): {1}",
    bannerSkipped: "{0} pending; the desktop cannot write right now: {1}",
    bannerStale: "{0} pending; GnuCash has not been opened on the desktop for {1}. They will be written next time it opens.",
    bannerRejected: "{0} rejected by the desktop. Fix them in Inbox.",
    bannerUpdate: "A new version of dcash is available.", updateNow: "Update now",
    unknownError: "unknown error",
    toastNoMeta: "No account data yet. Run a sync on the desktop first",
    toastNeedCategory: "Pick a category for every row",
    toastBadAmount: "Amounts must be whole numbers",
    toastTotal: "The total must be greater than zero",
    toastPayDup: "Each paying account can be used only once",
    toastPayOver: "The split payments must add up to less than the total",
    toastNeedFields: "Fill in the date and description",
    toastSaved: "Saved {0}",
    toastEditLost: "Change not applied: this entry is already in the book",
    toastAlreadySynced: "Already in the book. Edit it in GnuCash",
    toastDeleteFailed: "Delete failed: {0}",
    statusNever: "The desktop has not synced yet.",
    statusLast: "Last desktop sync: {0}",
    statusFailed: "Failed: {0}",
    statusSkipped: "Not written: {0}",
    statusWrote: "{0} written", statusRejected: ", {0} rejected",
    inboxEmpty: "Nothing is waiting.",
    stLocal: "Not uploaded", stPending: "Pending", stSyncing: "Writing", stRejected: "Rejected", stSynced: "In the book",
    reason: "Reason: {0}",
    edit: "Edit", del: "Delete", delConfirm: "Tap again to delete",
    listSep: ", ", joinSep: "; ",
    codes: {
      locked: "the book is open in GnuCash",
      journal: "the book has an unfinished write",
      recent: "the book changed {0} s ago; waiting for cloud-drive sync to settle",
      conflict: "the cloud drive made a conflicted copy: {0}",
      bad_id: "bad id", bad_date: "invalid date", future_date: "date is in the future", too_old: "date is too far back",
      bad_desc: "invalid description", bad_note: "note is too long", pay_not_allowed: "the paying account is not allowed by the desktop",
      bad_pay: "invalid paying account", bad_splits: "invalid number of rows", bad_account: "pick an expense category",
      account_not_allowed: "the category or account is not available", bad_kind: "invalid entry kind",
      bad_transfer: "a transfer needs one amount and two different accounts", bad_amount: "amounts must be non-zero whole numbers",
      over_limit: "amount exceeds the limit of {0}", bad_memo: "item memo is too long", nonpositive_total: "the total must be greater than zero",
      bad_pay_extra: "invalid accounts or amounts in the split payment",
      malformed: "malformed entry", rejected: "rejected by the desktop",
      too_many_pending: "too many pending entries; sync the desktop first", already_synced: "already in the book; it can no longer be changed",
      no_meta: "the desktop has not uploaded account data yet", forbidden: "not allowed", server_error: "server error",
    },
  },
};

const i18n = (() => {
  const detect = () => {
    try {
      const saved = localStorage.getItem("dcash.lang");
      if (saved && I18N[saved]) return saved;
    } catch { /* 沒有 localStorage 就用瀏覽器語言 */ }
    const langs = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
    return /^zh\b/i.test(langs[0]) ? "zh" : "en";
  };
  let lang = detect();
  const fill = (text, args) => text.replace(/\{(\d)\}/g, (_, i) => (args[i] == null ? "" : args[i]));

  const t = (key, ...args) => fill(I18N[lang][key] ?? I18N.zh[key] ?? key, args);

  // 伺服器與桌機送來的是「代碼」或「代碼:參數」；不認得的原樣顯示
  const code = (raw) => {
    const [key, ...rest] = String(raw ?? "").split(":");
    const text = I18N[lang].codes[key];
    return text ? fill(text, [rest.join(":")]) : String(raw ?? "");
  };

  const applyStatic = (root = document) => {
    document.documentElement.lang = lang === "zh" ? "zh-Hant" : "en";
    for (const n of root.querySelectorAll("[data-i18n]")) n.textContent = t(n.dataset.i18n);
    for (const n of root.querySelectorAll("[data-i18n-ph]")) n.placeholder = t(n.dataset.i18nPh);
    for (const n of root.querySelectorAll("[data-i18n-aria]")) n.setAttribute("aria-label", t(n.dataset.i18nAria));
  };

  return {
    t, code, applyStatic,
    get lang() { return lang; },
    toggle() {
      lang = lang === "zh" ? "en" : "zh";
      try { localStorage.setItem("dcash.lang", lang); } catch { /* 只影響這次瀏覽 */ }
    },
  };
})();
