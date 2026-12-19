#!/usr/bin/env python3
"""UI smoke test against a running dev server (demo data).

Signs in as each demo persona via the dev-only demo login, visits every route,
collects console errors / page errors / failed API calls, follows detail links,
and saves screenshots. Not a substitute for full E2E; it proves pages render
without runtime errors.

Usage: python3 scripts/smoke.py [base_url] [screenshot_dir]
"""
import json
import os
import re
import sys
import urllib.request

from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
OUT = sys.argv[2] if len(sys.argv) > 2 else "/home/ubuntu/labbio/shots"
os.makedirs(OUT, exist_ok=True)

PERSONAS = {
    "guest": None,
    "buyer": "maryam.buyer@demo.labbio.test",
    "provider": "owner.falconit@demo.labbio.test",
    "company": "khalid.approver@demo.labbio.test",
    "admin": "admin.staff@demo.labbio.test",
}
PUBLIC = ["/", "/categories", "/categories/air-conditioning-installation", "/how-it-works",
          "/business", "/providers/join", "/help", "/login", "/dev/demo", "/does-not-exist"]
AREA = {
    "buyer": ["/app", "/app/requests", "/app/requests/new", "/app/projects", "/app/contracts",
              "/app/invoices", "/app/disputes", "/app/support", "/app/messages"],
    "provider": ["/provider", "/provider/opportunities", "/provider/auctions", "/provider/quotes",
                 "/provider/verification", "/provider/profile", "/provider/projects",
                 "/provider/contracts", "/provider/invoices", "/provider/disputes",
                 "/provider/support", "/provider/messages"],
    "company": ["/company", "/company/members", "/company/approvals", "/company/branches",
                "/company/requests", "/company/invoices", "/company/settings"],
    "admin": ["/admin", "/admin/verification", "/admin/disputes", "/admin/tickets",
              "/admin/moderation", "/admin/users", "/admin/catalog", "/admin/cms",
              "/admin/audit", "/admin/flags", "/admin/settings"],
}
SHOT = {
    ("guest", "/", "ar", "desktop"), ("guest", "/", "en", "desktop"),
    ("guest", "/", "ar", "mobile"), ("guest", "/categories/air-conditioning-installation", "en", "desktop"),
    ("buyer", "/app", "ar", "desktop"), ("buyer", "/app/requests/new", "ar", "desktop"),
    ("provider", "/provider/opportunities", "en", "desktop"), ("provider", "/provider/auctions", "en", "desktop"),
    ("company", "/company", "ar", "desktop"), ("admin", "/admin", "en", "desktop"),
    ("admin", "/admin/catalog", "en", "desktop"),
}
IGNORE = [re.compile(p) for p in [
    r"favicon", r"Download the React DevTools", r"\[vite\]", r"ResizeObserver loop",
    r"Third-party cookie", r"favicon\.ico", r"sourcemap", r"DevTools",
]]
results = []


def login(context, email):
    for c in context.cookies():
        pass
    if email is None:
        return
    last = None
    for attempt in range(6):
        try:
            req = context.request.post(f"{BASE}/api/dev/login", data={"email": email}, timeout=20000)
            if req.status == 200:
                return
            last = f"login failed {req.status}: {req.text()[:200]}"
            if req.status < 500:
                break
        except Exception as e:  # noqa: BLE001 - dev server may be restarting; retry
            last = str(e)[:200]
        import time
        time.sleep(3 + attempt * 2)
    raise RuntimeError(last or "login failed")


