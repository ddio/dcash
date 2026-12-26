"""dcash-sync：同步流程與命令列。"""
import argparse
import datetime as dt
import gzip
import json
import os
import re
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

from . import config
from .api import Api, ApiError
from .bookread import KINDS, BookReader, SchemaError, _dump, content_hash
from .i18n import _

GUID_RE = re.compile(r"^[0-9a-f]{32}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# 送上雲端的原因一律用「代碼」或「代碼:參數」，由網頁依語言顯示；這裡的文字只用在桌機的紀錄與通知
REASONS = {
    "locked": "帳本正被 GnuCash 開啟",
    "journal": "帳本有寫入中的暫存檔",
    "recent": "帳本 %s 秒前才變動，等雲端硬碟同步靜止",
    "conflict": "雲端硬碟出現衝突副本：%s",
    "bad_id": "id 格式不對",
    "bad_date": "日期格式不對",
    "future_date": "日期在未來",
    "too_old": "日期太久以前",
    "bad_desc": "描述不合法",
    "bad_note": "備註不合法",
    "pay_not_allowed": "付款科目不在白名單",
    "bad_splits": "分錄數量不合法",
    "account_not_allowed": "類別科目不可用",
    "bad_kind": "條目種類不合法",
    "bad_transfer": "轉帳只能有一筆正數金額，而且轉出、轉入要是不同科目",
    "bad_amount": "金額必須是非零整數",
    "over_limit": "金額超過上限 %s",
    "bad_memo": "分錄備註不合法",
    "nonpositive_total": "總金額必須大於零",
    "bad_pay_extra": "分開付款的科目或金額不合法",
    "malformed": "資料格式錯誤",
}


def describe(code: str) -> str:
    key, _sep, arg = str(code).partition(":")
    text = _(REASONS.get(key, str(code)))
    return text % arg if "%s" in text else text


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


# ---- 寫入前的安全檢查 ---------------------------------------------------
def preflight(cfg: dict, reader: BookReader) -> list:
    """回傳「現在不能寫入」的原因代碼；空清單代表可以寫。"""
    reasons = []
    book = Path(cfg["book"])
    if reader.is_locked():
        reasons.append("locked")
    for suffix in ("-journal", "-wal"):
        if Path(str(book) + suffix).exists():
            reasons.append("journal")
    idle = time.time() - book.stat().st_mtime
    if idle < cfg["quiet_seconds"]:
        reasons.append("recent:%d" % idle)
    conflicts = [p.name for p in book.parent.iterdir()
                 if "conflict" in p.name.lower() and book.stem.lower() in p.name.lower()]
    if conflicts:
        reasons.append("conflict:%s" % ", ".join(conflicts[:3]))
    return reasons


def validate_entry(e: dict, meta: dict, cfg: dict) -> str:
    """雲端資料不可信，入帳前在桌機端再驗一次。回傳原因代碼或空字串。"""
    try:
        if not re.match(r"^[0-9a-f-]{36}$", str(e.get("id", ""))):
            return "bad_id"
        if not DATE_RE.match(str(e.get("date", ""))):
            return "bad_date"
        date = dt.date.fromisoformat(e["date"])
        today = dt.date.today()
        if date > today + dt.timedelta(days=1):
            return "future_date"
        if (today - date).days > cfg["max_entry_age_days"]:
            return "too_old"
        desc = e.get("description")
        if not isinstance(desc, str) or not desc.strip() or len(desc) > 200:
            return "bad_desc"
        if not isinstance(e.get("note", ""), str) or len(e.get("note", "")) > 500:
            return "bad_note"
        pay_ok = {p["g"] for p in meta["pay"]}
        if e.get("pay_account") not in pay_ok:
            return "pay_not_allowed"
        kind = e.get("kind") or "expense"
        if kind not in KINDS:
            return "bad_kind"
        if kind == "transfer":        # 領錢、存錢：從 pay_account 轉到另一個付款科目
            allowed = pay_ok - {e["pay_account"]}
        else:
            allowed = {a["g"] for a in meta.get(kind) or [] if a["sel"]}
        splits = e.get("splits")
        if not isinstance(splits, list) or not 1 <= len(splits) <= 30:
            return "bad_splits"
        total = 0
        for s in splits:
            if s.get("account") not in allowed:
                return "account_not_allowed"
            amount = s.get("amount")
            if isinstance(amount, bool) or not isinstance(amount, int) or amount == 0:
                return "bad_amount"
            if abs(amount) > cfg["max_amount"]:
                return "over_limit:%d" % cfg["max_amount"]
            if not isinstance(s.get("memo", ""), str) or len(s.get("memo", "")) > 200:
                return "bad_memo"
            total += amount
        if total <= 0:
            return "nonpositive_total"
        if kind == "transfer" and (len(splits) != 1 or e.get("pay_extra")):
            return "bad_transfer"
        # 分開付款：其他付款來源各付多少；每個科目只能出現一次，而且要留一部分給 pay_account
        extra = e.get("pay_extra") or []
        if not isinstance(extra, list) or len(extra) > 5:
            return "bad_pay_extra"
        seen, paid = {e["pay_account"]}, 0
        for p in extra:
            if p.get("account") not in pay_ok:
                return "pay_not_allowed"
            amount = p.get("amount")
            if (p["account"] in seen or isinstance(amount, bool)
                    or not isinstance(amount, int) or amount <= 0):
                return "bad_pay_extra"
            seen.add(p["account"])
            paid += amount
        if paid >= total:
            return "bad_pay_extra"
    except (TypeError, ValueError, AttributeError):
        return "malformed"
    return ""


def backup(cfg: dict) -> str:
    out_dir = Path(cfg["backup_dir"])
    out_dir.mkdir(parents=True, exist_ok=True)
    book = Path(cfg["book"])
    target = out_dir / ("%s.%s.gz" % (book.name, time.strftime("%Y%m%d-%H%M%S")))
    with open(book, "rb") as src, gzip.open(target, "wb", compresslevel=6) as dst:
        shutil.copyfileobj(src, dst, 1 << 20)
    old = sorted(out_dir.glob(book.name + ".*.gz"))[:-cfg["backup_keep"]]
    for p in old:
        p.unlink()
    return str(target)


# ---- 結構自我檢測 -------------------------------------------------------
def extra_guids(meta: dict) -> list:
    return [a["g"] for a in meta["expense"] if a.get("x")]


def snapshot(reader, cfg: dict, meta: dict) -> dict:
    """依設定的 snapshot_kinds 產生快照：支出一定有，收入和轉帳可以關掉。"""
    kinds = cfg.get("snapshot_kinds")
    kinds = ["income", "transfer"] if kinds is None else kinds
    bad = [k for k in kinds if k not in ("income", "transfer")]
    if bad:
        raise SystemExit(_("snapshot_kinds 只能填 income、transfer，不能填：%s") % "、".join(map(str, bad)))
    return reader.snapshot_chunks(cfg["currency"], extra_guids(meta), income="income" in kinds,
                                  transfer=[p["g"] for p in meta["pay"]] if "transfer" in kinds else ())


def selftest(cfg: dict, meta: dict) -> None:
    """在帳本副本上實際寫一筆再讀回來，確認這版 GnuCash 與本程式的假設相容。"""
    from .bookwrite import write_entries
    with tempfile.TemporaryDirectory(prefix="dcash-selftest-") as tmp:
        copy = os.path.join(tmp, "book.gnucash")
        shutil.copyfile(cfg["book"], copy)
        con = sqlite3.connect(copy)
        con.execute("DELETE FROM gnclock")
        con.commit()
        con.close()
        account = next(a["g"] for a in meta["expense"] if a["sel"])
        entry = {"id": str(uuid.uuid4()), "date": dt.date.today().isoformat(),
                 "description": "dcash selftest", "note": "",
                 "pay_account": meta["default_pay"],
                 "splits": [{"account": account, "amount": 123, "memo": "a"},
                            {"account": account, "amount": 45, "memo": "b"}]}
        written = write_entries(copy, [entry], cfg["currency"])
        check = BookReader(copy)
        try:
            check.check_schema()
            if check.is_locked():
                raise SchemaError(_("自我檢測：寫入後鎖沒有釋放"))
            tx = check.find_marker(entry["id"])
            if tx != written[entry["id"]]:
                raise SchemaError(_("自我檢測：寫入的交易讀不回來"))
            err = check.verify_tx(tx, entry)
            if err:
                raise SchemaError(_("自我檢測：") + err)
            found = any(t[1] == "dcash selftest" and len(t[3]) == 2
                        for _hash, body in snapshot(check, cfg, meta).values()
                        for t in json.loads(body))
            if not found:
                raise SchemaError(_("自我檢測：快照裡找不到剛寫入的交易"))
        finally:
            check.close()


def ensure_schema_accepted(cfg, reader, meta, state) -> None:
    sig = reader.schema_signature()
    if sig in state.get("accepted_schemas", []):
        return
    log(_("遇到沒驗證過的帳本結構 %s，先在副本上自我檢測") % sig)
    selftest(cfg, meta)
    state.setdefault("accepted_schemas", []).append(sig)
    log(_("自我檢測通過"))


# ---- 狀態與通知 ---------------------------------------------------------
def load_state() -> dict:
    p = config.state_dir() / "state.json"
    try:
        return json.loads(p.read_text())
    except (OSError, ValueError):
        return {}


def save_state(state: dict) -> None:
    p = config.state_dir() / "state.json"
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1))
    tmp.replace(p)


