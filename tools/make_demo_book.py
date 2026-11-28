#!/usr/bin/python3
"""建一本虛構的示範帳本，用來拍截圖或試用，不含任何真實資料。

用法：/usr/bin/python3 tools/make_demo_book.py <輸出路徑> [zh|en]
"""
import datetime as dt
import os
import random
import sys
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "sync"))

NAMES = {
    "zh": {"assets": "資產", "wallet": "錢包現金", "equity": "權益", "opening": "期初餘額",
           "expenses": "支出", "food": "飲食", "breakfast": "早餐", "lunch": "午餐", "coffee": "咖啡",
           "groceries": "食材", "transport": "交通", "household": "日用品", "fun": "娛樂", "health": "醫療"},
    "en": {"assets": "Assets", "wallet": "Wallet", "equity": "Equity", "opening": "Opening balance",
           "expenses": "Expenses", "food": "Food", "breakfast": "Breakfast", "lunch": "Lunch", "coffee": "Coffee",
           "groceries": "Groceries", "transport": "Transport", "household": "Household", "fun": "Fun",
           "health": "Health"},
}
# (描述, [(科目, 最低, 最高, 品項備註)], 每月大約幾次)
TEMPLATES = {
    "zh": [
        ("巷口早餐店", [("breakfast", 45, 95, "蛋餅、豆漿")], 9),
        ("自助餐", [("lunch", 85, 140, "")], 8),
        ("街角咖啡", [("coffee", 60, 150, "拿鐵")], 5),
        ("咖啡豆", [("coffee", 380, 520, "半磅")], 0.4),
        ("傳統市場", [("groceries", 180, 520, "青菜、雞蛋"), ("household", 40, 120, "垃圾袋")], 3),
        ("公車儲值", [("transport", 200, 500, "")], 0.8),
        ("計程車", [("transport", 150, 320, "")], 0.5),
        ("五金行", [("household", 60, 450, "燈泡")], 0.6),
        ("夜市", [("fun", 120, 400, "")], 1.2),
        ("藥局", [("health", 80, 380, "")], 0.4),
    ],
    "en": [
        ("Corner breakfast shop", [("breakfast", 45, 95, "egg crepe, soy milk")], 9),
        ("Lunch buffet", [("lunch", 85, 140, "")], 8),
        ("Street coffee stand", [("coffee", 60, 150, "latte")], 5),
        ("Coffee beans", [("coffee", 380, 520, "half pound")], 0.4),
        ("Farmers market", [("groceries", 180, 520, "greens, eggs"), ("household", 40, 120, "bin bags")], 3),
        ("Bus card top-up", [("transport", 200, 500, "")], 0.8),
        ("Taxi", [("transport", 150, 320, "")], 0.5),
        ("Hardware store", [("household", 60, 450, "light bulb")], 0.6),
        ("Night market", [("fun", 120, 400, "")], 1.2),
        ("Pharmacy", [("health", 80, 380, "")], 0.4),
    ],
}


def main():
    path, lang = os.path.abspath(sys.argv[1]), (sys.argv[2] if len(sys.argv) > 2 else "zh")
    import gnucash
    from gnucash import Account, GncNumeric, Session, Split, Transaction
    from dcash_sync.bookwrite import write_entries

    names = NAMES[lang]
    uri = "sqlite3://" + path
    session = Session(uri, gnucash.SessionOpenMode.SESSION_NEW_STORE)
    session.save()
    session.end()
    session.destroy()

    session = Session(uri, gnucash.SessionOpenMode.SESSION_NORMAL_OPEN)
    book = session.book
    twd = book.get_table().lookup("CURRENCY", "TWD")
    guid = {}

    def add(parent, key, kind, placeholder=False):
        acct = Account(book)
        acct.BeginEdit()
        acct.SetName(names[key])
        acct.SetType(kind)
        acct.SetCommodity(twd)
        acct.SetPlaceholder(placeholder)
        parent.append_child(acct)
        acct.CommitEdit()
        guid[key] = acct.GetGUID().to_string()
        return acct

    root = book.get_root_account()
    assets = add(root, "assets", gnucash.ACCT_TYPE_ASSET, True)
    wallet = add(assets, "wallet", gnucash.ACCT_TYPE_CASH)
    equity = add(root, "equity", gnucash.ACCT_TYPE_EQUITY, True)
    opening = add(equity, "opening", gnucash.ACCT_TYPE_EQUITY)
    expenses = add(root, "expenses", gnucash.ACCT_TYPE_EXPENSE, True)
    food = add(expenses, "food", gnucash.ACCT_TYPE_EXPENSE, True)
    for key in ("breakfast", "lunch", "coffee", "groceries"):
        add(food, key, gnucash.ACCT_TYPE_EXPENSE)
    for key in ("transport", "household", "fun", "health"):
        add(expenses, key, gnucash.ACCT_TYPE_EXPENSE)

    rng = random.Random(42)
    today = dt.date.today()
    start = dt.date(today.year - 2, 1, 1)
    entries, total = [], 0
    day = start
    while day < today:
        for desc, parts, per_month in TEMPLATES[lang]:
            if rng.random() < per_month / 30:
                splits = [{"account": guid[k], "amount": rng.randrange(lo, hi + 1, 5), "memo": memo}
                          for k, lo, hi, memo in parts]
                total += sum(s["amount"] for s in splits)
                entries.append({"id": str(uuid.UUID(int=rng.getrandbits(128), version=4)),
                                "date": day.isoformat(), "description": desc, "note": "",
                                "pay_account": guid["wallet"], "splits": splits})
        day += dt.timedelta(days=1)

    tx = Transaction(book)
    tx.BeginEdit()
    tx.SetCurrency(twd)
    tx.SetDate(start.day, start.month, start.year)
    tx.SetDescription(names["opening"])
    for acct, amount in ((wallet, total + 1840), (opening, -(total + 1840))):
        split = Split(book)
        split.SetParent(tx)
        split.SetAccount(acct)
        split.SetValue(GncNumeric(amount * 100, 100))
        split.SetAmount(GncNumeric(amount * 100, 100))
    tx.CommitEdit()
    session.end()
    session.destroy()

    write_entries(path, entries, "TWD")
    print("%s: %d transactions" % (path, len(entries) + 1))


if __name__ == "__main__":
    main()