def visit(context, path, locale, viewport, persona, shot_key=None):
    page = context.new_page()
    errors, failed = [], []

    def on_console(msg):
        if msg.type in ("error",) and not any(p.search(msg.text) for p in IGNORE):
            errors.append(msg.text[:300])

    def on_pageerror(err):
        errors.append("PAGEERROR " + str(err)[:300])

    def on_response(resp):
        if "/api/trpc/" in resp.url and resp.status >= 500:
            failed.append(f"{resp.status} {resp.url.split('?')[0][-80:]}")

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)
    page.on("response", on_response)
    try:
        page.goto(f"{BASE}{path}", wait_until="load", timeout=20000)
    except Exception as e:  # noqa: BLE001
        errors.append("NAV " + str(e)[:200])
    # Vite dev transforms lazy route chunks on first request; wait (up to 20s) for visible content.
    try:
        page.wait_for_function("document.body && document.body.innerText.trim().length > 40", timeout=20000)
    except Exception:  # noqa: BLE001
        pass
    if persona != "guest":
        # auth.me is loaded after the shell mounts. Do not mistake the short
        # unauthenticated placeholder for a successful workspace render.
        try:
            page.wait_for_function(
                """() => {
                    const text = document.body?.innerText ?? '';
                    return text.length > 300 &&
                      !text.includes('Sign in to labbio') &&
                      !text.includes('سجّل الدخول إلى labbio');
                }""",
                timeout=15000,
            )
        except Exception:  # noqa: BLE001 - the result below records the failure
            pass
    page.wait_for_timeout(400)
    body = page.inner_text("body")[:4000] if page.locator("body").count() else ""
    text_len = len(body.strip())
    lower = body.lower()
    crashed = ("something went wrong" in lower or "application error" in lower
               or "cannot read propert" in lower)
    ok = not errors and not failed and text_len > 40 and not crashed
    links = []
    try:
        links = [a.get_attribute("href") for a in page.locator("a[href]").all()]
    except Exception:  # noqa: BLE001
        pass
    shot_name = f"{persona.replace('/', '_')}_{path.strip('/').replace('/', '_') or 'home'}_{locale}_{viewport}.png"
    if not ok or (shot_key in SHOT and shot_key == (persona, path, locale, viewport)):
        try:
            page.screenshot(path=f"{OUT}/{shot_name}", full_page=False)
        except Exception:  # noqa: BLE001
            pass
    results.append({"persona": persona, "path": path, "locale": locale, "viewport": viewport,
                    "ok": ok, "dir": page.evaluate("document.documentElement.dir"),
                    "lang": page.evaluate("document.documentElement.lang"), "errors": errors[:5], "failed": failed[:5], "text_len": text_len,
                    "first_text": body.strip()[:120].replace("\n", " | ")})
    page.close()
    return links


def detail_links(links, pattern, limit=1):
    seen, out = set(), []
    for href in links:
        if href and re.search(pattern, href) and href not in seen:
            seen.add(href)
            out.append(href)
        if len(out) >= limit:
            break
    return out


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
        for persona, email in PERSONAS.items():
            for locale in ("ar", "en"):
                for vp_name, vp in (("desktop", {"width": 1366, "height": 860}), ("mobile", {"width": 390, "height": 844})):
                    ctx = browser.new_context(viewport=vp, locale="ar-AE" if locale == "ar" else "en-US",
                                              timezone_id="Asia/Dubai")
                    ctx.add_init_script(f"try{{localStorage.setItem('labbio-locale','{locale}')}}catch(e){{}}")
                    login(ctx, email)
                    paths = PUBLIC if persona == "guest" else AREA[persona]
                    if vp_name == "mobile":
                        paths = paths[:1]  # keep runtime reasonable
                    if persona == "guest" and locale == "en" and vp_name == "mobile":
                        continue
                    for path in paths:
                        links = visit(ctx, path, locale, vp_name, persona)
                        if vp_name == "desktop" and locale == "ar":
                            if path in ("/app/requests",):
                                for href in detail_links(links, r"/app/requests/[A-Z0-9]{10,}"):
                                    visit(ctx, href, locale, vp_name, persona)
                            if path in ("/provider/opportunities",):
                                for href in detail_links(links, r"/provider/opportunities/[A-Z0-9]{10,}"):
                                    visit(ctx, href, locale, vp_name, persona)
                            if path in ("/app/contracts", "/app/projects", "/app/invoices", "/app/disputes", "/app/support"):
                                for href in detail_links(links, rf"{path}/[A-Z0-9]{{10,}}"):
                                    visit(ctx, href, locale, vp_name, persona)
                    ctx.close()
        browser.close()
    bad = [r for r in results if not r["ok"]]
    with open(f"{OUT}/smoke-results.json", "w") as f:
        json.dump(results, f, ensure_ascii=False, indent=1)
    print(f"VISITED {len(results)} pages; FAILED {len(bad)}")
    for r in bad:
        print(f"- {r['persona']} {r['path']} [{r['locale']}/{r['viewport']}] text_len={r['text_len']} errors={r['errors']} failed={r['failed']}")
    # locale / direction sanity on the rendered html
    print("done")


if __name__ == "__main__":
    main()
