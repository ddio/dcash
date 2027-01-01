"use strict";
// 隨手記前端。歷史資料整份放在手機端（IndexedDB），查帳在本機做，離線也能用。
// 所有來自資料的文字一律用 textContent 放進畫面，不組 HTML 字串。

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const money = (n, cur) => (cur ? cur + " " : "$") + Number(n).toLocaleString("en-US");
const today = () => new Date().toLocaleDateString("sv");
const t = i18n.t;
const reasons = (list) => list.map(i18n.code).join(t("joinSep"));

const state = {
  meta: null,          // {expense:[{g,n,sel}], income:[{g,n,sel}], pay:[{g,n}], default_pay}
  kind: "expense",     // 表單正在記的種類：expense、income、transfer
  qKind: "expense",    // 查帳正在看的種類
  acctName: new Map(), // guid -> 顯示名稱
  chunks: new Map(),   // key -> {hash, txs}
  rows: [],            // 攤平後的查詢列，日期新到舊
  txs: [],             // 以交易為單位的查詢資料，日期新到舊
  descIndex: [],       // 描述建議
  entries: [],         // 伺服器上的 inbox 條目
  outbox: [],          // 還沒送上伺服器的條目
  status: null,
  serverNow: null,
  loaded: false,       // 這次開啟後是否已經向伺服器確認過；之前畫面上的是上次的狀態
  progress: null,      // 下載歷史資料的進度 [已完成, 總數]
  authExpired: false,
  offline: false,
  editingId: null,
  updateReady: false,  // 偵測到新版，但使用者正打到一半
  shown: 100,
};

