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
# (描述, [(科目, 最低, 最高, [品項備註的選項])], 每月大約幾次)
TEMPLATES = {
    "zh": [
        ("巷口早餐店", [("breakfast", 45, 95, ["蛋餅、豆漿", "蘿蔔糕、紅茶", "飯糰"])], 7),
        ("麵包店", [("breakfast", 60, 140, ["吐司", "可頌 x2", "菠蘿麵包"])], 2),
        ("自助餐", [("lunch", 85, 140, [""])], 5),
        ("拉麵店", [("lunch", 220, 320, ["豚骨拉麵", "沾麵"])], 1.5),
        ("水餃店", [("lunch", 70, 120, ["水餃 12 顆", "酸辣湯"])], 2),
        ("街角咖啡", [("coffee", 60, 150, ["拿鐵", "美式", "手沖"])], 3),
        ("咖啡豆", [("coffee", 380, 520, ["半磅"])], 0.4),
        ("傳統市場", [("groceries", 180, 520, ["青菜、雞蛋", "豬肉、豆腐", "水果"])], 3),
        ("雜貨店", [("household", 40, 160, ["垃圾袋", "菜瓜布", "電池"])], 0.7),
        ("超市", [("groceries", 150, 480, ["牛奶、吐司", "雞胸肉、青菜", "米 2kg"])], 2.5),
        ("藥妝店", [("household", 90, 360, ["洗髮精", "牙膏 x2", "衛生紙"])], 1),
        ("公車儲值", [("transport", 200, 500, [""])], 0.8),
        ("計程車", [("transport", 150, 320, ["去車站", "回家"])], 0.5),
        ("腳踏車行", [("transport", 100, 600, ["補胎", "換煞車皮"])], 0.2),
        ("五金行", [("household", 60, 450, ["燈泡", "延長線", "螺絲起子"])], 0.6),
        ("夜市", [("fun", 120, 400, ["雞排、珍奶", "套圈圈"])], 1.2),
        ("書店", [("fun", 220, 480, ["小說", "雜誌", "筆記本"])], 0.5),
        ("電影院", [("fun", 280, 340, ["電影票"])], 0.4),
        ("藥局", [("health", 80, 380, ["感冒藥", "OK 繃", "維他命"])], 0.4),
        ("診所", [("health", 150, 250, ["掛號費"])], 0.3),
    ],
    "en": [
        ("Corner breakfast shop", [("breakfast", 45, 95, ["egg crepe, soy milk", "turnip cake, tea", "rice ball"])], 7),
        ("Bakery", [("breakfast", 60, 140, ["toast loaf", "croissant x2", "melon bun"])], 2),
        ("Lunch buffet", [("lunch", 85, 140, [""])], 5),
        ("Ramen shop", [("lunch", 220, 320, ["tonkotsu ramen", "dipping noodles"])], 1.5),
        ("Dumpling house", [("lunch", 70, 120, ["12 dumplings", "hot and sour soup"])], 2),
        ("Street coffee stand", [("coffee", 60, 150, ["latte", "americano", "pour-over"])], 3),
        ("Coffee beans", [("coffee", 380, 520, ["half pound"])], 0.4),
        ("Farmers market", [("groceries", 180, 520, ["greens, eggs", "pork, tofu", "fruit"])], 3),
        ("General store", [("household", 40, 160, ["bin bags", "sponges", "batteries"])], 0.7),
        ("Supermarket", [("groceries", 150, 480, ["milk, bread", "chicken, greens", "rice 2kg"])], 2.5),
        ("Drugstore", [("household", 90, 360, ["shampoo", "toothpaste x2", "tissue"])], 1),
        ("Bus card top-up", [("transport", 200, 500, [""])], 0.8),
        ("Taxi", [("transport", 150, 320, ["to the station", "ride home"])], 0.5),
        ("Bike shop", [("transport", 100, 600, ["flat tyre", "brake pads"])], 0.2),
        ("Hardware store", [("household", 60, 450, ["light bulb", "extension cord", "screwdriver"])], 0.6),
        ("Night market", [("fun", 120, 400, ["fried chicken, bubble tea", "ring toss"])], 1.2),
        ("Bookshop", [("fun", 220, 480, ["novel", "magazine", "notebook"])], 0.5),
        ("Cinema", [("fun", 280, 340, ["movie ticket"])], 0.4),
        ("Pharmacy", [("health", 80, 380, ["cold medicine", "plasters", "vitamins"])], 0.4),
        ("Clinic", [("health", 150, 250, ["registration fee"])], 0.3),
    ],
}
# 一次買很多樣的採購：同一科目多個細目，用來示範查帳的細目收合
HAULS = {
    "zh": ("家具店採購", "household", [("磁吸式調味料架", 299), ("深盤 x2", 398), ("湯杯 x2", 358), ("鍋蓋置架", 399),
                                   ("收納盒 x3", 447), ("抱枕套", 249), ("砧板", 329), ("掛勾 x4", 196)],
           ("groceries", "餅乾", 120)),
    "en": ("Furniture store haul", "household", [("magnetic spice rack", 299), ("deep plates x2", 398), ("soup cups x2", 358),
                                                 ("pot lid holder", 399), ("storage boxes x3", 447), ("cushion cover", 249),
                                                 ("cutting board", 329), ("hooks x4", 196)],
           ("groceries", "biscuits", 120)),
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
    def record(day, desc, splits):
        nonlocal total
        total += sum(s["amount"] for s in splits)
        entries.append({"id": str(uuid.UUID(int=rng.getrandbits(128), version=4)),
                        "date": day.isoformat(), "description": desc, "note": "",
                        "pay_account": guid["wallet"], "splits": splits})

    haul_desc, haul_key, haul_pool, (extra_key, extra_memo, extra_amount) = HAULS[lang]
    while day < today:
        for desc, parts, per_month in TEMPLATES[lang]:
            if rng.random() < per_month / 30:
                record(day, desc, [{"account": guid[k], "amount": rng.randrange(lo, hi + 1, 5), "memo": rng.choice(memos)}
                                   for k, lo, hi, memos in parts])
        # 大約每四個月一次，另外固定在六天前放一筆，讓它出現在最近的紀錄裡
        if rng.random() < 0.25 / 30 or day == today - dt.timedelta(days=6):
            splits = [{"account": guid[haul_key], "amount": price, "memo": memo}
                      for memo, price in rng.sample(haul_pool, rng.randint(4, 6))]
            splits.append({"account": guid[extra_key], "amount": extra_amount, "memo": extra_memo})
            record(day, haul_desc, splits)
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
