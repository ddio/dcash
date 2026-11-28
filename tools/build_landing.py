#!/usr/bin/python3
"""從 tools/landing.src.html 產生兩個語言各自獨立的介紹頁。

原稿裡 class="zh" 是華語、class="en" 是英語。每一頁只留自己的語言，
各有自己的標題、描述和網址，並用 hreflang 互相指向，搜尋引擎才不會把兩種語言混在一起。

用法：python3 tools/build_landing.py
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = "https://dcash.ddio.io"

PAGES = {
    "zh": {
        "path": "/", "out": "docs/index.html", "assets": "", "html_lang": "zh-Hant", "og_locale": "zh_TW",
        "title": "dcash：GnuCash 的手機隨手記",
        "description": "在外面花的現金，當下用手機記下來；回到電腦打開 GnuCash，它已經在帳本裡了。"
                       "開源、免費，資料放在你自己的 Cloudflare 帳號。",
        "image_alt": "dcash 的手機記帳畫面",
        "other": "en", "other_label": "English",
        "hint": "This page is also available in English",
    },
    "en": {
        "path": "/en/", "out": "docs/en/index.html", "assets": "../", "html_lang": "en", "og_locale": "en_US",
        "title": "dcash — phone entry and search for GnuCash",
        "description": "Record cash spending on your phone and find it in GnuCash the next time you open it. "
                       "Open source and free; your data stays in your own Cloudflare account.",
        "image_alt": "The dcash entry screen on a phone",
        "other": "zh", "other_label": "華語",
        "hint": "這個頁面有華語版",
    },
}


def only(lang: str, html: str) -> str:
    drop = "en" if lang == "zh" else "zh"
    html = re.sub(r'<span class="%s">.*?</span>' % drop, "", html, flags=re.S)
    html = re.sub(r'\s*<img class="%s"[^>]*>' % drop, "", html)
    html = re.sub(r'<span class="%s">(.*?)</span>' % lang, r"\1", html, flags=re.S)
    html = html.replace('<img class="%s" ' % lang, "<img ")
    assert 'class="zh"' not in html and 'class="en"' not in html, "原稿裡有沒處理到的語言標記"
    return html


def head(lang: str, page: dict) -> str:
    url = SITE + page["path"]
    alternates = "".join('<link rel="alternate" hreflang="%s" href="%s%s">\n' % (p["html_lang"], SITE, p["path"])
                         for p in PAGES.values())
    alternates += '<link rel="alternate" hreflang="x-default" href="%s/en/">\n' % SITE
    ld = {
        "@context": "https://schema.org", "@type": "SoftwareApplication", "name": "dcash",
        "description": page["description"], "url": url, "image": SITE + "/img/og.png",
        "applicationCategory": "FinanceApplication", "operatingSystem": "Linux, Android, iOS (web app)",
        "inLanguage": page["html_lang"], "license": "https://opensource.org/licenses/MIT",
        "codeRepository": "https://github.com/ddio/dcash",
        "offers": {"@type": "Offer", "price": "0", "priceCurrency": "USD"},
    }
    other = PAGES[page["other"]]
    return f'''<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{page["title"]}</title>
<meta name="description" content="{page["description"]}">
<meta name="theme-color" content="#1f6f5c">
<link rel="canonical" href="{url}">
{alternates}<meta property="og:type" content="website">
<meta property="og:site_name" content="dcash">
<meta property="og:url" content="{url}">
<meta property="og:title" content="{page["title"]}">
<meta property="og:description" content="{page["description"]}">
<meta property="og:image" content="{SITE}/img/og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{page["image_alt"]}">
<meta property="og:locale" content="{page["og_locale"]}">
<meta property="og:locale:alternate" content="{other["og_locale"]}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="{SITE}/img/og.png">
<link rel="icon" href="{page["assets"]}img/icon.svg" type="image/svg+xml">
<script type="application/ld+json">
{json.dumps(ld, ensure_ascii=False, indent=2)}
</script>
'''


# 使用統計（GoatCounter）：只計造訪人數，不用 cookie。兩個語言的頁面算在同一個站
ANALYTICS = ('<!-- 使用統計（GoatCounter）：造訪人數。不用 cookie。 -->\n'
             '<script data-goatcounter="https://dcash.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>\n')

# 不自動轉址（爬蟲會被帶走），只在訪客的瀏覽器語言和這一頁不同時，提示有另一個語言的版本
HINT_SCRIPT = '''<script>
(function () {
  var pageIsZh = %s, first = (navigator.languages && navigator.languages[0]) || navigator.language || "";
  var hint = document.getElementById("hint");
  if (/^zh\\b/i.test(first) === pageIsZh) return;
  try { if (localStorage.getItem("dcash.langHint") === "x") return; } catch (e) {}
  hint.hidden = false;
  hint.querySelector("button").addEventListener("click", function () {
    hint.hidden = true;
    try { localStorage.setItem("dcash.langHint", "x"); } catch (e) {}
  });
})();
</script>
'''


def build() -> None:
    source = (ROOT / "tools/landing.src.html").read_text(encoding="utf-8")
    source = re.sub(r"\A<!--.*?-->\n", "", source, flags=re.S)
    style, body = source.split("<!--BODY-->")
    for lang, page in PAGES.items():
        other = PAGES[page["other"]]
        html = only(lang, body)
        html = html.replace('src="img/', 'src="%simg/' % page["assets"])
        html = html.replace("{{HOME}}", page["path"])
        html = html.replace("{{LANG_LINK}}", '<a class="lang" href="%s" lang="%s" hreflang="%s">%s</a>'
                            % (other["path"], other["html_lang"], other["html_lang"], page["other_label"]))
        html = html.replace("{{HINT}}", '<div id="hint" hidden><a href="%s" lang="%s">%s →</a>'
                            '<button type="button" aria-label="Dismiss">✕</button></div>'
                            % (other["path"], other["html_lang"], page["hint"]))
        assert "{{" not in html
        out = ROOT / page["out"]
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text('<!doctype html>\n<!-- 由 tools/build_landing.py 產生，請改 tools/landing.src.html -->\n'
                       '<html lang="%s">\n<head>\n%s%s</head>\n<body>%s%s</body>\n</html>\n'
                       % (page["html_lang"], head(lang, page), style, html, HINT_SCRIPT % ("true" if lang == "zh" else "false") + ANALYTICS),
                       encoding="utf-8")
        print("wrote", page["out"])

    urls = "".join('  <url>\n    <loc>%s%s</loc>\n%s  </url>\n' % (
        SITE, p["path"], "".join('    <xhtml:link rel="alternate" hreflang="%s" href="%s%s"/>\n' % (q["html_lang"], SITE, q["path"])
                                 for q in PAGES.values())) for p in PAGES.values())
    (ROOT / "docs/sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"'
        ' xmlns:xhtml="http://www.w3.org/1999/xhtml">\n%s</urlset>\n' % urls, encoding="utf-8")
    print("wrote docs/sitemap.xml")


if __name__ == "__main__":
    build()
