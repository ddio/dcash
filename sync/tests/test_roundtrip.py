"""用 bindings 建一本全新的 SQLite 帳本，驗證讀取、入帳、驗證與快照。

執行：cd sync && /usr/bin/python3 -m unittest discover tests
（需要系統的 python3-gnucash，所以用系統 python）
"""
import datetime as dt
import json
import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from dcash_sync import main as sync_main          # noqa: E402
from dcash_sync.bookread import BookReader, marker_for  # noqa: E402
from dcash_sync.bookwrite import BookBusy, write_entries    # noqa: E402

CFG = {"currency": "TWD", "pay_accounts": [], "default_pay_account": None,
       "balance_accounts": None, "max_amount": 200000, "max_entry_age_days": 400}


def _add_accounts(book):
    import gnucash
    from gnucash import Account
    twd = book.get_table().lookup("CURRENCY", "TWD")

    def add(parent, name, kind, placeholder=False):
        acct = Account(book)
        acct.BeginEdit()
        acct.SetName(name)
        acct.SetType(kind)
        acct.SetCommodity(twd)
        acct.SetPlaceholder(placeholder)
        parent.append_child(acct)
        acct.CommitEdit()
        return acct

    root = book.get_root_account()
    assets = add(root, "資產", gnucash.ACCT_TYPE_ASSET, placeholder=True)
    add(assets, "錢包", gnucash.ACCT_TYPE_CASH)
    add(assets, "代墊款", gnucash.ACCT_TYPE_ASSET)
    cards = add(root, "負債", gnucash.ACCT_TYPE_CREDIT)        # 分組用，但沒設成佔位
    add(cards, "常用卡", gnucash.ACCT_TYPE_CREDIT)
    add(cards, "[停用] 舊卡", gnucash.ACCT_TYPE_CREDIT)
    expense = add(root, "支出", gnucash.ACCT_TYPE_EXPENSE, placeholder=True)
    add(expense, "飲食", gnucash.ACCT_TYPE_EXPENSE)
    add(expense, "交通", gnucash.ACCT_TYPE_EXPENSE)
    add(root, "講師費", gnucash.ACCT_TYPE_INCOME)


def _account_count(path):
    if not os.path.exists(path):
        return 0
    con = sqlite3.connect(path)
    try:
        return con.execute("SELECT COUNT(*) FROM accounts WHERE account_type <> 'ROOT'").fetchone()[0]
    except sqlite3.Error:
        return 0
    finally:
        con.close()


def make_book(path):
    """用 bindings 建一本有 10 個科目的測試帳本。

    建新帳本的寫法在 GnuCash 4.8 與 5.x 不相容，所以兩種都試，以 SQL 讀得到科目為準：
    - 5.x：在新帳本的工作階段裡建好科目，再整本存一次。
    - 4.8：先存空帳本，重新開啟後逐筆 CommitEdit。
    （正式的寫入路徑只對既有帳本做 CommitEdit，兩個版本行為相同。）
    """
    import gnucash
    from gnucash import Session
    uri = "sqlite3://" + path
    modes = gnucash.SessionOpenMode

    def at_once():
        session = Session(uri, modes.SESSION_NEW_STORE)
        try:
            _add_accounts(session.book)
            session.save()
        finally:
            session.end()
            session.destroy()

    def reopen():
        session = Session(uri, modes.SESSION_NEW_STORE)
        session.save()
        session.end()
        session.destroy()
        session = Session(uri, modes.SESSION_NORMAL_OPEN)
        try:
            _add_accounts(session.book)
        finally:
            session.end()
            session.destroy()

    for build in (at_once, reopen):
        if os.path.exists(path):
            os.remove(path)
        try:
            build()
        except gnucash.GnuCashBackendException:
            pass
        if _account_count(path) == 10:
            return
    raise RuntimeError("cannot build a test book with this GnuCash version")