def announce(cfg, text: str) -> None:
    """進度通知：開 GnuCash 前在入帳時，讓使用者知道為什麼要等。"""
    log(text)
    if cfg["notify"] and shutil.which("notify-send"):
        subprocess.run(["notify-send", "-u", "normal", _("dcash 同步"), text], check=False)


def notify(cfg, state, key: str, text: str) -> None:
    """同一個狀況一天只提醒一次。"""
    today = dt.date.today().isoformat()
    if state.get("last_notice") == [key, today]:
        return
    state["last_notice"] = [key, today]
    log(_("提醒：") + text)
    if cfg["notify"] and shutil.which("notify-send"):
        subprocess.run(["notify-send", "-u", "normal", _("dcash 同步"), text], check=False)


# ---- 主流程 -------------------------------------------------------------
def upload_snapshot(api: Api, reader: BookReader, meta: dict, cfg: dict, remote: dict) -> int:
    changed = 0
    meta_hash = content_hash(_dump(meta))
    if remote.get("meta_hash") != meta_hash:
        api.put_meta(meta_hash, meta)
        changed += 1
    chunks = snapshot(reader, cfg, meta)
    have = remote.get("chunks", {})
    for key, (digest, body) in sorted(chunks.items()):
        if have.get(key) != digest:
            api.put_chunk(key, digest, body)
            changed += 1
    for key in have:
        if key not in chunks:
            api.delete_chunk(key)
            changed += 1
    return changed