// ---- 本機儲存 -----------------------------------------------------------
const idb = (() => {
  let dbp;
  const open = () =>
    (dbp ||= new Promise((resolve, reject) => {
      const req = indexedDB.open("dcash", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", mode);
      const req = fn(tx.objectStore("kv"));
      tx.oncomplete = () => resolve(req && req.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  return {
    get: (k) => run("readonly", (s) => s.get(k)),
    set: (k, v) => run("readwrite", (s) => s.put(v, k)),
    del: (k) => run("readwrite", (s) => s.delete(k)),
    keys: () => run("readonly", (s) => s.getAllKeys()),
  };
})();

const loadOutbox = () => {
  try { state.outbox = JSON.parse(localStorage.getItem("dcash.outbox") || "[]"); } catch { state.outbox = []; }
};
const saveOutbox = () => localStorage.setItem("dcash.outbox", JSON.stringify(state.outbox));
const usage = () => { try { return JSON.parse(localStorage.getItem("dcash.usage") || "{}"); } catch { return {}; } };

// ---- API ----------------------------------------------------------------
class AuthError extends Error {}

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      redirect: "manual",
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    state.offline = true;
    renderBanner();
    throw e;
  }
  state.offline = false;
  if (res.type === "opaqueredirect" || res.status === 401) {
    state.authExpired = true;
    renderBanner();
    throw new AuthError("unauthenticated");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "HTTP " + res.status);
    err.status = res.status;
    throw err;
  }
  return data;
}

// ---- 資料載入 -----------------------------------------------------------
function setMeta(meta) {
  state.meta = meta;
  const names = meta.expense.map((a) => a.n);
  // 幾乎所有支出科目都掛在同一個頂層（例如「支出:」）底下，顯示時省略它
  const heads = new Map();
  for (const n of names) if (n.includes(":")) heads.set(n.split(":")[0], (heads.get(n.split(":")[0]) || 0) + 1);
  const top = [...heads].sort((a, b) => b[1] - a[1])[0];
  const head = top && top[1] > names.length / 2 ? top[0] + ":" : null;
  state.acctName = new Map(meta.expense.map((a) => [a.g, head && a.n.startsWith(head) ? a.n.slice(head.length) : a.n]));
  for (const a of meta.income || []) state.acctName.set(a.g, a.n.split(":").slice(1).join(":") || a.n);
  for (const p of meta.pay) state.acctName.set(p.g, p.n.split(":").pop());
}

// 目前種類可以選的類別：支出類別或收入類別
const categories = () => (state.meta ? (state.kind === "income" ? state.meta.income || [] : state.meta.expense).filter((a) => a.sel) : []);

function rebuildRows() {
  const rows = [], txs = [];
  // 快照裡的分錄依科目分成三種：支出類別、收入類別，其餘是付款科目之間轉帳的兩邊。
  // 同一筆交易同時有支出和收入的分錄時（例如薪水裡扣的費用），在兩邊各出現一次。
  const expense = new Set(state.meta ? state.meta.expense.map((a) => a.g) : []);
  const income = new Set(state.meta ? (state.meta.income || []).map((a) => a.g) : []);
  for (const chunk of state.chunks.values()) {
    for (const [d, desc, note, splits, cur] of chunk.txs) {
      const byKind = {};
      for (const [g, amt, memo] of splits) {
        const kind = income.has(g) ? "income" : expense.has(g) || !state.meta ? "expense" : "transfer";
        // 帳本裡收入記在貸方（負數），顯示時轉成正數
        (byKind[kind] = byKind[kind] || []).push(makeRow(d, desc, note, g, kind === "income" ? -amt : amt, memo, cur, null));
      }
      for (const [kind, list] of Object.entries(byKind)) {
        const tx = makeTx(d, desc, note, cur, null, list, kind);
        txs.push(tx);
        rows.push(...tx.splits);
      }
    }
  }
  const newestFirst = (a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0);
  state.rows = rows.sort(newestFirst);
  state.txs = txs.sort(newestFirst);

  // 描述建議：同一描述只留最近一筆交易。那筆只有一個支出項目時，選用建議會帶入它的類別與金額；
  // 多個項目的不帶入（每次買的組合通常不同）。
  const seen = new Map();
  for (const tx of state.txs) {
    if (!tx.desc || tx.kind === "transfer" || seen.has(tx.kind + tx.desc)) continue;
    const one = tx.splits.length === 1 ? tx.splits[0] : null;
    seen.set(tx.kind + tx.desc, { kind: tx.kind, desc: tx.desc, lower: tx.desc.toLowerCase(), d: tx.d, items: tx.splits.length,
      g: one ? one.g : null, amt: one && !tx.cur && one.amt > 0 ? one.amt : null });
  }
  state.descIndex = [...seen.values()];
}

function makeRow(d, desc, note, g, amt, memo, cur, pending) {
  const acct = state.acctName.get(g) || "";
  return { d, desc, note, g, amt, memo, cur, pending, acct, hay: [desc, note, memo, acct].join("\n").toLowerCase() };
}

// 一筆交易和它的所有分錄。hay 涵蓋整筆（描述、備註、每個細目的類別與品項），
// 所以關鍵字散在不同細目也找得到。
function makeTx(d, desc, note, cur, pending, splits, kind) {
  const hay = [desc, note, ...splits.flatMap((s) => [s.memo, s.acct])].join("\n").toLowerCase();
  return { d, desc, note, cur, pending, splits, hay, kind };
}

// 一筆交易要顯示、加總的金額。轉帳的兩邊一正一負，加起來是零，所以只算轉入的那一邊。
const txAmount = (tx, splits) => (tx.kind === "transfer" ? tx.splits.filter((s) => s.amt > 0) : splits).reduce((n, s) => n + s.amt, 0);

function pendingTxs() {
  const txs = [];
  for (const e of allInbox()) {
    if (e.status === "synced") continue;   // 已入帳的會出現在快照裡
    const kind = e.kind || "expense";
    const row = (g, amt, memo) => makeRow(e.date, e.description, e.note, g, amt, memo, null, e.status);
    const rows = e.splits.map((s) => row(s.account, s.amount, s.memo));
    if (kind === "transfer") rows.push(row(e.pay_account, -e.splits[0].amount, ""));      // 轉出的那一邊
    txs.push(makeTx(e.date, e.description, e.note, null, e.status, rows, kind));
  }
  return txs;
}

function allInbox() {
  const local = new Set(state.outbox.map((e) => e.id));
  return [...state.outbox.map((e) => ({ ...e, status: "local" })), ...state.entries.filter((e) => !local.has(e.id))];
}

async function loadCache() {
  const meta = await idb.get("meta");
  if (meta) setMeta(meta.meta);
  for (const key of await idb.keys()) {
    if (typeof key === "string" && key.startsWith("chunk:")) state.chunks.set(key.slice(6), await idb.get(key));
  }
  state.metaHash = meta ? meta.hash : null;
  rebuildRows();
}

async function refresh() {
  await flushOutbox();
  const boot = await api("GET", "/api/bootstrap");
  state.entries = boot.entries;
  state.status = boot.status;
  state.serverNow = boot.now;
  state.loaded = true;
  // 記住最後看到的狀態，下次開啟先顯示它，不會閃過「還沒同步」
  try { localStorage.setItem("dcash.boot", JSON.stringify({ status: boot.status, entries: boot.entries })); } catch { /* 存不下就算了 */ }
  renderAll();

  let metaChanged = false;
  if (boot.meta_hash && boot.meta_hash !== state.metaHash) {
    const meta = await api("GET", "/api/meta");
    await idb.set("meta", { hash: boot.meta_hash, meta });
    state.metaHash = boot.meta_hash;
    setMeta(meta);
    renderPay();
    metaChanged = true;
  }
  let changed = metaChanged;       // 科目名稱變了，查詢列也要重建
  const stale = Object.entries(boot.chunks).filter(([key, hash]) => state.chunks.get(key)?.hash !== hash);
  for (const [i, [key, hash]] of stale.entries()) {
    if (stale.length > 1) { state.progress = [i, stale.length]; renderBanner(); }
    const chunk = { hash, txs: await api("GET", "/api/chunk/" + key) };
    await idb.set("chunk:" + key, chunk);
    state.chunks.set(key, chunk);
    changed = true;
  }
  for (const key of [...state.chunks.keys()]) {
    if (key in boot.chunks) continue;
    await idb.del("chunk:" + key);
    state.chunks.delete(key);
    changed = true;
  }
  state.progress = null;
  if (changed || !state.rows.length) rebuildRows();
  renderAll();
}

async function flushOutbox() {
  for (const e of [...state.outbox]) {
    if (e.failed) continue;
    try {
      const saved = await api("PUT", "/api/entries/" + e.id, e);
      state.entries = [saved, ...state.entries.filter((x) => x.id !== e.id)];
      state.outbox = state.outbox.filter((x) => x.id !== e.id);
    } catch (err) {
      if (!err.status) break;                       // 沒網路或登入過期：下次再送
      if (err.status === 409) {
        state.outbox = state.outbox.filter((x) => x.id !== e.id);
        toast(t("toastEditLost"));
      } else {
        e.failed = err.message;                     // 留在手機上，讓使用者修正
      }
    }
    saveOutbox();
  }
}

// ---- 橫幅與狀態 ---------------------------------------------------------
function pendingCount() {
  return allInbox().filter((e) => e.status !== "synced").length;
}

function ago(iso) {
  const mins = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
  if (mins < 60) return t("minsAgo", Math.round(mins));
  if (mins < 60 * 48) return t("hoursAgo", Math.round(mins / 60));
  return t("daysAgo", Math.round(mins / 1440));
}

function renderBanner() {
  const lines = [];
  const add = (text, link) => {
    const d = el("div", null, text);
    if (link) {
      const a = el("a", null, link[0]);
      a.href = link[1];
      d.append(" ", a);
    }
    lines.push(d);
  };
  const waiting = pendingCount();
  const st = state.status;
  if (state.authExpired) add(t("bannerAuth"), [t("relogin"), "/login"]);
  else if (state.offline) add(t("bannerOffline"));
  if (state.outbox.length) add(t("bannerOutbox", state.outbox.length));
  if (!state.authExpired && !state.offline) {
    if (state.progress) add(t("loadingHistory", state.progress[0], state.progress[1]));
    if (!st) { if (state.loaded) add(t("bannerNeverSynced")); }
    else if (!st.ok) add(t("bannerSyncFailed", ago(st.at), st.error || t("unknownError")));
    else if (waiting && st.skipped && st.skipped.length) add(t("bannerSkipped", waiting, reasons(st.skipped)));
    else if (waiting && Date.now() - Date.parse(st.at) > 7 * 86400e3) add(t("bannerStale", waiting, t("days", Math.round((Date.now() - Date.parse(st.at)) / 86400e3))));
  }
  const rejected = state.entries.filter((e) => e.status === "rejected").length;
  if (rejected) add(t("bannerRejected", rejected));
  if (state.updateReady) add(t("bannerUpdate"), [t("updateNow"), "/"]);
  const b = $("#banner");
  b.replaceChildren(...lines);
  b.hidden = !lines.length;
  $("#inbox-count").textContent = waiting ? String(waiting) : "";
}

// ---- 新版偵測 -----------------------------------------------------------
// 回到畫面時重新抓外殼檔案（瀏覽器會用條件式請求，沒變就不重新下載），內容和開啟時不同就是有新版。
// 手上沒有打到一半的東西就直接重新載入，否則在橫幅提示，由使用者決定何時更新。
const SHELL_FILES = ["/", "/app.js", "/i18n.js", "/style.css"];
let shellSig = null;
let shellCheckedAt = 0;

async function shellSignature() {
  const parts = [];
  for (const f of SHELL_FILES) {
    const res = await fetch(f, { cache: "no-cache" });
    if (!res.ok) throw new Error("shell " + res.status);
    const text = await res.text();
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    parts.push(text.length + ":" + h);
  }
  return parts.join(",");
}

function idle() {
  const blank = (n) => !n.querySelector(".acct").dataset.g && !n.querySelector(".amt").value && !n.querySelector(".memo").value;
  return !state.editingId && state.kind === "expense" && !$("#f-xfer").value && !$("#f-desc").value && !$("#f-note").value && !$("#q").value
    && [...$("#splits").children].every(blank) && !$("#pays").children.length && !document.querySelector("dialog[open]");
}

async function checkShell() {
  if (state.updateReady || Date.now() - shellCheckedAt < 60e3) return;
  shellCheckedAt = Date.now();
  const sig = await shellSignature();
  if (!shellSig) { shellSig = sig; return; }
  if (sig === shellSig) return;
  if (idle()) { location.reload(); return; }
  state.updateReady = true;
  renderBanner();
}

let toastTimer;
function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

// ---- 錢包餘額 -----------------------------------------------------------
// 應有金額 = 帳本餘額 − 還沒入帳的隨手記，拿來和實體錢包對。
function renderBalances() {
  const box = $("#balances");
  const accounts = state.meta ? state.meta.pay.filter((p) => typeof p.bal === "number") : [];
  box.hidden = !accounts.length;
  if (!accounts.length) return;
  const waiting = allInbox().filter((e) => e.status !== "synced");
  const nodes = [];
  for (const p of accounts) {
    const delta = waiting.flatMap(balanceEffects).filter((x) => x.account === p.g).reduce((sum, x) => sum + x.amount, 0);
    const row = el("div", "bal-row");
    row.append(el("span", null, t("expected", p.n.split(":").pop())), el("b", null, money(p.bal + delta)));
    nodes.push(row);
    const detail = t("balBook", money(p.bal))
      + (delta < 0 ? t("balPending", money(-delta)) : delta > 0 ? t("balPendingIn", money(delta)) : "");
    nodes.push(el("div", "muted", detail + (state.status ? " · " + t("balAsOf", ago(state.status.at)) : "")));
  }
  box.replaceChildren(...nodes);
}

// ---- 記帳表單 -----------------------------------------------------------
const entryTotal = (e) => e.splits.reduce((sum, s) => sum + s.amount, 0);

// 一筆條目各付款來源付了多少：pay_extra 是其他來源，其餘由 pay_account 付
function payParts(e) {
  const extra = e.pay_extra || [];
  return [{ account: e.pay_account, amount: entryTotal(e) - extra.reduce((sum, p) => sum + p.amount, 0) }, ...extra];
}

// 一筆條目讓各付款科目的餘額變動多少：支出是減、收入是加、轉帳是一減一加
function balanceEffects(e) {
  const kind = e.kind || "expense";
  const sign = kind === "income" ? 1 : -1;
  const out = payParts(e).map((x) => ({ account: x.account, amount: sign * x.amount }));
  if (kind === "transfer") out.push(...e.splits.map((s) => ({ account: s.account, amount: s.amount })));
  return out;
}

// 切換表單記的種類。收入和支出共用同一張表單，只是類別清單不同、錢的方向相反；
// 轉帳（領錢、存錢）不選類別，改成選轉入的科目和金額。
function setKind(kind) {
  const changed = state.kind !== kind;
  state.kind = kind;
  const xfer = kind === "transfer";
  for (const b of document.querySelectorAll("#kinds button")) b.classList.toggle("active", b.dataset.kind === kind);
  $("#splits").hidden = $("#add-split").hidden = $("#total-row").hidden = xfer;
  $("#transfer").hidden = !xfer;
  if (xfer) $("#pays").replaceChildren();
  if (changed) { $("#splits").replaceChildren(); addSplit(); }     // 類別清單不同，選好的不能沿用
  const desc = $("#f-desc");
  desc.required = !xfer;
  desc.dataset.i18nPh = { expense: "descPh", income: "descPhIncome", transfer: "descPhTransfer" }[kind];
  $("#f-pay").dataset.i18nAria = { expense: "paidFrom", income: "depositTo", transfer: "transferFrom" }[kind];
  $("#add-pay").dataset.i18n = kind === "income" ? "addPayIn" : "addPay";
  i18n.applyStatic($("#entry-form"));
  $("#f-submit").textContent = t(state.editingId ? "saveEdit" : "save");
  $("#desc-suggest").hidden = true;
  renderPay();
}

function fillPay(sel, want, fallback) {
  sel.replaceChildren();
  if (!state.meta) return;
  for (const p of state.meta.pay) {
    const o = el("option", null, p.n.split(":").pop());
    o.value = p.g;
    sel.append(o);
  }
  sel.value = state.meta.pay.some((p) => p.g === want) ? want : fallback;
}

function renderPay() {
  const sel = $("#f-pay");
  fillPay(sel, sel.value, state.meta && state.meta.default_pay);
  for (const s of document.querySelectorAll("#pays .pay-acct")) fillPay(s, s.value, "");
  const other = state.meta && state.meta.pay.find((p) => p.g !== sel.value);
  fillPay($("#f-to"), $("#f-to").value, other ? other.g : "");
  $("#add-pay").hidden = !state.meta || state.meta.pay.length < 2 || state.kind === "transfer";
  updateTotal();
}

// 分開付款的一列：另一個付款來源付了多少
function addPay(data) {
  const node = $("#pay-tpl").content.firstElementChild.cloneNode(true);
  i18n.applyStatic(node);
  const taken = [$("#f-pay").value, ...readPays().map((p) => p.account)];
  const free = state.meta ? state.meta.pay.find((p) => !taken.includes(p.g)) : null;
  fillPay(node.querySelector(".pay-acct"), data && data.account, free ? free.g : "");
  if (data) node.querySelector(".amt").value = data.amount ?? "";
  node.querySelector(".amt").addEventListener("input", updateTotal);
  node.querySelector(".del").addEventListener("click", () => { node.remove(); updateTotal(); });
  $("#pays").append(node);
  updateTotal();
  return node;
}

function readPays() {
  return [...document.querySelectorAll("#pays .pay")].map((n) => ({
    account: n.querySelector(".pay-acct").value,
    amount: parseAmount(n.querySelector(".amt").value),
  }));
}

function addSplit(data) {
  const node = $("#split-tpl").content.firstElementChild.cloneNode(true);
  i18n.applyStatic(node);
  const acct = node.querySelector(".acct");
  const setAcct = (g) => {
    acct.dataset.g = g || "";
    acct.textContent = g ? state.acctName.get(g) || t("unknownCategory") : t("pickCategory");
    acct.classList.toggle("empty", !g);
  };
  node.setAcct = setAcct;
  setAcct(data && data.account);
  if (data) {
    node.querySelector(".amt").value = data.amount ?? "";
    node.querySelector(".memo").value = data.memo || "";
  }
  acct.addEventListener("click", () => openPicker((g) => { setAcct(g); node.querySelector(".amt").focus(); }));
  node.querySelector(".amt").addEventListener("input", updateTotal);
  node.querySelector(".del").addEventListener("click", () => { node.remove(); updateTotal(); });
  $("#splits").append(node);
  return node;
}

const parseAmount = (text) => {
  const t = text.replace(/[,\s$]/g, "");
  return /^-?\d+$/.test(t) ? parseInt(t, 10) : NaN;
};

function readSplits() {
  return [...document.querySelectorAll("#splits .split")].map((n) => ({
    account: n.querySelector(".acct").dataset.g,
    amount: parseAmount(n.querySelector(".amt").value),
    memo: n.querySelector(".memo").value.trim(),
  }));
}

function updateTotal() {
  const total = readSplits().reduce((sum, s) => sum + (Number.isNaN(s.amount) ? 0 : s.amount), 0);
  $("#f-total").textContent = money(total);
  const pays = readPays();
  const rest = $("#pay-rest");
  rest.hidden = !pays.length;
  if (!pays.length) return;
  const paid = pays.reduce((sum, p) => sum + (Number.isNaN(p.amount) ? 0 : p.amount), 0);
  rest.textContent = t(state.kind === "income" ? "payRestIn" : "payRest", state.acctName.get($("#f-pay").value) || "?", money(total - paid));
}

function resetForm(keepContext) {
  state.editingId = null;
  if (!keepContext) $("#f-date").value = today();
  $("#f-desc").value = "";
  $("#f-note").value = "";
  $("#splits").replaceChildren();
  $("#pays").replaceChildren();
  $("#f-xfer").value = "";
  addSplit();
  setKind("expense");
  $("#f-submit").textContent = t("save");
  $("#cancel-edit").hidden = true;
  $("#desc-suggest").hidden = true;
}

function editEntry(e) {
  state.editingId = e.id;
  $("#f-date").value = e.date;
  $("#f-desc").value = e.description;
  $("#f-note").value = e.note || "";
  setKind(e.kind || "expense");
  const known = (g) => state.meta && state.meta.pay.some((p) => p.g === g);
  if (known(e.pay_account)) $("#f-pay").value = e.pay_account;
  $("#splits").replaceChildren();
  $("#pays").replaceChildren();
  if (state.kind === "transfer") {
    addSplit();
    if (known(e.splits[0].account)) $("#f-to").value = e.splits[0].account;
    $("#f-xfer").value = e.splits[0].amount;
  } else {
    e.splits.forEach(addSplit);
    (e.pay_extra || []).forEach(addPay);
  }
  updateTotal();
  $("#f-submit").textContent = t("saveEdit");
  $("#cancel-edit").hidden = false;
  showTab("add");
}

async function submitEntry(ev) {
  ev.preventDefault();
  if (!state.meta) return toast(t("toastNoMeta"));
  const xfer = state.kind === "transfer";
  const from = $("#f-pay").value, to = $("#f-to").value;
  const splits = xfer ? [{ account: to, amount: parseAmount($("#f-xfer").value), memo: "" }] : readSplits();
  if (xfer && (!to || to === from)) return toast(t("toastSameAccount"));
  if (splits.some((s) => !s.account)) return toast(t("toastNeedCategory"));
  if (splits.some((s) => Number.isNaN(s.amount) || s.amount === 0)) return toast(t("toastBadAmount"));
  const total = splits.reduce((sum, s) => sum + s.amount, 0);
  if (total <= 0) return toast(t("toastTotal"));
  const pay_extra = xfer ? [] : readPays();
  if (pay_extra.some((p) => Number.isNaN(p.amount) || p.amount <= 0)) return toast(t("toastBadAmount"));
  const sources = [$("#f-pay").value, ...pay_extra.map((p) => p.account)];
  if (sources.some((g) => !g) || new Set(sources).size !== sources.length) return toast(t("toastPayDup"));
  if (pay_extra.reduce((sum, p) => sum + p.amount, 0) >= total) return toast(t("toastPayOver"));
  const entry = {
    id: state.editingId || crypto.randomUUID(),
    date: $("#f-date").value,
    kind: state.kind,
    // 轉帳沒填描述時，用「轉出 → 轉入」當描述
    description: $("#f-desc").value.trim() || (xfer ? state.acctName.get(from) + " → " + state.acctName.get(to) : ""),
    note: $("#f-note").value.trim(),
    pay_account: from,
    splits,
    pay_extra,
    created_at: new Date().toISOString(),
  };
  if (!entry.date || !entry.description) return toast(t("toastNeedFields"));

  // 先存在手機，再送出：沒訊號也不會掉
  state.outbox = [entry, ...state.outbox.filter((e) => e.id !== entry.id)];
  saveOutbox();
  if (!xfer) {
    const counts = usage();
    for (const s of splits) counts[s.account] = (counts[s.account] || 0) + 1;
    localStorage.setItem("dcash.usage", JSON.stringify(counts));
  }
  resetForm(true);
  toast(t("toastSaved", money(total)));
  renderAll();
  try { await flushOutbox(); } catch { /* 留在 outbox */ }
  renderAll();
}

function suggestDesc() {
  const box = $("#desc-suggest");
  const q = $("#f-desc").value.trim().toLowerCase();
  box.replaceChildren();
  if (!q) return (box.hidden = true);
  // 排序：描述和輸入完全相同的最前面（選它可以帶入類別與金額），再來是以輸入開頭的，最後是中間含有的；
  // 同一級裡最近用過的在前。
  const rank = (x) => (x.lower === q ? 0 : x.lower.startsWith(q) ? 1 : 2);
  const hits = state.descIndex.filter((x) => x.kind === state.kind && x.lower.includes(q))
    .sort((a, b) => rank(a) - rank(b) || (a.d < b.d ? 1 : a.d > b.d ? -1 : 0)).slice(0, 6);
  for (const h of hits) {
    const li = el("li");
    const hint = h.g
      ? [state.acctName.get(h.g), h.amt == null ? null : money(h.amt)].filter(Boolean).join(" ")
      : t("itemCount", h.items);
    li.append(el("span", null, h.desc), el("small", null, hint));
    // 按下時只擋住描述欄失焦；等 click 才動作。若在按下時就收起清單，
    // 觸控裝置隨後的 click 會落在清單底下的「選類別」按鈕上，誤開類別選單。
    li.addEventListener("pointerdown", (ev) => ev.preventDefault());
    li.addEventListener("click", () => {
      $("#f-desc").value = h.desc;
      box.hidden = true;
      const rows = document.querySelectorAll("#splits .split");
      const amt = rows[0] && rows[0].querySelector(".amt");
      // 只在表單還沒動過時帶入，不蓋掉已經選好的類別或填好的金額
      const untouched = rows.length === 1 && !rows[0].querySelector(".acct").dataset.g && !amt.value;
      const usable = categories().some((a) => a.g === h.g);
      if (untouched && usable) {
        rows[0].setAcct(h.g);
        if (h.amt != null) { amt.value = h.amt; updateTotal(); }
      }
      if (amt) { amt.focus(); amt.select(); }
    });
    box.append(li);
  }
  box.hidden = !hits.length;
}

// ---- 類別選擇器 ---------------------------------------------------------
let pickerCallback = null;

function openPicker(cb) {
  if (!state.meta) return toast(t("toastNoMeta"));
  pickerCallback = cb;
  $("#picker-q").value = "";
  renderPicker();
  $("#picker").showModal();
  $("#picker-list").scrollTop = 0;
  // 讓手機的「返回」鍵關掉選單，而不是離開頁面
  history.pushState({ picker: true }, "");
}

function renderPicker() {
  const q = $("#picker-q").value.trim().toLowerCase();
  const list = $("#picker-list");
  list.replaceChildren();
  const all = categories();
  const item = (a) => {
    const li = el("li", null, state.acctName.get(a.g));
    li.addEventListener("click", () => { $("#picker").close(); pickerCallback && pickerCallback(a.g); });
    return li;
  };
  if (q) {
    list.append(...all.filter((a) => a.n.toLowerCase().includes(q)).map(item));
    return;
  }
  const counts = { ...recentCounts(), ...usage() };
  const frequent = all.filter((a) => counts[a.g]).sort((a, b) => counts[b.g] - counts[a.g]).slice(0, 8);
  if (frequent.length) list.append(el("li", "sep", t("frequent")), ...frequent.map(item), el("li", "sep", t("all")));
  list.append(...all.map(item));
}

let recentCache = null;
function recentCounts() {
  if (recentCache && recentCache.n === state.rows.length) return recentCache.counts;
  const since = new Date(Date.now() - 180 * 86400e3).toLocaleDateString("sv");
  const counts = {};
  for (const r of state.rows) {
    if (r.d < since) break;
    counts[r.g] = (counts[r.g] || 0) + 0.1;     // 歷史紀錄的權重低於手機上實際選過的
  }
  recentCache = { n: state.rows.length, counts };
  return counts;
}

// ---- 查帳 ---------------------------------------------------------------
function renderSearch() {
  const tokens = $("#q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const months = Number($("#q-range").value);
  let since = "";
  if (months) {
    const d = new Date();
    d.setMonth(d.getMonth() - months);
    since = d.toLocaleDateString("sv");
  }
  // 以交易為單位比對。命中的細目 = 自己就符合全部關鍵字的分錄；
  // 如果關鍵字是散在不同細目才湊齊的，就把整筆的細目都列出來。
  const hits = [];
  for (const tx of [...pendingTxs(), ...state.txs]) {
    if (tx.kind !== state.qKind || tx.d < since || !tokens.every((t) => tx.hay.includes(t))) continue;
    const own = tx.splits.filter((s) => tokens.every((t) => s.hay.includes(t)));
    hits.push({ tx, matched: own.length ? own : tx.splits });
  }
  hits.sort((a, b) => (a.tx.d < b.tx.d ? 1 : a.tx.d > b.tx.d ? -1 : 0));

  let total = 0, foreign = 0;
  const years = new Map();
  for (const { tx, matched } of hits) {
    if (tx.cur) { foreign++; continue; }
    const amount = txAmount(tx, matched);
    total += amount;
    years.set(tx.d.slice(0, 4), (years.get(tx.d.slice(0, 4)) || 0) + amount);
  }
  $("#q-summary").textContent = state.rows.length
    ? t("searchSummary", hits.length.toLocaleString(), money(Math.round(total))) + (foreign ? t("searchForeign", foreign) : "")
    : t(state.loaded && !state.progress ? "noHistory" : "loading");
  const yearBox = $("#q-years");
  yearBox.hidden = !tokens.length || years.size < 2;
  yearBox.querySelector("ul").replaceChildren(
    ...[...years].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([y, amount]) => el("li", null, y + "　" + money(Math.round(amount)))));

  $("#q-results").replaceChildren(...hits.slice(0, state.shown).map(renderHit));
  $("#q-more").hidden = hits.length <= state.shown;
}

function renderHit({ tx, matched }) {
  const li = el("li");
  const xfer = tx.kind === "transfer";
  const single = tx.splits.length === 1 || xfer;
  const top = el("div", "item-top");
  top.append(el("span", "desc", tx.desc || t("noDesc")), el("span", "amt", money(txAmount(tx, matched), tx.cur)));
  const sub = el("div", "item-sub");
  if (tx.pending) sub.append(el("span", "tag warn", t("stPending")));
  const side = (out) => [...new Set(tx.splits.filter((s) => (s.amt < 0) === out).map((s) => s.acct))].join(t("listSep"));
  sub.append((xfer ? [tx.d, side(true) + " → " + side(false), tx.note]
    : [tx.d, single && tx.splits[0].acct, single && tx.splits[0].memo, tx.note]).filter(Boolean).join(" · "));
  li.append(top, sub);

  // 點一下標題列展開「全部細項」：和記帳表單一樣一列一項（類別、金額、品項備註），最後是整筆備註。
  // 再點一下收合。展開的內容等到第一次點開才建立。
  li.classList.add("hit");
  let full = null;
  const toggle = () => {
    if (!full) {
      full = el("div", "full");
      for (const s of tx.splits) {
        const row = el("div", "fitem");
        const head = el("div", "line");
        head.append(el("span", null, s.acct), el("span", "amt", money(s.amt, tx.cur)));
        row.append(head);
        if (s.memo) row.append(el("div", "memo", s.memo));
        full.append(row);
      }
      if (tx.splits.length > 1 && !xfer) {
        const sum = el("div", "line fsum");
        sum.append(el("span", null, t("total")), el("span", "amt", money(tx.splits.reduce((n, s) => n + s.amt, 0), tx.cur)));
        full.append(sum);
      }
      if (tx.note) full.append(el("div", "memo", tx.note));
      li.append(full);
    }
    li.classList.toggle("open");
  };
  top.addEventListener("click", toggle);
  sub.addEventListener("click", toggle);
  if (single) return li;

  // 多筆合一的交易：細目依科目分組，預設收合，點科目那一行展開。
  // 只有品項備註直接命中關鍵字的那一組會自動展開，因為那正是使用者在找的東西。
  const tokens = $("#q").value.toLowerCase().split(/\s+/).filter(Boolean);
  const items = el("ul", "items");
  const groups = (splits, dim) => {
    const byAcct = new Map();
    for (const s of splits) byAcct.set(s.g, [...(byAcct.get(s.g) || []), s]);
    return [...byAcct.values()].map((group) => {
      const row = el("li", dim ? "dim" : "");
      const amount = money(group.reduce((n, s) => n + s.amt, 0), tx.cur);
      if (group.length === 1) {
        row.classList.add("one");
        row.append(el("span", null, [group[0].acct, group[0].memo].filter(Boolean).join(" · ")), el("span", "amt", amount));
        return row;
      }
      const box = el("details");
      box.open = group.some((s) => s.memo && tokens.some((tk) => s.memo.toLowerCase().includes(tk)));
      const head = el("summary");
      head.append(el("span", null, group[0].acct + " · " + t("itemCount", group.length)), el("span", "amt", amount));
      box.append(head, ...group.map((s) => {
        const line = el("div", "line");
        line.append(el("span", null, s.memo || t("noMemo")), el("span", "amt", money(s.amt, tx.cur)));
        return line;
      }));
      row.append(box);
      return row;
    });
  };
  items.append(...groups(matched, false));
  const rest = tx.splits.filter((s) => !matched.includes(s));
  if (rest.length) {
    const more = el("li", "more", t("otherItems", rest.length, money(rest.reduce((n, s) => n + s.amt, 0), tx.cur)));
    more.addEventListener("click", () => more.replaceWith(...groups(rest, true)));
    items.append(more);
  }
  li.append(items);
  return li;
}

// ---- 待入帳 -------------------------------------------------------------
const STATUS_LABEL = {
  local: ["stLocal", "warn"], pending: ["stPending", "warn"], syncing: ["stSyncing", ""],
  rejected: ["stRejected", "bad"], synced: ["stSynced", ""],
};

function renderInbox() {
  const st = state.status;
  const box = $("#sync-status");
  if (!st) box.textContent = t(state.loaded ? "statusNever" : "loading");
  else {
    const parts = [t("statusLast", ago(st.at)) + (st.host ? " (" + st.host + ")" : "")];
    if (!st.ok) parts.push(t("statusFailed", st.error || ""));
    else if (st.skipped && st.skipped.length) parts.push(t("statusSkipped", reasons(st.skipped)));
    else parts.push(t("statusWrote", st.wrote || 0) + (st.rejected ? t("statusRejected", st.rejected) : ""));
    box.textContent = parts.join(" · ");
  }

  const items = allInbox();
  const list = $("#inbox-list");
  if (!items.length) return list.replaceChildren(el("li", "muted", t(state.loaded ? "inboxEmpty" : "loading")));
  list.replaceChildren(...items.map((e) => {
    const li = el("li", e.status === "synced" ? "done" : "");
    const total = e.splits.reduce((sum, s) => sum + s.amount, 0);
    const top = el("div", "item-top");
    const kind = e.kind || "expense";
    top.append(el("span", "desc", e.description), el("span", "amt", (kind === "income" ? "+" : "") + money(total)));
    const sub = el("div", "item-sub");
    const [label, cls] = STATUS_LABEL[e.status] || [e.status, ""];
    sub.append(el("span", "tag " + cls, STATUS_LABEL[e.status] ? t(label) : label));
    const paid = payParts(e);
    const payLabel = paid.length > 1
      ? paid.map((x) => (state.acctName.get(x.account) || "?") + " " + money(x.amount)).join(" + ")
      : state.acctName.get(e.pay_account);
    const name = (g) => state.acctName.get(g) || "?";
    if (kind === "transfer") sub.append([e.date, name(e.pay_account) + " → " + name(e.splits[0].account), e.note].filter(Boolean).join(" · "));
    else sub.append([e.date, kind === "income" && t("kindIncome"), payLabel,
      e.splits.map((s) => (state.acctName.get(s.account) || "?") + " " + money(s.amount) + (s.memo ? " (" + s.memo + ")" : "")).join(t("listSep")),
      e.note].filter(Boolean).join(" · "));
    li.append(top, sub);
    const problem = e.error || e.failed;
    if (problem) li.append(el("div", "item-sub", t("reason", i18n.code(problem))));
    if (["local", "pending", "rejected"].includes(e.status)) {
      const actions = el("div", "item-actions");
      const edit = el("button", null, t("edit"));
      edit.type = "button";
      edit.addEventListener("click", () => editEntry(e));
      const del = el("button", "ghost", t("del"));
      del.type = "button";
      del.addEventListener("click", () => removeEntry(e, del));
      actions.append(edit, del);
      li.append(actions);
    }
    return li;
  }));
}

async function removeEntry(e, button) {
  if (button.dataset.armed !== "1") {      // 點兩下才刪，避免誤觸
    button.dataset.armed = "1";
    button.textContent = t("delConfirm");
    return;
  }
  const wasLocal = state.outbox.some((x) => x.id === e.id);
  state.outbox = state.outbox.filter((x) => x.id !== e.id);
  saveOutbox();
  try {
    if (!wasLocal || state.entries.some((x) => x.id === e.id)) await api("DELETE", "/api/entries/" + e.id);
    state.entries = state.entries.filter((x) => x.id !== e.id);
  } catch (err) {
    toast(err.status === 409 ? t("toastAlreadySynced") : t("toastDeleteFailed", i18n.code(err.message)));
  }
  renderAll();
}

// ---- 安裝到主畫面 -------------------------------------------------------
// 只在「還沒安裝」時出現：已經從主畫面開啟（standalone）就不顯示。
// Chrome 系瀏覽器會在可安裝且尚未安裝時送出 beforeinstallprompt，可以直接跳安裝視窗；
// 其他手機瀏覽器（iOS Safari、Firefox 等）沒有這個機制，只能提示使用者從選單加入。
let installEvent = null;
let installedAlready = false;     // Chrome 能告訴我們這個 app 是否已經裝在這台裝置上
let hintReady = false;            // 等幾秒再顯示文字提示，免得在安裝按鈕出現前先閃一下
const isAndroid = /android/i.test(navigator.userAgent);
setTimeout(() => { hintReady = true; renderInstall(); }, 3000);
if (navigator.getInstalledRelatedApps) {
  navigator.getInstalledRelatedApps().then((apps) => { installedAlready = apps.length > 0; renderInstall(); }).catch(() => {});
}
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

addEventListener("beforeinstallprompt", (ev) => { ev.preventDefault(); installEvent = ev; renderInstall(); });
addEventListener("appinstalled", () => { installEvent = null; renderInstall(); });

function renderInstall() {
  let dismissed = false;
  try { dismissed = localStorage.getItem("dcash.installDismissed") === "1"; } catch { /* 當作沒按過 */ }
  const box = $("#install");
  const hint = hintReady && (isIos || isAndroid);
  box.hidden = isStandalone() || dismissed || installedAlready || !(installEvent || hint);
  if (box.hidden) return;
  $("#install-text").textContent = t(installEvent ? "installText" : isIos ? "installIos" : "installMenu");
  $("#install-btn").hidden = !installEvent;
}

async function doInstall() {
  if (!installEvent) return;
  installEvent.prompt();
  await installEvent.userChoice.catch(() => {});
  installEvent = null;          // 同一個事件只能用一次；使用者取消的話瀏覽器之後會再送
  renderInstall();
}

// ---- 版面 ---------------------------------------------------------------
function showTab(name) {
  for (const s of document.querySelectorAll(".tab")) s.hidden = s.id !== "tab-" + name;
  for (const b of document.querySelectorAll("nav button")) b.classList.toggle("active", b.dataset.tab === name);
  if (name === "search") renderSearch();
  if (name === "inbox") renderInbox();
}

function renderAll() {
  renderBanner();
  renderInstall();
  renderBalances();
  if (!$("#tab-search").hidden) renderSearch();
  if (!$("#tab-inbox").hidden) renderInbox();
}

function applyLanguage() {
  i18n.applyStatic();
  $("#lang-toggle").textContent = t("switchTo");
  setKind(state.kind);
  for (const n of document.querySelectorAll("#splits .split")) {
    i18n.applyStatic(n);
    n.setAcct(n.querySelector(".acct").dataset.g);
  }
  for (const n of document.querySelectorAll("#pays .pay")) i18n.applyStatic(n);
  updateTotal();
  renderAll();
}

async function main() {
  loadOutbox();
  try {
    const last = JSON.parse(localStorage.getItem("dcash.boot") || "null");
    if (last) { state.status = last.status; state.entries = last.entries || []; }
  } catch { /* 沒有上次的狀態 */ }
  i18n.applyStatic();
  $("#lang-toggle").textContent = t("switchTo");
  $("#f-date").value = today();
  for (const b of document.querySelectorAll("nav button")) b.addEventListener("click", () => showTab(b.dataset.tab));
  $("#entry-form").addEventListener("submit", submitEntry);
  $("#add-split").addEventListener("click", () => addSplit().querySelector(".acct").click());
  $("#add-pay").addEventListener("click", () => addPay().querySelector(".amt").focus());
  $("#f-pay").addEventListener("change", updateTotal);
  for (const b of document.querySelectorAll("#kinds button")) b.addEventListener("click", () => setKind(b.dataset.kind));
  for (const b of document.querySelectorAll("#q-kinds button")) {
    b.addEventListener("click", () => {
      state.qKind = b.dataset.kind;
      for (const x of document.querySelectorAll("#q-kinds button")) x.classList.toggle("active", x === b);
      state.shown = 100;
      renderSearch();
    });
  }
  $("#cancel-edit").addEventListener("click", () => resetForm(false));
  $("#f-desc").addEventListener("input", suggestDesc);
  // 晚一點才收起：太早收的話，點建議的那一下會落到底下的元件
  $("#f-desc").addEventListener("blur", () => setTimeout(() => ($("#desc-suggest").hidden = true), 200));
  $("#picker-q").addEventListener("input", renderPicker);
  $("#picker-close").addEventListener("click", () => $("#picker").close());
  $("#picker-cancel").addEventListener("click", () => $("#picker").close());
  $("#picker").addEventListener("close", () => { if (history.state && history.state.picker) history.back(); });
  addEventListener("popstate", () => { if ($("#picker").open) $("#picker").close(); });
  let timer;
  $("#q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.shown = 100; renderSearch(); }, 120); });
  $("#q-range").addEventListener("change", () => { state.shown = 100; renderSearch(); });
  $("#q-more").addEventListener("click", () => { state.shown += 200; renderSearch(); });
  $("#lang-toggle").addEventListener("click", () => { i18n.toggle(); applyLanguage(); });
  $("#install-btn").addEventListener("click", doInstall);
  $("#install-dismiss").addEventListener("click", () => {
    try { localStorage.setItem("dcash.installDismissed", "1"); } catch { /* 只影響這次瀏覽 */ }
    renderInstall();
  });
  addEventListener("online", () => refresh().catch(() => {}));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    refresh().catch(() => {});
    checkShell().catch(() => {});
  });

  try { await loadCache(); } catch (e) { console.warn("讀取本機快取失敗", e); }
  renderPay();
  resetForm(false);
  renderAll();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  checkShell().catch(() => {});
  try { await refresh(); } catch (e) { renderAll(); }
}

main();