class RoundTrip(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.path = os.path.join(cls.tmp.name, "book.gnucash")
        make_book(cls.path)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def meta(self):
        reader = BookReader(self.path)
        try:
            reader.check_schema()
            return reader.build_meta(CFG)
        finally:
            reader.close()

    def entry(self, meta, entry_id="11111111-2222-4333-8444-555555555555"):
        food, transit = [a["g"] for a in meta["expense"] if a["sel"]][:2]
        return {"id": entry_id, "date": dt.date.today().isoformat(), "description": "早餐",
                "note": "備註", "pay_account": meta["default_pay"],
                "splits": [{"account": food, "amount": 65, "memo": "蛋餅"},
                           {"account": transit, "amount": 30, "memo": ""}]}

    def test_1_meta(self):
        meta = self.meta()
        self.assertEqual([p["n"] for p in meta["pay"]], ["資產:錢包"])
        self.assertEqual(meta["pay"][0]["bal"], 0)
        selectable = sorted(a["n"] for a in meta["expense"] if a["sel"])
        self.assertEqual(selectable, ["支出:交通", "支出:飲食"])      # 佔位科目不可選

    def test_1b_extra_accounts(self):
        """extra_accounts 的科目可以選成類別，分錄也會進快照（test_2 之前執行，帳本還是空的）。"""
        cfg = dict(CFG, extra_accounts=["資產:代墊款"])
        reader = BookReader(self.path)
        try:
            meta = reader.build_meta(cfg)
            extra = [a for a in meta["expense"] if a.get("x")]
            self.assertEqual([(a["n"], a["sel"]) for a in extra], [("資產:代墊款", True)])
            entry = {"id": "99999999-2222-4333-8444-555555555555", "date": dt.date.today().isoformat(),
                     "description": "代買便當", "note": "", "pay_account": meta["default_pay"],
                     "splits": [{"account": extra[0]["g"], "amount": 120, "memo": ""}]}
            self.assertEqual(sync_main.validate_entry(entry, meta, cfg), "")
            self.assertEqual(sync_main.validate_entry(entry, self.meta(), CFG), "account_not_allowed")
            self.assertEqual(reader.snapshot_chunks("TWD", sync_main.extra_guids(meta)), {})
            with self.assertRaises(SystemExit):
                reader.build_meta(dict(CFG, extra_accounts=["支出:飲食"]))     # 支出科目不必也不能列
        finally:
            reader.close()

    def test_1c_pay_account_types(self):
        """pay_account_types 加上 CREDIT 會列出信用卡；pay_exclude 濾掉停用的、分組用的科目不列；餘額仍只給現金。"""
        reader = BookReader(self.path)
        try:
            meta = reader.build_meta(dict(CFG, pay_account_types=["CASH", "CREDIT"], pay_exclude=["[停用]"]))
            self.assertEqual([p["n"] for p in meta["pay"]], ["資產:錢包", "負債:常用卡"])
            self.assertEqual(meta["default_pay"], meta["pay"][0]["g"])
            self.assertEqual(["bal" in p for p in meta["pay"]], [True, False])
            both = reader.build_meta(dict(CFG, pay_account_types=["CREDIT"]))
            self.assertEqual([p["n"] for p in both["pay"]], ["負債:[停用] 舊卡", "負債:常用卡"])
            with self.assertRaises(SystemExit):
                reader.build_meta(dict(CFG, pay_account_types=["EXPENSE"]))
            # pay_include：自動挑的之外再指名幾個，接在後面；已經列出的不重複
            more = reader.build_meta(dict(CFG, pay_include=["資產:代墊款", "資產:錢包"]))
            self.assertEqual([p["n"] for p in more["pay"]], ["資產:錢包", "資產:代墊款"])
            self.assertEqual(more["default_pay"], more["pay"][0]["g"])
            with self.assertRaises(SystemExit):
                reader.build_meta(dict(CFG, pay_include=["支出:飲食"]))
        finally:
            reader.close()

    def test_2_write_and_read_back(self):
        meta = self.meta()
        entry = self.entry(meta)
        self.assertEqual(sync_main.validate_entry(entry, meta, CFG), "")
        written = write_entries(self.path, [entry], "TWD")

        reader = BookReader(self.path)
        try:
            self.assertFalse(reader.is_locked())
            tx = reader.find_marker(entry["id"])
            self.assertEqual(tx, written[entry["id"]])
            self.assertEqual(reader.verify_tx(tx, entry), "")
            self.assertEqual(reader.build_meta(CFG)["pay"][0]["bal"], -95)
            chunks = reader.snapshot_chunks("TWD")
        finally:
            reader.close()
        txs = [t for _, body in chunks.values() for t in json.loads(body)]
        self.assertEqual(len(txs), 1)
        date, desc, note, splits = txs[0]
        self.assertEqual((date, desc, note), (entry["date"], "早餐", "備註"))   # 標記不外流
        self.assertEqual(sorted(s[1] for s in splits), [30, 65])
        self.assertNotIn(marker_for(entry["id"]), json.dumps(txs))

    def test_2b_split_payment(self):
        """一筆支出由兩個來源付：pay_extra 記其他來源各付多少，其餘由 pay_account 付。"""
        cfg = dict(CFG, pay_account_types=["CASH", "CREDIT"], pay_exclude=["[停用]"])
        reader = BookReader(self.path)
        try:
            meta = reader.build_meta(cfg)
            cash_before = meta["pay"][0]["bal"]
        finally:
            reader.close()
        cash, card = [p["g"] for p in meta["pay"]]
        entry = self.entry(meta, "22222222-2222-4333-8444-555555555555")
        entry["splits"] = [{"account": entry["splits"][0]["account"], "amount": 1280, "memo": ""}]
        entry["pay_extra"] = [{"account": card, "amount": 1030}]
        self.assertEqual(sync_main.validate_entry(entry, meta, cfg), "")
        for bad in ([{"account": card, "amount": 1280}],          # 沒留給 pay_account
                    [{"account": card, "amount": 0}],
                    [{"account": card, "amount": 10}, {"account": card, "amount": 10}],
                    [{"account": cash, "amount": 10}]):           # 和 pay_account 重複
            self.assertEqual(sync_main.validate_entry({**entry, "pay_extra": bad}, meta, cfg), "bad_pay_extra")
        self.assertEqual(sync_main.validate_entry(entry, self.meta(), CFG), "pay_not_allowed")

        written = write_entries(self.path, [entry], "TWD")
        reader = BookReader(self.path)
        try:
            tx = written[entry["id"]]
            self.assertEqual(reader.verify_tx(tx, entry), "")
            self.assertNotEqual(reader.verify_tx(tx, {**entry, "pay_extra": []}), "")
            self.assertEqual(reader.balance(cash), cash_before - 250)
            self.assertEqual(reader.balance(card), -1030)
        finally:
            reader.close()

    def test_2c_income_and_transfer(self):
        """收入：收入科目記貸方、錢進付款科目。轉帳：從 pay_account 轉到另一個付款科目。"""
        cfg = dict(CFG, pay_account_types=["CASH", "CREDIT"], pay_exclude=["[停用]"])
        reader = BookReader(self.path)
        try:
            meta = reader.build_meta(cfg)
            before = {p["g"]: reader.balance(p["g"]) for p in meta["pay"]}
        finally:
            reader.close()
        cash, card = [p["g"] for p in meta["pay"]]
        self.assertEqual([a["n"] for a in meta["income"]], ["講師費"])
        fee = meta["income"][0]["g"]
        base = self.entry(meta)
        income = {**base, "id": "33333333-2222-4333-8444-555555555555", "kind": "income", "description": "演講",
                  "splits": [{"account": fee, "amount": 3000, "memo": "領據"}],
                  "pay_extra": [{"account": card, "amount": 1000}]}
        move = {**base, "id": "44444444-2222-4333-8444-555555555555", "kind": "transfer", "description": "領錢",
                "pay_account": card, "splits": [{"account": cash, "amount": 500, "memo": ""}]}
        for entry in (income, move):
            self.assertEqual(sync_main.validate_entry(entry, meta, cfg), "")
        check = lambda e, **change: sync_main.validate_entry({**e, **change}, meta, cfg)   # noqa: E731
        self.assertEqual(check(income, kind="expense"), "account_not_allowed")    # 收入科目不能當支出類別
        self.assertEqual(check(base, kind="income"), "account_not_allowed")
        self.assertEqual(check(base, kind="loan"), "bad_kind")
        self.assertEqual(check(move, pay_account=cash), "account_not_allowed")    # 轉出轉入同一個
        self.assertEqual(check(move, splits=[{"account": fee, "amount": 5, "memo": ""}]), "account_not_allowed")
        self.assertEqual(check(move, splits=move["splits"] * 2), "bad_transfer")
        self.assertEqual(check(move, pay_account=cash, splits=[{"account": card, "amount": 9, "memo": ""}],
                               pay_extra=[{"account": card, "amount": 1}]), "bad_transfer")

        written = write_entries(self.path, [income, move], "TWD")
        reader = BookReader(self.path)
        try:
            for entry in (income, move):
                self.assertEqual(reader.verify_tx(written[entry["id"]], entry), "")
            self.assertNotEqual(reader.verify_tx(written[income["id"]], {**income, "kind": "expense"}), "")
            self.assertEqual(reader.balance(cash), before[cash] + 2000 + 500)
            self.assertEqual(reader.balance(card), before[card] + 1000 - 500)
            self.assertEqual(reader.balance(fee), -3000)
            # 預設只有支出進快照；收入、轉帳要另外指定
            descs = [t[1] for _h, body in reader.snapshot_chunks("TWD").values() for t in json.loads(body)]
            self.assertNotIn("演講", descs)
            self.assertNotIn("領錢", descs)
            self.assertEqual(sync_main.snapshot(reader, dict(cfg, snapshot_kinds=[]), meta), reader.snapshot_chunks("TWD"))
            txs = {t[1]: t[3] for _h, body in sync_main.snapshot(reader, cfg, meta).values() for t in json.loads(body)}
            self.assertEqual(txs["演講"], [[fee, -3000, "領據"]])               # 收入只收收入科目那一邊
            self.assertEqual(sorted(s[:2] for s in txs["領錢"]), sorted([[cash, 500], [card, -500]]))
            for desc, splits in txs.items():                                    # 支出的付款那一邊不收
                if desc not in ("演講", "領錢"):
                    self.assertFalse({s[0] for s in splits} & {cash, card}, desc)
            with self.assertRaises(SystemExit):
                sync_main.snapshot(reader, dict(cfg, snapshot_kinds=["expense"]), meta)
        finally:
            reader.close()

    def test_3_validation_rejects_bad_entries(self):
        meta = self.meta()
        cases = {
            "pay_not_allowed": {"pay_account": "0" * 32},
            "future_date": {"date": (dt.date.today() + dt.timedelta(days=5)).isoformat()},
            "bad_desc": {"description": " "},
        }
        for expected, change in cases.items():
            self.assertEqual(sync_main.validate_entry({**self.entry(meta), **change}, meta, CFG), expected)
        entry = self.entry(meta)
        entry["splits"][0]["account"] = meta["default_pay"]          # 不能記到資產科目
        self.assertEqual(sync_main.validate_entry(entry, meta, CFG), "account_not_allowed")
        entry = self.entry(meta)
        entry["splits"][0]["amount"] = 10 ** 7
        self.assertEqual(sync_main.validate_entry(entry, meta, CFG), "over_limit:200000")
        entry = self.entry(meta)
        entry["splits"] = [{"account": entry["splits"][0]["account"], "amount": -5, "memo": ""}]
        self.assertEqual(sync_main.validate_entry(entry, meta, CFG), "nonpositive_total")

    def test_4_locked_book_is_refused(self):
        import sqlite3
        meta = self.meta()
        db = sqlite3.connect(self.path)
        db.execute("INSERT INTO gnclock VALUES ('other-host', 1)")
        db.commit()
        try:
            reader = BookReader(self.path)
            self.assertTrue(reader.is_locked())
            reader.close()
            with self.assertRaises(BookBusy):
                write_entries(self.path, [self.entry(meta, "99999999-2222-4333-8444-555555555555")], "TWD")
        finally:
            db.execute("DELETE FROM gnclock")
            db.commit()
            db.close()


class Translations(unittest.TestCase):
    def test_every_message_has_english(self):
        import glob
        import re
        from dcash_sync import i18n
        src = os.path.join(os.path.dirname(__file__), "..", "dcash_sync")
        wanted = set(sync_main.REASONS.values())
        for path in glob.glob(os.path.join(src, "*.py")):
            wanted.update(re.findall(r'_\("((?:[^"\\]|\\.)*)"\)', open(path, encoding="utf-8").read()))
        missing = sorted(text for text in wanted if text not in i18n.EN)
        self.assertEqual(missing, [])

    def test_language_selection(self):
        from dcash_sync import i18n
        try:
            i18n.set_lang("en")
            self.assertEqual(sync_main.describe("over_limit:500"), "amount exceeds the limit of 500")
            i18n.set_lang("zh")
            self.assertEqual(sync_main.describe("over_limit:500"), "金額超過上限 500")
        finally:
            i18n.set_lang("auto")


if __name__ == "__main__":
    unittest.main()
