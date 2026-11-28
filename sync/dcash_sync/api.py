"""呼叫 Worker 的同步端點。只用標準函式庫。"""
import json
import urllib.error
import urllib.request
from urllib.parse import quote, urlparse

from .i18n import _


class ApiError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None      # 被導去 Access 登入頁代表 service token 沒過，不要跟過去


class Api:
    def __init__(self, cfg: dict):
        self.base = cfg["api_base"]
        host = urlparse(self.base).hostname
        self.headers = {"content-type": "application/json", "user-agent": "dcash-sync"}
        if host in ("127.0.0.1", "localhost"):
            self.headers["x-dev-role"] = "sync"
        else:
            if not self.base.startswith("https://"):
                raise SystemExit(_("api_base 必須是 https"))
            if not (cfg["access_client_id"] and cfg["access_client_secret"]):
                raise SystemExit(_("設定檔缺少 access_client_id / access_client_secret"))
            self.headers["CF-Access-Client-Id"] = cfg["access_client_id"]
            self.headers["CF-Access-Client-Secret"] = cfg["access_client_secret"]
        self.timeout = cfg.get("http_timeout", 30)
        self.opener = urllib.request.build_opener(_NoRedirect)

    def call(self, method: str, path: str, body=None):
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers=self.headers)
        try:
            with self.opener.open(req, timeout=self.timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            if e.code in (301, 302, 303, 307, 401, 403):
                raise ApiError(_("認證失敗（HTTP %d），請檢查 service token 與 Access 政策：%s")
                               % (e.code, detail))
            raise ApiError(_("%s %s 失敗：HTTP %d %s") % (method, path, e.code, detail))
        except urllib.error.URLError as e:
            raise ApiError(_("連不上 %s：%s") % (self.base, e.reason))
        try:
            return json.loads(raw)
        except ValueError:
            raise ApiError(_("%s %s 回傳的不是 JSON（可能被導到登入頁）") % (method, path))

    def manifest(self):
        return self.call("GET", "/sync/manifest")

    def put_chunk(self, key, digest, body):
        return self.call("PUT", "/sync/chunk/" + quote(key), {"hash": digest, "body": body})

    def delete_chunk(self, key):
        return self.call("DELETE", "/sync/chunk/" + quote(key))

    def put_meta(self, digest, meta):
        return self.call("PUT", "/sync/meta", {"hash": digest, "meta": meta})

    def claim(self):
        return self.call("POST", "/sync/claim", {})["entries"]

    def ack(self, results):
        return self.call("POST", "/sync/ack", {"results": results})

    def status(self, report):
        return self.call("POST", "/sync/status", report)
