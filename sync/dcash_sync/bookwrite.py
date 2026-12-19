"""透過 GnuCash 官方 Python bindings 寫入帳本。

這是唯一 import gnucash 的模組，也是唯一會修改帳本的地方。
GnuCash 升級後若 bindings API 有變動，只需要改這個檔案。
"""
from .bookread import marker_for, pay_parts
from .i18n import _


class BookBusy(Exception):
    """帳本被 GnuCash 鎖住或無法開啟。"""


def _open(path: str):
    import gnucash
    uri = "sqlite3://" + path
    backend_error = getattr(gnucash, "GnuCashBackendException", Exception)
    try:
        if hasattr(gnucash, "SessionOpenMode"):          # 4.x 後期與 5.x
            return gnucash.Session(uri, gnucash.SessionOpenMode.SESSION_NORMAL_OPEN)
        return gnucash.Session(uri, is_new=False)        # 較舊的 API
    except backend_error as e:
        raise BookBusy(str(e))


def write_entries(path: str, entries: list, currency: str) -> dict:
    """把 entries 寫成交易，回傳 entry id -> tx guid。

    SQLite 後端在 CommitEdit 時就落盤，所以不呼叫 session.save()：
    save() 會整本重寫，又慢又增加出事的機會。
    """
    import gnucash
    from gnucash import GncNumeric, Split, Transaction

    session = _open(path)
    try:
        book = session.book
        commodity = book.get_table().lookup("CURRENCY", currency)
        if commodity is None:
            raise RuntimeError(_("帳本裡沒有幣別 %s") % currency)
        scu = commodity.get_fraction()
        accounts = {a.GetGUID().to_string(): a
                    for a in book.get_root_account().get_descendants()}

        def add_split(tx, guid, amount, memo):
            split = Split(book)
            split.SetParent(tx)
            split.SetAccount(accounts[guid])
            value = GncNumeric(int(amount) * scu, scu)
            split.SetValue(value)
            split.SetAmount(value)
            if memo:
                split.SetMemo(memo)

        result = {}
        for e in entries:
            paid = pay_parts(e)
            for guid in [acct for acct, _amount in paid] + [s["account"] for s in e["splits"]]:
                if guid not in accounts:
                    raise RuntimeError(_("帳本裡找不到科目 %s") % guid)
            year, month, day = (int(x) for x in e["date"].split("-"))
            tx = Transaction(book)
            tx.BeginEdit()
            tx.SetCurrency(commodity)
            tx.SetDate(day, month, year)
            tx.SetDescription(e["description"])
            tx.SetNotes(("%s %s" % (e.get("note") or "", marker_for(e["id"]))).strip())
            for s in e["splits"]:
                add_split(tx, s["account"], s["amount"], s.get("memo"))
            for acct, amount in paid:
                add_split(tx, acct, -amount, None)
            tx.CommitEdit()
            result[e["id"]] = tx.GetGUID().to_string()
        return result
    finally:
        session.end()
        session.destroy()
