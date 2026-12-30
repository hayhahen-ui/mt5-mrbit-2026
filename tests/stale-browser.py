"""Check metal source expiry against a loopback cockpit build. All quotes are synthetic."""
import os
import re
from datetime import datetime, timedelta, timezone

from playwright.sync_api import expect, sync_playwright

ORIGIN = "http://127.0.0.1:4222"
START = datetime(2026, 12, 15, 14, tzinfo=timezone.utc)


def scenario(context):
    stamp = START
    polls = []
    errors = []

    def local_only(route):
        url = route.request.url
        if url.startswith(ORIGIN + "/") and not url.startswith(ORIGIN + "/api"):
            return route.continue_()
        if url == "https://api.gold-api.com/price/XAG":
            polls.append(stamp)
            price = 42 + (stamp - START).total_seconds() / 2000
            return route.fulfill(json={"price": price, "updatedAt": stamp.isoformat()},
                                 headers={"Access-Control-Allow-Origin": "*"})
        route.abort()

    context.route("**/*", local_only)
    context.route_web_socket("**/*", lambda ws: ws.close())
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(type(error).__name__))
    page.clock.install(time=START - timedelta(seconds=10))
    page.clock.pause_at(START)
    page.goto(ORIGIN)
    page.get_by_role("button", name="XAGUSD", exact=True).first.click()
    signal = page.get_by_text(re.compile("^(BUY|SELL) SIGNAL$"))

    def advance(ms):
        page.clock.fast_forward(ms)
        # Allow intercepted fetches and React to finish while app time stays frozen.
        page.wait_for_timeout(180)

    def check(age_ms, live):
        assert page.evaluate("Date.now()") - int(stamp.timestamp() * 1000) == age_ms
        state = "LIVE" if live else "STALE"
        expect(page.get_by_text("FEED " + state, exact=True)).to_be_visible()
        expect(signal).to_have_count(int(live))
        expect(page.get_by_text("STALE · Giá nguồn đã quá hạn.")).to_have_count(int(not live))
        page.locator("nav button").filter(has_text="RADAR").click()
        card = page.locator("div.cursor-pointer").filter(
            has=page.get_by_text("#XAGUSD", exact=True)).filter(has_text="Gold-API").last
        expect(card).to_contain_text(state)
        assert bool(re.search(r"(BUY|SELL) \(", card.inner_text())) == live
        assert ("RR TP1" in card.inner_text()) == live
        page.locator("nav button").filter(has_text="FLIGHT").click()

    for i in range(1, 22):
        stamp = START + timedelta(seconds=i * 20)
        advance(20_000)
    advance(20_000)
    advance(20_000)
    advance(19_000)
    check(59_000, True)
    advance(1_000)
    check(60_000, False)
    assert polls[-4:] == [stamp] * 4
    stamp += timedelta(seconds=80)
    advance(20_000)
    expect(page.get_by_text("FEED LIVE", exact=True)).to_be_visible()
    expect(signal).to_be_visible()
    assert not errors, errors
    print("PASS XAGUSD LIVE at 59s, STALE at 60s, recovered on next quote")


if __name__ == "__main__":
    with sync_playwright() as play:
        browser = play.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"),
                                       args=["--no-proxy-server", "--disable-background-networking"])
        try:
            scenario(browser.new_context(service_workers="block", viewport={"width": 1920, "height": 1080}))
        finally:
            browser.close()
