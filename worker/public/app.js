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

const state = {
  meta: null,          // {expense:[{g,n,sel}], pay:[{g,n}], default_pay}
  acctName: new Map(), // guid -> 顯示名稱
  chunks: new Map(),   // key -> {hash, txs}
  rows: [],            // 攤平後的查詢列，日期新到舊
  descIndex: [],       // 描述建議
  entries: [],         // 伺服器上的 inbox 條目
  outbox: [],          // 還沒送上伺服器的條目
  status: null,
  serverNow: null,
  authExpired: false,
  offline: false,
  editingId: null,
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
    throw new AuthError("登入已過期");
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
  for (const p of meta.pay) state.acctName.set(p.g, p.n.split(":").pop());
}

function rebuildRows() {
  const rows = [];
  for (const { txs } of state.chunks.values()) {
    for (const [d, desc, note, splits, cur] of txs) {
      for (const [g, amt, memo] of splits) rows.push(makeRow(d, desc, note, g, amt, memo, cur, null));
    }
  }
  rows.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
  state.rows = rows;

  // 描述建議：同一描述只留最近一次，附上當時的類別
  const seen = new Map();
  for (const r of rows) {
    const hit = seen.get(r.desc);
    if (hit) hit.count++;
    else if (r.desc) seen.set(r.desc, { desc: r.desc, lower: r.desc.toLowerCase(), g: r.g, d: r.d, count: 1 });
  }
  state.descIndex = [...seen.values()];
}

function makeRow(d, desc, note, g, amt, memo, cur, pending) {
  const acct = state.acctName.get(g) || "";
  return { d, desc, note, g, amt, memo, cur, pending, acct, hay: [desc, note, memo, acct].join("\n").toLowerCase() };
}

function pendingRows() {
  const rows = [];
  for (const e of allInbox()) {
    if (e.status === "synced") continue;   // 已入帳的會出現在快照裡
    for (const s of e.splits) rows.push(makeRow(e.date, e.description, e.note, s.account, s.amount, s.memo, null, e.status));
  }
  return rows;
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

  if (boot.meta_hash && boot.meta_hash !== state.metaHash) {
    const meta = await api("GET", "/api/meta");
    await idb.set("meta", { hash: boot.meta_hash, meta });
    state.metaHash = boot.meta_hash;
    setMeta(meta);
    renderPay();
  }
  let changed = false;
  for (const [key, hash] of Object.entries(boot.chunks)) {
    if (state.chunks.get(key)?.hash === hash) continue;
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
        toast("修改沒有套用：這筆已經入帳了");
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
  if (mins < 60) return Math.round(mins) + " 分鐘前";
  if (mins < 60 * 48) return Math.round(mins / 60) + " 小時前";
  return Math.round(mins / 1440) + " 天前";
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
  if (state.authExpired) add("登入已過期，記的帳會先留在手機上。", ["重新登入", "/login"]);
  else if (state.offline) add("目前離線，記的帳會先留在手機上。");
  if (state.outbox.length) add(state.outbox.length + " 筆還沒上傳到雲端。");
  if (!state.authExpired && !state.offline) {
    if (!st) add("桌機還沒同步過。");
    else if (!st.ok) add("桌機同步失敗（" + ago(st.at) + "）：" + (st.error || "未知錯誤"));
    else if (waiting && st.skipped && st.skipped.length) add(waiting + " 筆待入帳，桌機暫時無法寫入：" + st.skipped.join("；"));
    else if (waiting && Date.now() - Date.parse(st.at) > 7 * 86400e3) add(waiting + " 筆待入帳，桌機已經 " + ago(st.at).replace("前", "") + "沒開 GnuCash 了；下次開啟時會自動入帳。");
  }
  const rejected = state.entries.filter((e) => e.status === "rejected").length;
  if (rejected) add(rejected + " 筆被桌機退回，請到「待入帳」修正。");
  const b = $("#banner");
  b.replaceChildren(...lines);
  b.hidden = !lines.length;
  $("#inbox-count").textContent = waiting ? String(waiting) : "";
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
    const pending = waiting.filter((e) => e.pay_account === p.g)
      .reduce((sum, e) => sum + e.splits.reduce((t, s) => t + s.amount, 0), 0);
    const row = el("div", "bal-row");
    row.append(el("span", null, p.n.split(":").pop() + " 應有"), el("b", null, money(p.bal - pending)));
    nodes.push(row);
    const detail = "帳本 " + money(p.bal) + (pending ? " − 待入帳 " + money(pending) : "");
    nodes.push(el("div", "muted", detail + (state.status ? "　·　帳本資料 " + ago(state.status.at) : "")));
  }
  box.replaceChildren(...nodes);
}

// ---- 記帳表單 -----------------------------------------------------------
function renderPay() {
  const sel = $("#f-pay");
  const keep = sel.value;
  sel.replaceChildren();
  if (!state.meta) return;
  for (const p of state.meta.pay) {
    const o = el("option", null, p.n.split(":").pop());
    o.value = p.g;
    sel.append(o);
  }
  sel.value = state.meta.pay.some((p) => p.g === keep) ? keep : state.meta.default_pay;
}