def run(cfg: dict, write: bool = True) -> int:
    state = load_state()
    api = Api(cfg)
    report = {"at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
              "host": socket.gethostname(), "ok": True, "wrote": 0, "rejected": 0,
              "skipped": [], "error": None}
    reader = BookReader(cfg["book"])
    try:
        reader.check_schema()
        meta = reader.build_meta(cfg)
        remote = api.manifest()
        pending = remote.get("pending", 0)

        if write and pending:
            reasons = preflight(cfg, reader)
            if reasons:
                report["skipped"] = reasons
                texts = [describe(r) for r in reasons]
                log(_("有 %d 筆待入帳，但現在不能寫入：%s") % (pending, "；".join(texts)))
                notify(cfg, state, "skip:" + reasons[0].partition(":")[0],
                       _("%d 筆隨手記尚未入帳：%s") % (pending, texts[0]))
            else:
                ensure_schema_accepted(cfg, reader, meta, state)
                reader.close()
                results = write_pending(cfg, api, meta, report)
                reader = BookReader(cfg["book"])
                changed = upload_snapshot(api, reader, meta, cfg, remote)
                log(_("快照更新 %d 塊") % changed)
                api.ack(results)       # 快照先上、再標記已入帳，網頁端才不會漏看
                state.pop("last_notice", None)
                api.status(report)
                save_state(state)
                return 0

        changed = upload_snapshot(api, reader, meta, cfg, remote)
        log(_("快照更新 %d 塊，待入帳 %d 筆") % (changed, pending))
        if not pending:
            state.pop("last_notice", None)
        api.status(report)
    except (ApiError, SchemaError) as e:
        return fail(cfg, state, api, report, str(e))
    except Exception as e:      # 任何意外都要回報，不能靜靜失敗
        return fail(cfg, state, api, report, "%s: %s" % (type(e).__name__, e))
    finally:
        reader.close()
        save_state(state)
    return 0


