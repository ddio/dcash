"""唯讀 SQL 存取帳本。

只碰 GnuCash 從 2.x 到 5.x 都沒變過的核心表，並在啟動時核對欄位與版本，
結構不認得就拒絕執行，不會默默讀錯。這個模組絕不寫入。
"""
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from fractions import Fraction
from urllib.parse import quote

from .i18n import _

REQUIRED_COLUMNS = {
    "books": ["root_account_guid"],
    "accounts": ["guid", "name", "account_type", "commodity_guid", "parent_guid",
                 "hidden", "placeholder"],
    "commodities": ["guid", "namespace", "mnemonic"],
    "transactions": ["guid", "currency_guid", "post_date", "description"],
    "splits": ["guid", "tx_guid", "account_guid", "memo", "value_num", "value_denom",
               "quantity_num", "quantity_denom"],
    "slots": ["obj_guid", "name", "string_val"],
    "versions": ["table_name", "table_version"],
    "gnclock": [],
}
VERSIONED_TABLES = ["accounts", "commodities", "transactions", "splits", "slots"]

MARKER_RE = re.compile(r"\s*\[dcash:([0-9a-f]{12})\]")
MAX_CHUNK_BYTES = 800_000


class SchemaError(Exception):
    pass


def marker_for(entry_id: str) -> str:
    return "[dcash:%s]" % entry_id.replace("-", "")[:12]