function addSplit(data) {
  const node = $("#split-tpl").content.firstElementChild.cloneNode(true);
  const acct = node.querySelector(".acct");
  const setAcct = (g) => {
    acct.dataset.g = g || "";
    acct.textContent = g ? state.acctName.get(g) || "（未知類別）" : "選類別";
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
}

function resetForm(keepContext) {
  state.editingId = null;
  if (!keepContext) $("#f-date").value = today();
  $("#f-desc").value = "";
  $("#f-note").value = "";
  $("#splits").replaceChildren();
  addSplit();
  updateTotal();
  $("#f-submit").textContent = "記下來";
  $("#cancel-edit").hidden = true;
  $("#desc-suggest").hidden = true;
}

function editEntry(e) {
  state.editingId = e.id;
  $("#f-date").value = e.date;
  $("#f-desc").value = e.description;
  $("#f-note").value = e.note || "";
  if (state.meta && state.meta.pay.some((p) => p.g === e.pay_account)) $("#f-pay").value = e.pay_account;
  $("#splits").replaceChildren();
  e.splits.forEach(addSplit);
  updateTotal();
  $("#f-submit").textContent = "儲存修改";
  $("#cancel-edit").hidden = false;
  showTab("add");
}

async function submitEntry(ev) {
  ev.preventDefault();
  if (!state.meta) return toast("還沒有科目資料，請先讓桌機同步一次");
  const splits = readSplits();
  if (splits.some((s) => !s.account)) return toast("每一列都要選類別");
  if (splits.some((s) => Number.isNaN(s.amount) || s.amount === 0)) return toast("金額請填整數");
  const total = splits.reduce((sum, s) => sum + s.amount, 0);
  if (total <= 0) return toast("合計必須大於零");
  const entry = {
    id: state.editingId || crypto.randomUUID(),
    date: $("#f-date").value,
    description: $("#f-desc").value.trim(),
    note: $("#f-note").value.trim(),
    pay_account: $("#f-pay").value,
    splits,
    created_at: new Date().toISOString(),
  };
  if (!entry.date || !entry.description) return toast("請填日期和描述");

  // 先存在手機，再送出：沒訊號也不會掉
  state.outbox = [entry, ...state.outbox.filter((e) => e.id !== entry.id)];
  saveOutbox();
  const counts = usage();
  for (const s of splits) counts[s.account] = (counts[s.account] || 0) + 1;
  localStorage.setItem("dcash.usage", JSON.stringify(counts));
  resetForm(true);
  toast("已記下 " + money(total));
  renderAll();
  try { await flushOutbox(); } catch { /* 留在 outbox */ }
  renderAll();
}

function suggestDesc() {
  const box = $("#desc-suggest");
  const q = $("#f-desc").value.trim().toLowerCase();
  box.replaceChildren();
  if (!q) return (box.hidden = true);
  const hits = state.descIndex.filter((x) => x.lower.includes(q) && x.lower !== q)
    .sort((a, b) => (a.d < b.d ? 1 : -1)).slice(0, 6);
  for (const h of hits) {
    const li = el("li");
    li.append(el("span", null, h.desc), el("small", null, state.acctName.get(h.g) || ""));
    li.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      $("#f-desc").value = h.desc;
      box.hidden = true;
      const rows = document.querySelectorAll("#splits .split");
      const usable = state.meta && state.meta.expense.some((a) => a.g === h.g && a.sel);
      if (rows.length === 1 && !rows[0].querySelector(".acct").dataset.g && usable) rows[0].setAcct(h.g);
      (rows[0] && rows[0].querySelector(".amt")).focus();
    });
    box.append(li);
  }
  box.hidden = !hits.length;
}

// ---- 類別選擇器 ---------------------------------------------------------
let pickerCallback = null;

function openPicker(cb) {
  if (!state.meta) return toast("還沒有科目資料");
  pickerCallback = cb;
  $("#picker-q").value = "";
  renderPicker();
  $("#picker").showModal();
}

function renderPicker() {
  const q = $("#picker-q").value.trim().toLowerCase();
  const list = $("#picker-list");
  list.replaceChildren();
  const all = state.meta.expense.filter((a) => a.sel);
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
  if (frequent.length) list.append(el("li", "sep", "常用"), ...frequent.map(item), el("li", "sep", "全部"));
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
  const source = [...pendingRows(), ...state.rows];
  const hits = source.filter((r) => r.d >= since && tokens.every((t) => r.hay.includes(t)));
  hits.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));

  let total = 0, foreign = 0;
  const years = new Map();
  for (const r of hits) {
    if (r.cur) { foreign++; continue; }
    total += r.amt;
    years.set(r.d.slice(0, 4), (years.get(r.d.slice(0, 4)) || 0) + r.amt);
  }
  $("#q-summary").textContent = state.rows.length
    ? hits.length.toLocaleString() + " 筆，合計 " + money(Math.round(total)) + (foreign ? "（另有 " + foreign + " 筆外幣未計入）" : "")
    : "還沒有歷史資料，請先讓桌機同步一次。";
  const yearBox = $("#q-years");
  yearBox.hidden = !tokens.length || years.size < 2;
  yearBox.querySelector("ul").replaceChildren(
    ...[...years].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([y, sum]) => el("li", null, y + "　" + money(Math.round(sum)))));

  const list = $("#q-results");
  list.replaceChildren(...hits.slice(0, state.shown).map((r) => {
    const li = el("li");
    const top = el("div", "item-top");
    top.append(el("span", "desc", r.desc || "（無描述）"), el("span", "amt", money(r.amt, r.cur)));
    const sub = el("div", "item-sub");
    if (r.pending) sub.append(el("span", "tag warn", "待入帳"));
    sub.append([r.d, r.acct, r.memo, r.note].filter(Boolean).join(" · "));
    li.append(top, sub);
    return li;
  }));
  $("#q-more").hidden = hits.length <= state.shown;
}