def write_pending(cfg, api, meta, report) -> list:
    from .bookwrite import BookBusy, write_entries
    entries = api.claim()[:cfg["max_entries_per_run"]]
    results, todo = [], []
    check = BookReader(cfg["book"])
    try:
        for e in entries:
            err = validate_entry(e, meta, cfg)
            if err:
                results.append({"id": e.get("id"), "ok": False, "error": err})
                continue
            done = check.find_marker(e["id"])     # 上次寫了但沒來得及回報
            if done:
                results.append({"id": e["id"], "ok": True, "tx_guid": done})
            else:
                todo.append(e)
    finally:
        check.close()

    if todo:
        announce(cfg, _("正在把 %d 筆隨手記寫入帳本，約需半分鐘…") % len(todo))
        log(_("備份帳本 → %s") % backup(cfg))
        try:
            written = write_entries(cfg["book"], todo, cfg["currency"])
        except BookBusy as e:
            raise ApiError(_("帳本無法開啟（可能剛被 GnuCash 開啟）：%s") % e)
        check = BookReader(cfg["book"])
        try:
            for e in todo:
                tx = written.get(e["id"])
                err = check.verify_tx(tx, e) if tx else _("沒有寫入")
                if err:
                    raise SchemaError(_("入帳後驗證失敗：%s（帳本已備份，請檢查）") % err)
                results.append({"id": e["id"], "ok": True, "tx_guid": tx})
        finally:
            check.close()
    report["wrote"] = len(todo)
    report["rejected"] = sum(1 for r in results if not r["ok"])
    if todo or report["rejected"]:
        announce(cfg, _("已入帳 %d 筆，退回 %d 筆") % (report["wrote"], report["rejected"]))
    return results


def fail(cfg, state, api, report, message: str) -> int:
    log(_("錯誤：") + message)
    report.update(ok=False, error=message[:500])
    try:
        api.status(report)
    except ApiError:
        pass
    notify(cfg, state, "error:" + message[:60], _("同步失敗：") + message[:200])
    return 1


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="dcash-sync", description=__doc__)
    ap.add_argument("--config", help=_("設定檔路徑（預設 ~/.config/dcash/config.json）"))
    ap.add_argument("--http-timeout", type=int, help=_("API 請求逾時秒數"))
    sub = ap.add_subparsers(dest="cmd")
    run_p = sub.add_parser("run", help=_("入帳並更新快照（預設）"))
    run_p.add_argument("--no-quiet", action="store_true",
                       help=_("不等帳本檔案靜止（剛關掉本機的 GnuCash 時使用）"))
    sub.add_parser("snapshot", help=_("只更新快照，不寫帳本"))
    sub.add_parser("selftest", help=_("在帳本副本上驗證讀寫相容性"))
    sub.add_parser("accounts", help=_("列出可填進 pay_accounts 的科目"))
    sub.add_parser("check", help=_("顯示現在能不能寫入帳本"))
    args = ap.parse_args(argv)
    cfg = config.load(args.config)
    cmd = args.cmd or "run"
    if args.http_timeout:
        cfg["http_timeout"] = args.http_timeout
    if getattr(args, "no_quiet", False):
        cfg["quiet_seconds"] = 0

    if cmd in ("run", "snapshot"):
        # 同一時間只跑一個同步：關掉 GnuCash 後馬上再開，「關閉後」和「開啟前」會撞在一起。
        # 後到的等前一個做完；程序結束時作業系統會自動釋放鎖。
        import fcntl
        config.state_dir().mkdir(parents=True, exist_ok=True)
        with open(config.state_dir() / "sync.lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return run(cfg, write=(cmd == "run"))

    reader = BookReader(cfg["book"])
    try:
        reader.check_schema()
        if cmd == "accounts":
            for a in sorted(reader.accounts().values(), key=lambda a: a["name"]):
                if (a["currency"] == cfg["currency"] and not a["placeholder"]
                        and not a["hidden"] and a["type"] not in ("EXPENSE", "INCOME", "EQUITY")):
                    print("%-10s %s" % (a["type"], a["name"]))
        elif cmd == "check":
            reasons = preflight(cfg, reader)
            print(_("結構簽章："), reader.schema_signature())
            print(_("可以寫入") if not reasons else _("不能寫入：") + "；".join(map(describe, reasons)))
        elif cmd == "selftest":
            selftest(cfg, reader.build_meta(cfg))
            print(_("自我檢測通過："), reader.schema_signature())
    finally:
        reader.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