def _local_date(post_date: str) -> str:
    """post_date 以 UTC 儲存；舊版存當地午夜、新版存 10:59 UTC，轉回當地日期才一致。"""
    digits = re.sub(r"\D", "", post_date or "")[:14]
    if len(digits) < 14:
        return (post_date or "")[:10]
    dt = datetime.strptime(digits, "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    return dt.astimezone().date().isoformat()


def _amount(num: int, denom: int):
    f = Fraction(num, denom or 1)
    return int(f) if f.denominator == 1 else round(float(f), 4)


# pay_account_types 可以填的科目類型
PAY_TYPES = ("CASH", "BANK", "CREDIT", "ASSET", "LIABILITY")


def pay_parts(entry: dict) -> list:
    """一筆條目的付款分錄：[(科目 guid, 金額)]。

    pay_extra 是其他付款來源各付了多少（例如現金之外再轉帳一部分），其餘由 pay_account 付。
    """
    total = sum(int(s["amount"]) for s in entry["splits"])
    extra = [(p["account"], int(p["amount"])) for p in entry.get("pay_extra") or []]
    return [(entry["pay_account"], total - sum(amount for _acct, amount in extra))] + extra


# 條目種類：支出、收入（現金收入放進錢包或戶頭）、轉帳（領錢、存錢）
KINDS = ("expense", "income", "transfer")


def tx_splits(entry: dict) -> list:
    """一筆條目寫進帳本的所有分錄：[(科目 guid, 金額, 備註)]，正數是借方。

    支出：類別記借方、付款科目記貸方。轉帳相同，只是「類別」是轉入的科目。
    收入方向相反：收入科目記貸方，錢進到 pay_account（和 pay_extra）。
    """
    sign = -1 if entry.get("kind") == "income" else 1
    return ([(s["account"], sign * int(s["amount"]), s.get("memo") or "") for s in entry["splits"]]
            + [(acct, -sign * amount, "") for acct, amount in pay_parts(entry)])


class BookReader:
    def __init__(self, path: str):
        self.path = path
        self.db = sqlite3.connect("file:%s?mode=ro" % quote(path), uri=True, timeout=10)

    def close(self):
        self.db.close()

    # ---- 結構檢查 -------------------------------------------------------
    def check_schema(self):
        for table, cols in REQUIRED_COLUMNS.items():
            have = {r[1] for r in self.db.execute("PRAGMA table_info(%s)" % table)}
            if not have:
                raise SchemaError(_("帳本缺少資料表 %s") % table)
            missing = [c for c in cols if c not in have]
            if missing:
                raise SchemaError(_("資料表 %s 缺少欄位 %s") % (table, missing))

    def schema_signature(self) -> str:
        rows = dict(self.db.execute("SELECT table_name, table_version FROM versions"))
        return json.dumps({t: rows.get(t) for t in VERSIONED_TABLES}, sort_keys=True)

    def is_locked(self) -> bool:
        return self.db.execute("SELECT count(*) FROM gnclock").fetchone()[0] > 0

    # ---- 科目 -----------------------------------------------------------
    def accounts(self) -> dict:
        """guid -> dict(name 全名, type, currency, hidden, placeholder)，只含帳本主樹。"""
        root = self.db.execute("SELECT root_account_guid FROM books").fetchone()[0]
        rows = self.db.execute(
            "SELECT a.guid, a.name, a.account_type, a.parent_guid, a.hidden, a.placeholder,"
            " c.namespace, c.mnemonic FROM accounts a"
            " LEFT JOIN commodities c ON c.guid = a.commodity_guid").fetchall()
        raw = {r[0]: r for r in rows}
        out = {}

        def full_name(guid):
            parts = []
            seen = set()
            while guid and guid != root and guid in raw and guid not in seen:
                seen.add(guid)
                parts.append(raw[guid][1])
                guid = raw[guid][3]
            return ":".join(reversed(parts)) if guid == root else None

        for guid, r in raw.items():
            if guid == root:
                continue
            name = full_name(guid)
            if name is None:      # 範本樹或孤兒科目
                continue
            out[guid] = {
                "name": name, "type": r[2],
                "currency": r[7] if r[6] == "CURRENCY" else None,
                "hidden": bool(r[4]), "placeholder": bool(r[5]), "parent": r[3],
            }
        # 父科目隱藏時，子科目也視為隱藏
        return out

    def build_meta(self, cfg: dict) -> dict:
        accts = self.accounts()
        cur = cfg["currency"]

        def usable(a):
            return a["currency"] == cur and not a["placeholder"] and not a["hidden"]

        expense = [{"g": g, "n": a["name"], "sel": usable(a)}
                   for g, a in accts.items() if a["type"] == "EXPENSE"]
        expense.sort(key=lambda x: x["n"])

        by_name = {a["name"]: g for g, a in accts.items()}
        # 額外類別：支出以外的科目（例如代墊款的應收帳款），和支出類別一樣可以選、也會進快照
        for name in cfg.get("extra_accounts") or []:
            g = by_name.get(name)
            if not g:
                raise SystemExit(_("extra_accounts 裡找不到科目：%s") % name)
            if not usable(accts[g]) or accts[g]["type"] in ("EXPENSE", "INCOME", "ROOT"):
                raise SystemExit(_("extra_accounts 的科目不可用（需為 %s、非佔位、非隱藏，且不是支出或收入科目）：%s")
                                 % (cur, name))
            expense.append({"g": g, "n": ":".join(name.split(":")[-2:]), "sel": True, "x": 1})

        def named(field):
            """設定檔裡逐一指名的付款科目。"""
            out = []
            for name in cfg.get(field) or []:
                g = by_name.get(name)
                if not g:
                    raise SystemExit(_("%s 裡找不到科目：%s") % (field, name))
                if not usable(accts[g]) or accts[g]["type"] in ("EXPENSE", "INCOME"):
                    raise SystemExit(_("%s 的科目不可用（需為 %s、非佔位、非隱藏的資產或負債）：%s")
                                     % (field, cur, name))
                out.append({"g": g, "n": name})
            return out

        if cfg["pay_accounts"]:
            pay = named("pay_accounts")
        else:
            # 沒有逐一指定時，依科目類型自動挑：類型照設定的順序，同類型照名稱；名稱含排除字樣的跳過。
            # 底下有子科目、自己又從沒記過帳的，是用來分組的科目，也跳過。
            types = cfg.get("pay_account_types") or ["CASH"]
            bad = [t for t in types if t not in PAY_TYPES]
            if bad:
                raise SystemExit(_("pay_account_types 只能填 %s，不能填：%s")
                                 % ("、".join(PAY_TYPES), "、".join(map(str, bad))))
            skip = [w for w in cfg.get("pay_exclude") or [] if w]
            parents = {a["parent"] for a in accts.values()}
            used = {r[0] for r in self.db.execute("SELECT DISTINCT account_guid FROM splits")}
            pay = sorted(({"g": g, "n": a["name"]} for g, a in accts.items()
                          if a["type"] in types and usable(a) and not any(w in a["name"] for w in skip)
                          and not (g in parents and g not in used)),
                         key=lambda x: (types.index(accts[x["g"]]["type"]), x["n"]))
            # 另外指名要列的（例如只想多列一個銀行帳戶，而不是所有 BANK 類科目），接在後面
            have = {x["g"] for x in pay}
            pay += [x for x in named("pay_include") if x["g"] not in have]
        if not pay:
            raise SystemExit(_("沒有可用的付款科目，請在設定檔填 pay_accounts"))
        # 收入類別：記現金收入時選；查帳時也用來認出收入的分錄
        income = sorted(({"g": g, "n": a["name"], "sel": usable(a)} for g, a in accts.items()
                         if a["type"] == "INCOME"), key=lambda x: x["n"])
        default = pay[0]["g"]
        if cfg["default_pay_account"]:
            match = [p["g"] for p in pay if p["n"] == cfg["default_pay_account"]]
            if not match:
                raise SystemExit(_("default_pay_account 不在 pay_accounts 裡"))
            default = match[0]
        # 餘額只給指定的科目（預設是現金類），用來和實體錢包對帳
        if cfg.get("balance_accounts") is None:
            show = {p["g"] for p in pay if accts[p["g"]]["type"] == "CASH"}
        else:
            show = set()
            for name in cfg["balance_accounts"]:
                match = [p["g"] for p in pay if p["n"] == name]
                if not match:
                    raise SystemExit(_("balance_accounts 的科目必須也在 pay_accounts 裡：%s") % name)
                show.add(match[0])
        for p in pay:
            if p["g"] in show:
                p["bal"] = self.balance(p["g"])
        return {"currency": cur, "expense": expense, "income": income, "pay": pay, "default_pay": default}

    def balance(self, account_guid: str):
        """科目到今天為止的餘額（不含未來日期的交易）。"""
        today = datetime.now().date().isoformat()
        total = Fraction(0)
        for num, denom, post in self.db.execute(
                "SELECT s.quantity_num, s.quantity_denom, t.post_date FROM splits s"
                " JOIN transactions t ON t.guid = s.tx_guid WHERE s.account_guid = ?",
                (account_guid,)):
            if _local_date(post) <= today:
                total += Fraction(num, denom or 1)
        return int(total) if total.denominator == 1 else round(float(total), 2)

    # ---- 快照 -----------------------------------------------------------
    def snapshot_chunks(self, base_currency: str, extra=(), income=False, transfer=()) -> dict:
        """key -> (hash, body)。每年一塊，內容是含支出分錄的交易。

        extra 是額外類別科目的 guid；它們的分錄和支出分錄一樣收進快照。
        income 為真時，收入科目的分錄也收。
        transfer 是付款科目的 guid：所有分錄都落在這些科目裡的交易（領錢、存錢、繳卡費）整筆收進來。
        """
        extra = sorted(set(extra))
        pay = sorted(set(transfer) - set(extra))
        types = ("'EXPENSE', 'INCOME'" if income else "'EXPENSE'")
        mixed = set()       # 有分錄落在付款科目以外的交易：不是單純的轉帳，付款那一邊不收
        if pay:
            mixed = {r[0] for r in self.db.execute(
                "SELECT DISTINCT tx_guid FROM splits WHERE account_guid NOT IN (%s)"
                % ",".join("?" * len(pay)), pay)}
        pay_set = set(pay)
        notes = dict(self.db.execute(
            "SELECT obj_guid, string_val FROM slots WHERE name = 'notes'"
            " AND string_val IS NOT NULL AND string_val != ''"))
        rows = self.db.execute(
            "SELECT t.guid, t.post_date, t.description, c.mnemonic,"
            " s.account_guid, s.value_num, s.value_denom, s.memo, a.account_type"
            " FROM splits s JOIN transactions t ON t.guid = s.tx_guid"
            " JOIN accounts a ON a.guid = s.account_guid"
            " LEFT JOIN commodities c ON c.guid = t.currency_guid"
            " WHERE a.account_type IN (%s) OR s.account_guid IN (%s)"
            " ORDER BY t.post_date, t.guid, s.guid" % (types, ",".join("?" * len(extra + pay))), extra + pay)
        by_year = {}
        current, current_guid = None, None
        for guid, post, desc, cur, acct, num, denom, memo, kind in rows:
            if acct in pay_set and kind not in ("EXPENSE", "INCOME") and guid in mixed:
                continue
            if guid != current_guid:
                date = _local_date(post)
                note = MARKER_RE.sub("", notes.get(guid, "")).strip()
                current = [date, desc or "", note, []]
                if cur != base_currency:
                    current.append(cur or "?")
                by_year.setdefault(date[:4] or "0000", []).append(current)
                current_guid = guid
            current[3].append([acct, _amount(num, denom), memo or ""])

        chunks = {}
        for year, txs in by_year.items():
            txs.sort(key=lambda t: t[0])
            body = _dump(txs)
            if len(body.encode()) <= MAX_CHUNK_BYTES:
                parts = {year: body}
            else:
                n = len(body.encode()) // MAX_CHUNK_BYTES + 1
                size = len(txs) // n + 1
                parts = {"%s.%d" % (year, i): _dump(txs[i * size:(i + 1) * size])
                         for i in range(n)}
            for key, part in parts.items():
                chunks[key] = (content_hash(part), part)
        return chunks

    # ---- 入帳後驗證 -----------------------------------------------------
    def find_marker(self, entry_id: str):
        row = self.db.execute(
            "SELECT obj_guid FROM slots WHERE name = 'notes' AND string_val LIKE ?"
            " AND obj_guid IN (SELECT guid FROM transactions)",
            ("%" + marker_for(entry_id) + "%",)).fetchone()
        return row[0] if row else None

    def verify_tx(self, tx_guid: str, entry: dict) -> str:
        """回傳錯誤訊息；空字串代表交易內容與 entry 相符。"""
        rows = self.db.execute(
            "SELECT account_guid, value_num, value_denom FROM splits WHERE tx_guid = ?",
            (tx_guid,)).fetchall()
        if not rows:
            return _("找不到交易 %s") % tx_guid
        got = sorted((a, Fraction(n, d)) for a, n, d in rows)
        want = sorted((acct, Fraction(amount)) for acct, amount, _memo in tx_splits(entry))
        if got != want:
            return _("交易 %s 的分錄與預期不符") % tx_guid
        return ""


def _dump(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def content_hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]