// ---- 待入帳 -------------------------------------------------------------
const STATUS_LABEL = {
  local: ["尚未上傳", "warn"], pending: ["待入帳", "warn"], syncing: ["入帳中", ""],
  rejected: ["被退回", "bad"], synced: ["已入帳", ""],
};

function renderInbox() {
  const st = state.status;
  const box = $("#sync-status");
  if (!st) box.textContent = "桌機還沒同步過。";
  else {
    const parts = ["上次桌機同步：" + ago(st.at) + (st.host ? "（" + st.host + "）" : "")];
    if (!st.ok) parts.push("失敗：" + (st.error || ""));
    else if (st.skipped && st.skipped.length) parts.push("未寫入：" + st.skipped.join("；"));
    else parts.push("入帳 " + (st.wrote || 0) + " 筆" + (st.rejected ? "、退回 " + st.rejected + " 筆" : ""));
    box.textContent = parts.join("　");
  }

  const items = allInbox();
  const list = $("#inbox-list");
  if (!items.length) return list.replaceChildren(el("li", "muted", "沒有待入帳的條目。"));
  list.replaceChildren(...items.map((e) => {
    const li = el("li", e.status === "synced" ? "done" : "");
    const total = e.splits.reduce((sum, s) => sum + s.amount, 0);
    const top = el("div", "item-top");
    top.append(el("span", "desc", e.description), el("span", "amt", money(total)));
    const sub = el("div", "item-sub");
    const [label, cls] = STATUS_LABEL[e.status] || [e.status, ""];
    sub.append(el("span", "tag " + cls, label));
    sub.append([e.date, state.acctName.get(e.pay_account),
      e.splits.map((s) => (state.acctName.get(s.account) || "?") + " " + money(s.amount) + (s.memo ? "（" + s.memo + "）" : "")).join("、"),
      e.note].filter(Boolean).join(" · "));
    li.append(top, sub);
    const problem = e.error || e.failed;
    if (problem) li.append(el("div", "item-sub", "原因：" + problem));
    if (["local", "pending", "rejected"].includes(e.status)) {
      const actions = el("div", "item-actions");
      const edit = el("button", null, "修改");
      edit.type = "button";
      edit.addEventListener("click", () => editEntry(e));
      const del = el("button", "ghost", "刪除");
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
    button.textContent = "再點一次確認刪除";
    return;
  }
  const wasLocal = state.outbox.some((x) => x.id === e.id);
  state.outbox = state.outbox.filter((x) => x.id !== e.id);
  saveOutbox();
  try {
    if (!wasLocal || state.entries.some((x) => x.id === e.id)) await api("DELETE", "/api/entries/" + e.id);
    state.entries = state.entries.filter((x) => x.id !== e.id);
  } catch (err) {
    toast(err.status === 409 ? "這筆已經入帳，請到 GnuCash 修改" : "刪除失敗：" + err.message);
  }
  renderAll();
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
  renderBalances();
  if (!$("#tab-search").hidden) renderSearch();
  if (!$("#tab-inbox").hidden) renderInbox();
}

async function main() {
  loadOutbox();
  $("#f-date").value = today();
  for (const b of document.querySelectorAll("nav button")) b.addEventListener("click", () => showTab(b.dataset.tab));
  $("#entry-form").addEventListener("submit", submitEntry);
  $("#add-split").addEventListener("click", () => addSplit().querySelector(".acct").click());
  $("#cancel-edit").addEventListener("click", () => resetForm(false));
  $("#f-desc").addEventListener("input", suggestDesc);
  $("#f-desc").addEventListener("blur", () => ($("#desc-suggest").hidden = true));
  $("#picker-q").addEventListener("input", renderPicker);
  $("#picker-close").addEventListener("click", () => $("#picker").close());
  let timer;
  $("#q").addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => { state.shown = 100; renderSearch(); }, 120); });
  $("#q-range").addEventListener("change", () => { state.shown = 100; renderSearch(); });
  $("#q-more").addEventListener("click", () => { state.shown += 200; renderSearch(); });
  addEventListener("online", () => refresh().catch(() => {}));
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh().catch(() => {}); });

  try { await loadCache(); } catch (e) { console.warn("讀取本機快取失敗", e); }
  renderPay();
  resetForm(false);
  renderAll();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  try { await refresh(); } catch (e) { renderAll(); }
}

main();
