import json
import os
from pathlib import Path

from .i18n import _, set_lang

DEFAULTS = {
    "book": None,                 # GnuCash SQLite 帳本的絕對路徑
    "api_base": None,             # 例如 https://dcash.<子網域>.workers.dev
    "access_client_id": "",       # Cloudflare Access service token
    "access_client_secret": "",
    "currency": "TWD",
    "pay_accounts": [],           # 可當付款來源的科目全名；留空 = 依下面兩項自動挑
    "pay_account_types": ["CASH"],  # 自動挑的科目類型，例如加上 CREDIT 就會列出信用卡
    "pay_exclude": [],            # 自動挑時，全名含有這些字樣的科目跳過（例如已停用的卡）
    "pay_include": [],            # 自動挑之外，另外要列出的科目全名（例如常用來轉帳的那個銀行帳戶）
    "default_pay_account": None,  # 科目全名；留空 = pay_accounts 的第一個
    "extra_accounts": [],          # 支出以外、也要能選成類別的科目全名（例如代墊款的應收帳款）
    "snapshot_kinds": ["income", "transfer"],  # 支出以外，也放進快照供查帳的交易：income 收入、transfer 付款科目之間的轉帳
    "balance_accounts": None,     # 要在網頁顯示餘額的科目全名；None = 付款科目中的 CASH 類
    "quiet_seconds": 120,         # 帳本檔案多久沒變動才視為同步軟體已靜止
    "max_amount": 200000,         # 單一分錄金額上限，超過就拒收
    "max_entries_per_run": 200,
    "max_entry_age_days": 400,
    "backup_dir": None,           # 預設 ~/.local/share/dcash/backups
    "backup_keep": 10,
    "notify": True,
    "http_timeout": 30,           # 每個 API 請求的逾時秒數
    "lang": "auto",               # 桌機訊息的語言：auto（跟著作業系統）、zh、en
}


def config_path() -> Path:
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    return Path(os.environ.get("DCASH_CONFIG") or Path(base) / "dcash" / "config.json")


def state_dir() -> Path:
    base = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
    p = Path(base) / "dcash"
    p.mkdir(parents=True, exist_ok=True)
    return p


def load(path=None) -> dict:
    p = Path(path) if path else config_path()
    if not p.exists():
        raise SystemExit(_("找不到設定檔 %s，請參考 sync/config.example.json 建立") % p)
    cfg = dict(DEFAULTS)
    data = json.loads(p.read_text(encoding="utf-8"))
    unknown = set(data) - set(DEFAULTS)
    if unknown:
        raise SystemExit(_("設定檔有不認得的欄位：%s") % sorted(unknown))
    cfg.update(data)
    if cfg["lang"] not in ("auto", "zh", "en"):
        raise SystemExit(_("設定檔的 lang 必須是 auto、zh 或 en"))
    set_lang(cfg["lang"])
    for key in ("book", "api_base"):
        if not cfg[key]:
            raise SystemExit(_("設定檔缺少 %s") % key)
    cfg["book"] = os.path.abspath(os.path.expanduser(cfg["book"]))
    cfg["api_base"] = cfg["api_base"].rstrip("/")
    if not cfg["backup_dir"]:
        base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
        cfg["backup_dir"] = str(Path(base) / "dcash" / "backups")
    return cfg
