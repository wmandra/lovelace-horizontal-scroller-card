"""Browser tests for the card, run in Chromium against tests/harness.html.

Usage: python3 tests/run_tests.py   (set CHROME_PATH to use an installed Chrome)
"""
import functools
import http.server
import os
import pathlib
import sys
import threading

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
failures = []


def serve():
    """Serve the repo over http so history.pushState works (it does not on file://)."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    handler.log_message = lambda *a, **k: None
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def check(name, condition, detail=""):
    print(("PASS  " if condition else "FAIL  ") + name + (f"  [{detail}]" if detail and not condition else ""))
    if not condition:
        failures.append(name)


def make(page, config, width=400):
    page.evaluate("([c, w]) => window.makeCard(c, w)", [config, width])


def js(page, expr):
    return page.evaluate(expr)


def run():
    server = serve()
    harness = f"http://127.0.0.1:{server.server_address[1]}/tests/harness.html"
    with sync_playwright() as p:
        kwargs = {"args": ["--proxy-bypass-list=127.0.0.1"]}
        if os.environ.get("CHROME_PATH"):
            kwargs["executable_path"] = os.environ["CHROME_PATH"]
            kwargs["args"].append("--no-sandbox")
        browser = p.chromium.launch(**kwargs)
        page = browser.new_page(viewport={"width": 700, "height": 500})
        page.goto(harness)

        sr = "document.querySelector('horizontal-scroller-card').shadowRoot"
        base = {"type": "custom:horizontal-scroller-card"}

        # 0. conditions: options that apply while a screen condition holds.
        page.set_viewport_size({"width": 700, "height": 500})
        cond_cfg = {**base, "cards": js(page, "items(10)"), "fade": "both", "fade_width": 40, "fade_mode": "viewport",
                    "conditions": [{"condition": "screen", "max_width": 500, "options": {"fade": "none"}}]}
        mask = lambda: js(page, f"{sr}.querySelector('.viewport').style.maskImage")
        make(page, cond_cfg)
        check("a condition that does not hold changes nothing", "linear-gradient" in mask(), mask())
        page.set_viewport_size({"width": 450, "height": 500})
        page.wait_for_timeout(200)
        check("when it starts to hold its options apply", "linear-gradient" not in mask(), mask())
        page.set_viewport_size({"width": 700, "height": 500})
        page.wait_for_timeout(200)
        check("and when it stops the base options return", "linear-gradient" in mask(), mask())
        page.set_viewport_size({"width": 450, "height": 500})
        make(page, cond_cfg)
        check("a condition that holds at the start applies at once", "linear-gradient" not in mask(), mask())
        make(page, {**cond_cfg, "conditions": [{"condition": "screen", "max_width": 500, "options": {"fade": "none"}}, {"condition": "screen", "max_width": 500, "options": {"fade": "left"}}]})
        check("a later condition wins", "linear-gradient" in mask(), mask())
        make(page, {**cond_cfg, "conditions": [{"condition": "screen", "max_width": 500, "options": {"fade": None}}]})
        check("null brings the default back", "linear-gradient" not in mask(), mask())
        make(page, {**cond_cfg, "conditions": [{"condition": "screen", "min_width": 600, "options": {"fade": "none"}}]})
        check("min_width does not hold on a narrow screen", "linear-gradient" in mask(), mask())
        make(page, {**cond_cfg, "conditions": [{"condition": "screen", "media_query": "(max-width: 500px)", "options": {"fade": "none"}}]})
        check("media_query works", "linear-gradient" not in mask(), mask())
        for bad, why in [
            ({"conditions": "no"}, "conditions must be a list"),
            ({"conditions": [{"condition": "state", "options": {"fade": "none"}}]}, "only screen conditions"),
            ({"conditions": [{"condition": "screen", "options": {"fade": "none"}}]}, "a width or media query is needed"),
            ({"conditions": [{"condition": "screen", "max_width": 500}]}, "options are needed"),
            ({"conditions": [{"condition": "screen", "max_width": 500, "options": {"cards": []}}]}, "cards cannot be set"),
            ({"conditions": [{"condition": "screen", "max_width": 500, "options": {"fade": "sideways"}}]}, "a bad value is found now"),
        ]:
            err = page.evaluate("(c) => { try { document.createElement('horizontal-scroller-card').setConfig(c); return ''; } catch (e) { return e.message; } }", {**base, "cards": [{"type": "stub"}], **bad})
            check("rejects: " + why, err != "", err)
        page.set_viewport_size({"width": 700, "height": 500})

        # 0b. visibility: a card whose condition does not hold is not in the row.
        page.set_viewport_size({"width": 700, "height": 500})
        texts = lambda: js(page, f"[...{sr}.querySelectorAll('.item:not(.gone) .stub')].map(e => e.dataset.text)")
        vis_cards = [
            {"type": "stub", "text": "a", "w": 100},
            {"type": "stub", "text": "phone", "w": 100, "visibility": [{"condition": "screen", "max_width": 500}]},
            {"type": "stub", "text": "b", "w": 100, "scroller": {"path": "/b"}},
        ]
        make(page, {**base, "cards": vis_cards}, 600)
        check("a card for phones is not in the row on a wide screen", texts() == ["a", "b"], texts())
        check("and it is not even created", js(page, f"{sr}.querySelectorAll('.stub').length") == 2)
        page.set_viewport_size({"width": 450, "height": 500})
        page.wait_for_timeout(250)
        check("on a phone it appears, in its place", texts() == ["a", "phone", "b"], texts())
        page.set_viewport_size({"width": 700, "height": 500})
        page.wait_for_timeout(250)
        check("and goes again when the screen is wide", texts() == ["a", "b"], texts())
        check("a card that went is removed, not just hidden", js(page, f"{sr}.querySelectorAll('.stub').length") == 2)
        gap = js(page, f"(() => {{ const e = [...{sr}.querySelectorAll('.item:not(.gone)')]; return e[1].getBoundingClientRect().left - e[0].getBoundingClientRect().right; }})()")
        check("a hidden card leaves no gap", abs(gap - 8) < 1, gap)

        # state conditions follow the entity
        state_cards = [
            {"type": "stub", "text": "always"},
            {"type": "stub", "text": "dnd", "visibility": [{"condition": "state", "entity": "input_boolean.x", "state": "on"}]},
            {"type": "stub", "text": "num", "visibility": [{"condition": "numeric_state", "entity": "sensor.n", "above": 5}]},
            {"type": "stub", "text": "or", "visibility": [{"condition": "or", "conditions": [{"condition": "state", "entity": "input_boolean.x", "state": "on"}, {"condition": "screen", "max_width": 100}]}]},
            {"type": "stub", "text": "not", "visibility": [{"condition": "not", "conditions": {"condition": "state", "entity": "input_boolean.x", "state": "on"}}]},
        ]
        make(page, {**base, "cards": state_cards}, 600)
        set_hass = lambda x, n: js(page, f"document.querySelector('horizontal-scroller-card').hass = {{ states: {{ 'input_boolean.x': {{ state: '{x}' }}, 'sensor.n': {{ state: '{n}' }} }} }}")
        set_hass("off", 1)
        page.wait_for_timeout(150)
        check("state, numeric_state, or and not conditions (off)", texts() == ["always", "not"], texts())
        set_hass("on", 9)
        page.wait_for_timeout(150)
        check("they follow the state (on)", texts() == ["always", "dnd", "num", "or"], texts())
        set_hass("off", 1)
        page.wait_for_timeout(150)
        check("and back again", texts() == ["always", "not"], texts())

        # a hidden card is not counted for track_url
        page.evaluate("history.replaceState({}, '', '/b')")
        make(page, {**base, "cards": [
            {"type": "stub", "text": "a", "scroller": {"path": "/a"}},
            {"type": "stub", "text": "b-hidden", "scroller": {"path": "/b"}, "visibility": [{"condition": "screen", "max_width": 100}]},
            {"type": "stub", "text": "c", "scroller": {"path": "/c"}},
        ], "track_url": True}, 600)
        act = js(page, f"[...{sr}.querySelectorAll('.item')].map(e => e.classList.contains('active'))")
        check("a hidden card is never the active one", act == [False, False, False], act)
        page.evaluate("history.replaceState({}, '', '/')")

        # nothing visible is not an error
        make(page, {**base, "cards": [{"type": "stub", "text": "x", "visibility": [{"condition": "screen", "max_width": 100}]}]}, 600)
        check("a row with no visible card draws nothing and does not fail", texts() == [], texts())

        for bad, why in [
            ({"condition": "weather"}, "an unknown condition"),
            ({"condition": "screen"}, "a screen condition without a width"),
            ({"condition": "state", "state": "on"}, "a state condition without an entity"),
        ]:
            e = page.evaluate("(c) => { try { document.createElement('horizontal-scroller-card').setConfig(c); return ''; } catch (e) { return e.message; } }", {**base, "cards": [{"type": "stub", "visibility": [bad]}]})
            check("rejects: " + why, e != "", e)

        # 1. Overflowing row with fade on both sides: mask and spacers present.
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "fade_width": 40, "gap": 8, "fade_mode": "viewport"})
        mask = js(page, f"{sr}.querySelector('.viewport').style.maskImage")
        check("fade both builds a mask when the row overflows", "linear-gradient" in mask, mask)
        sw = js(page, f"[...{sr}.querySelectorAll('.spacer')].map(s => [s.style.display, s.style.width])")
        check("spacers are shown, fade width minus gap", sw == [["block", "32px"], ["block", "32px"]], sw)

        # 2. Fits: no fade, no spacers.
        make(page, {**base, "cards": js(page, "items(2)"), "fade": "both"})
        mask = js(page, f"{sr}.querySelector('.viewport').style.maskImage")
        sw = js(page, f"[...{sr}.querySelectorAll('.spacer')].map(s => s.style.display)")
        check("no mask when everything fits", mask in ("none", ""), mask)
        check("no spacers when everything fits", sw == ["none", "none"], sw)

        # 2b. keep_spacers keeps the end spacing on a short row (no mask).
        make(page, {**base, "cards": js(page, "items(2)"), "fade": "both", "fade_width": 40, "keep_spacers": True})
        mask = js(page, f"{sr}.querySelector('.viewport').style.maskImage")
        sw = js(page, f"[...{sr}.querySelectorAll('.spacer')].map(s => [s.style.display, s.style.width])")
        check("keep_spacers shows spacers on a short row", sw == [["block", "32px"], ["block", "32px"]], sw)
        check("keep_spacers adds no mask when nothing scrolls", mask in ("none", ""), mask)

        # 2c. item_fade masks every item's edges.
        make(page, {**base, "cards": js(page, "items(3)"), "item_fade": 14})
        im = js(page, f"getComputedStyle({sr}.querySelector('.item')).webkitMaskImage || getComputedStyle({sr}.querySelector('.item')).maskImage")
        check("item_fade masks each item with two gradients", im.count("linear-gradient") == 2 and "14px" in im, im)
        n = js(page, f"[...{sr}.querySelectorAll('.item')].filter(e => (getComputedStyle(e).webkitMaskImage || getComputedStyle(e).maskImage).includes('linear-gradient')).length")
        check("item_fade applies to every item", n == 3, n)
        make(page, {**base, "cards": js(page, "items(3)")})
        im = js(page, f"getComputedStyle({sr}.querySelector('.item')).webkitMaskImage || getComputedStyle({sr}.querySelector('.item')).maskImage")
        check("no item mask by default", im in ("none", ""), im)

        # 2d. fade_mode items: the fade is on each card, the row has no mask.
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "fade_width": 40, "gap": 8})
        mask = js(page, f"{sr}.querySelector('.viewport').style.maskImage")
        check("items mode leaves the row unmasked", mask in ("none", ""), mask)
        m = js(page, f"[...{sr}.querySelectorAll('.item')].map(e => e.style.maskImage || e.style.webkitMaskImage || '')")
        check("a row at rest starts clear of the fade (the spacer)", m[0] == "", m[0])
        check("the last card is faded on its right edge", "linear-gradient" in m[9], m[9])
        js(page, f"{sr}.querySelector('.viewport').scrollLeft = 200")
        page.wait_for_timeout(120)
        m2 = js(page, f"[...{sr}.querySelectorAll('.item')].map(e => e.style.maskImage || e.style.webkitMaskImage || '')")
        check("fades follow the scroll", m2 != m and any("linear-gradient" in x for x in m2), m2)
        check("a card clear of both edges is not masked", "" in m2, m2)
        make(page, {**base, "cards": js(page, "items(2)"), "fade": "both"})
        m = js(page, f"[...{sr}.querySelectorAll('.item')].map(e => e.style.maskImage || e.style.webkitMaskImage || '')")
        check("a row that fits has no card masks", all(x == "" for x in m), m)
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "fade_width": 40, "item_fade": 6})
        js(page, f"{sr}.querySelector('.viewport').scrollLeft = 100")
        page.wait_for_timeout(120)
        m = js(page, f"[...{sr}.querySelectorAll('.item')].map(e => e.style.maskImage || e.style.webkitMaskImage || '')")
        check("item_fade and the edge fade combine", any(x.count("linear-gradient") == 3 and "6px" in x for x in m) and all("6px" in x for x in m), m)
        check("fade_mode is validated", "fade_mode" in js(page, "(() => { try { document.createElement('horizontal-scroller-card').setConfig({ cards: [{type:'x'}], fade_mode: 'z' }); return ''; } catch (e) { return e.message; } })()"))

        # 3. Fade left only.
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "left"})
        sw = js(page, f"[...{sr}.querySelectorAll('.spacer')].map(s => s.style.display)")
        check("fade left adds only the start spacer", sw == ["block", "none"], sw)

        # 4. URL tracking, centered start.
        page.evaluate("history.replaceState({}, '', '/dash/item7')")
        entries = [{"type": "stub", "text": f"item{i+1}", "w": 120, "h": 60, "scroller": {"path": f"item{i+1}"}} for i in range(10)]
        make(page, {**base, "cards": entries, "track_url": True, "start": "center"})
        sl = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        center = js(
            page,
            f"(() => {{ const r = {sr}; const vp = r.querySelector('.viewport'); const el = r.querySelectorAll('.item')[6];"
            "return el.offsetLeft - (vp.clientWidth - el.offsetWidth) / 2; })()",
        )
        active = js(page, f"[...{sr}.querySelectorAll('.item')].findIndex(e => e.classList.contains('active'))")
        check("active item is marked from the URL", active == 6, active)
        check("start center scrolls the active item to the middle", abs(sl - center) <= 2, f"{sl} vs {center}")

        # 5. Start left ignores the active item position.
        make(page, {**base, "cards": entries, "track_url": True, "start": "left"})
        sl = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        check("start left stays at the left", sl == 0, sl)

        # 6. Tracking off: nothing is active.
        make(page, {**base, "cards": entries})
        active = js(page, f"[...{sr}.querySelectorAll('.item')].filter(e => e.classList.contains('active')).length")
        check("no active item when track_url is off", active == 0, active)

        # 7. Absolute path match and location change.
        page.evaluate("history.replaceState({}, '', '/dash/item2')")
        entries2 = [{"type": "stub", "text": f"item{i+1}", "w": 120, "h": 60, "scroller": {"path": f"/dash/item{i+1}"}} for i in range(10)]
        make(page, {**base, "cards": entries2, "track_url": True, "start": "center"})
        page.evaluate("history.pushState({}, '', '/dash/item9'); window.dispatchEvent(new CustomEvent('location-changed'))")
        page.wait_for_timeout(700)
        active = js(page, f"[...{sr}.querySelectorAll('.item')].findIndex(e => e.classList.contains('active'))")
        check("active item follows location-changed", active == 8, active)

        # 8. Edges gesture: page scroll by tapping the right edge.
        page.evaluate("history.replaceState({}, '', '/')")
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "gesture": "edges", "fade_width": 48})
        ov = js(page, f"{sr}.querySelector('.viewport').style.overflowX || getComputedStyle({sr}.querySelector('.viewport')).overflowX")
        check("edges mode disables native horizontal scrolling", ov == "hidden", ov)
        box = js(page, f"(() => {{ const r = {sr}.querySelector('.edge.right').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")
        page.mouse.click(box[0] + box[2] / 2, box[1] + box[3] / 2)
        page.wait_for_timeout(700)
        sl = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        check("tapping the right edge scrolls a page", sl > 200, sl)
        page.mouse.move(box[0] + 10, box[1] + 20)
        page.mouse.down()
        page.mouse.move(box[0] - 80, box[1] + 20, steps=5)
        page.mouse.up()
        sl2 = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        check("dragging an edge scrolls the row", sl2 > sl, f"{sl} -> {sl2}")
        # left / right: one end only.
        for g, shown, hidden in [("left", "left", "right"), ("right", "right", "left")]:
            make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "gesture": g, "fade_width": 48})
            disp = lambda side: js(page, f"getComputedStyle({sr}.querySelector('.edge.{side}')).display")
            check(f"gesture {g}: only the {shown} end is a touch area", disp(shown) == "block" and disp(hidden) == "none", (disp("left"), disp("right")))
            ov = js(page, f"getComputedStyle({sr}.querySelector('.viewport')).overflowX")
            check(f"gesture {g}: native scrolling is off", ov == "hidden", ov)
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "gesture": "right", "fade_width": 48})
        box_r = js(page, f"(() => {{ const r = {sr}.querySelector('.edge.right').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")
        page.mouse.click(box_r[0] + box_r[2] / 2, box_r[1] + box_r[3] / 2)
        page.wait_for_timeout(700)
        check("gesture right: tapping the right end scrolls", js(page, f"{sr}.querySelector('.viewport').scrollLeft") > 200)
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "gesture": "edges", "fade_width": 48})
        # Touch areas get spacers even without a fade.
        for g, sd, ed in [("edges", "block", "block"), ("left", "block", "none"), ("right", "none", "block"), ("anywhere", "none", "none")]:
            make(page, {**base, "cards": js(page, "items(10)"), "fade": "none", "gesture": g, "fade_width": 24})
            got = js(page, f"[{sr}.querySelector('.spacer.start').style.display, {sr}.querySelector('.spacer.end').style.display]")
            check(f"fade none, gesture {g}: spacers {sd}/{ed}", got == [sd, ed], got)
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "none", "gesture": "edges", "fade_width": 24, "gap": 8})
        sw2 = js(page, f"{sr}.querySelector('.spacer.start').style.width")
        check("the spacer is fade_width minus the gap", sw2 == "16px", sw2)
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "none", "gesture": "edges", "fade_width": 24, "fade_mode": "viewport"})
        check("no fade means no mask", js(page, f"{sr}.querySelector('.viewport').style.maskImage") in ("none", ""))
        make(page, {**base, "cards": js(page, "items(10)"), "fade": "both", "gesture": "edges", "fade_width": 48})
        # Middle drag does not scroll in edges mode.
        vbox = js(page, f"(() => {{ const r = {sr}.querySelector('.viewport').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")
        before = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        page.mouse.move(vbox[0] + 200, vbox[1] + 30)
        page.mouse.down()
        page.mouse.move(vbox[0] + 40, vbox[1] + 30, steps=5)
        page.mouse.up()
        after = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        check("dragging the middle does not scroll in edges mode", before == after, f"{before} -> {after}")

        # 9. Mouse drag in anywhere mode, and the click is suppressed after a drag.
        page.evaluate("window.__clicks = []")
        make(page, {**base, "cards": js(page, "items(10)")})
        vbox = js(page, f"(() => {{ const r = {sr}.querySelector('.viewport').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")
        page.mouse.move(vbox[0] + 300, vbox[1] + 30)
        page.mouse.down()
        page.mouse.move(vbox[0] + 100, vbox[1] + 30, steps=8)
        page.mouse.up()
        sl = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        clicks = js(page, "window.__clicks")
        check("mouse drag scrolls in anywhere mode", sl > 100, sl)
        check("a drag does not fire a click on the item", clicks == [], clicks)
        # A plain click still works.
        page.mouse.click(vbox[0] + 20, vbox[1] + 30)
        clicks = js(page, "window.__clicks")
        check("a plain click still reaches the item", len(clicks) == 1, clicks)

        # 10. mouse_drag off.
        make(page, {**base, "cards": js(page, "items(10)"), "mouse_drag": False})
        vbox = js(page, f"(() => {{ const r = {sr}.querySelector('.viewport').getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }})()")
        page.mouse.move(vbox[0] + 300, vbox[1] + 30)
        page.mouse.down()
        page.mouse.move(vbox[0] + 100, vbox[1] + 30, steps=8)
        page.mouse.up()
        sl = js(page, f"{sr}.querySelector('.viewport').scrollLeft")
        check("mouse_drag false leaves the mouse alone", sl == 0, sl)

        # 11. Height.
        make(page, {**base, "cards": js(page, "items(3, 120, 70)")})
        h = js(page, f"{sr}.querySelector('ha-card').getBoundingClientRect().height")
        check("auto height fits the tallest item (plus border)", 70 <= h <= 74, h)
        go = js(page, "document.querySelector('horizontal-scroller-card').getGridOptions()")
        check("auto height asks the sections grid for rows: auto", go.get("rows") == "auto", go)
        make(page, {**base, "cards": js(page, "items(3, 120, 70)"), "height": 120})
        h = js(page, f"{sr}.querySelector('ha-card').getBoundingClientRect().height")
        check("a fixed height is honoured", 118 <= h <= 124, h)
        go = js(page, "document.querySelector('horizontal-scroller-card').getGridOptions()")
        check("a fixed height maps to grid rows", isinstance(go.get("rows"), int) and go["rows"] >= 2, go)
        make(page, {**base, "cards": js(page, "items(3, 120, 70)"), "height": "90px"})
        h = js(page, f"{sr}.querySelector('ha-card').getBoundingClientRect().height")
        check("a CSS length height is honoured", 88 <= h <= 94, h)

        # 12. Background off.
        make(page, {**base, "cards": js(page, "items(3)"), "background": False})
        bg = js(page, f"(() => {{ const c = getComputedStyle({sr}.querySelector('ha-card')); return [c.backgroundColor, c.borderTopWidth, c.boxShadow]; }})()")
        check("background false removes background, border and shadow", bg[0] == "rgba(0, 0, 0, 0)" and bg[1] == "0px" and bg[2] == "none", bg)
        make(page, {**base, "cards": js(page, "items(3)")})
        bg = js(page, f"getComputedStyle({sr}.querySelector('ha-card')).backgroundColor")
        check("background defaults to the stock card background", bg != "rgba(0, 0, 0, 0)", bg)

        # 13. Item width and gap.
        entries3 = [{"type": "stub", "text": "a", "w": 50, "h": 60, "scroller": {"width": 150}}, {"type": "stub", "text": "b", "w": 50, "h": 60}]
        make(page, {**base, "cards": entries3, "gap": 20})
        geo = js(page, f"(() => {{ const its = [...{sr}.querySelectorAll('.item')]; return [its[0].offsetWidth, its[1].offsetLeft - (its[0].offsetLeft + its[0].offsetWidth)]; }})()")
        check("per-item width and the gap option apply", geo == [150, 20], geo)

        # 13b. The scroller key is not passed on to the card.
        seen = js(
            page,
            """(() => { let got = null;
              const orig = window.loadCardHelpers;
              window.loadCardHelpers = async () => ({ createCardElement: (cfg) => { got = cfg; return document.createElement('div'); } });
              const c = document.createElement('horizontal-scroller-card');
              c.setConfig({type: 'x', cards: [{type: 'stub', entity: 'a.b', scroller: {width: 10, path: 'p'}}]});
              return new Promise(r => setTimeout(() => { window.loadCardHelpers = orig; r(got); }, 50)); })()""",
        )
        check("the scroller key is stripped before the card is created", seen == {"type": "stub", "entity": "a.b"}, seen)

        # 14. Validation.
        errs = js(
            page,
            """(() => {
              const bad = [
                {type: 'x'}, {type: 'x', cards: []}, {type: 'x', cards: [{}]},
                {type: 'x', cards: [{type: 'a'}], fade: 'up'},
                {type: 'x', cards: [{type: 'a'}], gesture: 'drag'},
                {type: 'x', cards: [{type: 'a'}], gap: -1},
                {type: 'x', cards: [{type: 'a'}], height: ''},
              ];
              return bad.map(c => { try { document.createElement('horizontal-scroller-card').setConfig(c); return 'accepted'; } catch (e) { return 'rejected'; } });
            })()""",
        )
        check("invalid configs are rejected", all(e == "rejected" for e in errs), errs)
        okc = js(
            page,
            "(() => { try { document.createElement('horizontal-scroller-card').setConfig({type:'x', cards:[{type:'a'}]}); return true; } catch (e) { return String(e); } })()",
        )
        check("a minimal config is accepted", okc is True, okc)

        # 15. Editor: defaults show; clean output; conditional fields.
        r = page.evaluate(
            """() => {
              const ed = document.createElement('horizontal-scroller-card-editor');
              document.body.appendChild(ed);
              const events = [];
              ed.addEventListener('config-changed', e => events.push(e.detail.config));
              ed.setConfig({type: 'custom:horizontal-scroller-card', cards: [{type: 'a'}], fade: 'both'});
              const form = ed.shadowRoot.querySelector('ha-form');
              const names = () => form.schema.flatMap(g => g.schema ? g.schema.map(s => s.name) : [g.name]);
              const out = {data: {...form.data}, names1: names(), groups: form.schema.map(g => g.title)};
              out.label = form.computeLabel({name: 'gap'});
              out.helper = form.computeHelper({name: 'gap'});
              form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, track_url: true}}}));
              out.afterTrack = events[events.length - 1];
              out.names2 = names();
              form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, fade: 'none', track_url: false}}}));
              out.afterReset = events[events.length - 1];
              out.names3 = names();
              form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, gesture: 'edges'}}}));
              out.names4 = names();
              return out;
            }"""
        )
        d = r["data"]
        check("editor shows defaults for unset options", d["gesture"] == "anywhere" and d["gap"] == 8 and d["track_url"] is False and d["fade_width"] == 48 and d["background"] is True, d)
        check("editor groups the options under Behavior, Appearance and Style", r["groups"] == ["Behavior", "Appearance", "Style"], r["groups"])
        check("editor shows saved values over defaults", d["fade"] == "both", d["fade"])
        check("editor hides 'start' until tracking is on", "start" not in r["names1"] and "start" in r["names2"], (r["names1"], r["names2"]))
        check("editor shows fade width only when fading or edge scrolling", "fade_width" in r["names1"] and "fade_width" not in r["names3"] and "fade_width" in r["names4"], (r["names1"], r["names3"], r["names4"]))
        check("editor labels and helpers include the default", r["label"] == "Gap between cards (px)" and "Default: 8" in r["helper"], (r["label"], r["helper"]))
        check("editor saves only non-default values", r["afterTrack"].get("track_url") is True and r["afterTrack"].get("fade") == "both" and "gap" not in r["afterTrack"] and "gesture" not in r["afterTrack"], r["afterTrack"])
        check("editor drops options set back to the default", "fade" not in r["afterReset"] and "track_url" not in r["afterReset"], r["afterReset"])
        check("editor keeps type and cards", r["afterReset"].get("type") == "custom:horizontal-scroller-card" and r["afterReset"].get("cards") == [{"type": "a"}], r["afterReset"])

        # 16. Editor with Home Assistant's card editor present: one tab per card.
        r = page.evaluate(
            """async () => {
              customElements.define('hui-card-element-editor', class extends HTMLElement {
                set value(v) { this._v = v; this.dataset.type = v.type; }
                toggleMode() { window.__toggled = true; }
                emit(config) { this.dispatchEvent(new CustomEvent('config-changed', {detail: {config, guiModeAvailable: true}})); }
              });
              customElements.define('hui-card-picker', class extends HTMLElement {
                pick(config) { this.dispatchEvent(new CustomEvent('config-changed', {detail: {config}})); }
              });
              const ed = document.createElement('horizontal-scroller-card-editor');
              document.body.appendChild(ed);
              const events = [];
              ed.addEventListener('config-changed', e => events.push(e.detail.config));
              ed.setConfig({type: 'custom:horizontal-scroller-card', cards: [{type: 'a'}, {type: 'b', scroller: {width: 120, path: 'x'}}]});
              const q = (s) => ed.shadowRoot.querySelector(s);
              const out = {};
              out.groupsExpanded = JSON.parse(JSON.stringify(ed.shadowRoot.querySelector('ha-form').schema));
              out.order = [...ed.shadowRoot.querySelector('#items').children].map(e => e.className).filter(c => c === 'cardeditor' || c === 'optpanel');
              out.nested = !!q('.optpanel .itemform') && !!q('.optpanel .visbox');
              out.tabs = [...ed.shadowRoot.querySelectorAll('.tab:not(.add)')].map(b => b.textContent);
              out.first = q('hui-card-element-editor').dataset.type;
              out.noYaml = !q('#items > ha-yaml-editor') && !q('#items > textarea');
              q('.tab:nth-child(2)').click();
              out.second = q('hui-card-element-editor').dataset.type;
              out.options = {...q('.itemform').data};
              // the card editor never sees the 'scroller' options
              out.stripped = q('hui-card-element-editor')._v.scroller === undefined;
              // editing the card keeps its options
              q('hui-card-element-editor').emit({type: 'b', entity: 'e.1'});
              out.afterEdit = events[events.length - 1].cards[1];
              // editing the options keeps the card
              q('.itemform').dispatchEvent(new CustomEvent('value-changed', {detail: {value: {width: '200', path: ''}}}));
              out.afterOptions = events[events.length - 1].cards[1];
              // move before
              q('.toolbar .prev').click();
              out.afterMove = events[events.length - 1].cards.map(c => c.type);
              out.selectedAfterMove = ed.shadowRoot.querySelector('.tab.active').textContent;
              // toggle forwards to the card editor
              q('.toolbar .toggle').click();
              out.toggled = window.__toggled === true;
              // add: picker, then a new card is appended and selected
              q('.tab.add').click();
              out.picker = !!q('hui-card-picker');
              q('hui-card-picker').pick({type: 'c'});
              out.afterAdd = events[events.length - 1].cards.map(c => c.type);
              out.selectedAfterAdd = ed.shadowRoot.querySelector('.tab.active').textContent;
              // copy puts the card on the dashboard clipboard
              q('.toolbar .copy').click();
              out.clip = sessionStorage.getItem('dashboardCardClipboard');
              // delete
              q('.toolbar .delete').click();
              out.afterDelete = events[events.length - 1].cards.map(c => c.type);
              return out;
            }"""
        )
        check("the groups start collapsed", all(not g.get("expanded") for g in r["groupsExpanded"]), r["groupsExpanded"])
        check("the card editor comes before the scroller options", r["order"] == ["cardeditor", "optpanel"], r["order"])
        check("width, path and visibility sit inside the scroller options", r["nested"])
        check("one tab per card", r["tabs"] == ["1", "2"], r["tabs"])
        check("each card gets its own visual editor and no YAML list", r["first"] == "a" and r["noYaml"], r)
        check("selecting a tab shows that card", r["second"] == "b", r["second"])
        check("width and path are edited next to the card", r["options"] == {"width": 120, "path": "x"}, r["options"])
        check("the card editor never sees the scroller options", r["stripped"])
        check("editing a card keeps its scroller options", r["afterEdit"] == {"type": "b", "entity": "e.1", "scroller": {"width": 120, "path": "x"}}, r["afterEdit"])
        check("editing the options keeps the card and drops empty ones", r["afterOptions"] == {"type": "b", "entity": "e.1", "scroller": {"width": 200}}, r["afterOptions"])
        check("a card moves before its neighbour and stays selected", r["afterMove"] == ["b", "a"] and r["selectedAfterMove"] == "1", (r["afterMove"], r["selectedAfterMove"]))
        check("the code toggle reaches the card editor", r["toggled"])
        check("the plus tab shows the card picker", r["picker"])
        check("a picked card is appended and selected", r["afterAdd"] == ["b", "a", "c"] and r["selectedAfterAdd"] == "3", (r["afterAdd"], r["selectedAfterAdd"]))
        check("copy uses the dashboard clipboard", r["clip"] == '{"type":"c"}', r["clip"])
        check("a card can be deleted", r["afterDelete"] == ["b", "a"], r["afterDelete"])

        # 16b. Editor: Style group, scroller options panel, visibility, conditions.
        r = page.evaluate(
            """async () => {
              customElements.define('hui-card-visibility-editor', class extends HTMLElement {
                emit(list) { this.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...this.config, visibility: list}}})); }
              });
              const ed = document.createElement('horizontal-scroller-card-editor');
              document.body.appendChild(ed);
              const events = [];
              ed.addEventListener('config-changed', e => events.push(e.detail.config));
              const vis = [{condition: 'screen', max_width: 767}];
              ed.setConfig({type: 'custom:horizontal-scroller-card', gap: 12, cards: [{type: 'a'}, {type: 'b', visibility: vis, scroller: {width: 90}}, {type: 'c', visibility: vis}, {type: 'd', scroller: {path: 'p'}}]});
              const q = (s) => ed.shadowRoot.querySelector(s);
              const out = {};
              const form = q('ha-form');
              const style = form.schema.find(g => g.title === 'Style');
              out.style = style.schema.map(s => [s.name, !!s.selector.text.multiline]);
              out.styleLabels = style.schema.map(s => form.computeLabel(s));
              out.styleHelperNoDefault = !/Default/.test(form.computeHelper({name: 'item_style'}));
              form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, item_style: 'padding: 4px;', active_item_style: ''}}}));
              out.styleSaved = [events[events.length - 1].item_style, 'active_item_style' in events[events.length - 1]];
              form.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...form.data, item_style: ''}}}));
              out.styleDropped = !('item_style' in events[events.length - 1]);
              // scroller options panel
              out.panelHeader = q('.optpanel').getAttribute('header');
              out.panelOpenForPlain = q('.optpanel').expanded;
              q('.tab:nth-child(4)').click();
              out.panelOpenOptionsOnly = q('.optpanel').expanded;
              q('.tab:nth-child(3)').click();
              out.panelOpenVisOnly = q('.optpanel').expanded;
              q('.tab:nth-child(2)').click();
              out.panelOpenForSet = q('.optpanel').expanded;
              out.visTag = q('.visbox').firstElementChild.tagName.toLowerCase();
              out.visConfig = JSON.stringify(q('.visbox').firstElementChild.config);
              q('.visbox').firstElementChild.emit([{condition: 'state', entity: 'light.a', state: 'on'}]);
              out.visSaved = events[events.length - 1].cards[1];
              q('.visbox').firstElementChild.emit([]);
              out.visCleared = events[events.length - 1].cards[1];
              // the card's own editor must not bring a removed visibility back
              q('hui-card-element-editor').emit({type: 'b', entity: 'e.1'});
              q('.visbox').firstElementChild.emit(vis);
              q('.visbox').firstElementChild.emit([]);
              out.cardEditorSees = JSON.stringify(q('hui-card-element-editor')._v);
              // conditions
              out.condsNone = q('.conds').children.length;
              q('.addcond').click();
              out.condAdded = events[events.length - 1].conditions;
              const c0 = () => q('.conds').children[0];
              out.condForms = [c0().querySelector('.screenform').data, JSON.stringify(c0().querySelector('.optform').schema.map(g => g.title))];
              const opt = c0().querySelector('.optform');
              out.optGap = opt.data.gap;
              opt.dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...opt.data, fade: 'both', gap: 8}}}));
              out.condOptions = events[events.length - 1].conditions[0].options;
              c0().querySelector('.optform').dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...c0().querySelector('.optform').data, fade: 'none'}}}));
              out.condBackToBase = events[events.length - 1].conditions[0].options;
              c0().querySelector('.optform').dispatchEvent(new CustomEvent('value-changed', {detail: {value: {...c0().querySelector('.optform').data, gap: 12}}}));
              out.condLastOption = events[events.length - 1].conditions[0].options;
              const sf = () => c0().querySelector('.screenform');
              sf().dispatchEvent(new CustomEvent('value-changed', {detail: {value: {min_width: '400', max_width: '', media_query: '(orientation: landscape)'}}}));
              out.condScreen = (({options, ...r}) => r)(events[events.length - 1].conditions[0]);
              const before = events.length;
              sf().dispatchEvent(new CustomEvent('value-changed', {detail: {value: {min_width: '', max_width: '', media_query: ''}}}));
              out.condLastKept = events.length === before;
              // the card accepts what the editor writes
              out.cardAccepts = (() => { try { document.createElement('horizontal-scroller-card').setConfig({...events[events.length - 1], cards: [{type: 'x'}]}); return true; } catch (e) { return e.message; } })();
              // a second condition, then delete the first
              q('.addcond').click();
              out.two = events[events.length - 1].conditions.length;
              q('.conds').children[0].querySelector('.del').click();
              out.afterDel = events[events.length - 1].conditions.map(c => c.max_width);
              q('.conds').children[0].querySelector('.del').click();
              out.noneLeft = !('conditions' in events[events.length - 1]);
              // other kinds of condition are kept, not edited
              ed.setConfig({type: 'custom:horizontal-scroller-card', cards: [{type: 'a'}], conditions: [{condition: 'state', entity: 'x'}]});
              out.otherKind = [q('.conds').children.length, !!q('.conds .screenform')];
              return out;
            }"""
        )
        check("the Style group has the two multi-line CSS fields", r["style"] == [["item_style", True], ["active_item_style", True]], r["style"])
        check("the style fields are labelled and have no default text", r["styleLabels"] == ["Style of every card", "Style of the active card"] and r["styleHelperNoDefault"], r)
        check("styles are saved when set and dropped when empty", r["styleSaved"] == ["padding: 4px;", False] and r["styleDropped"], r)
        check("the scroller options have their own titled panel", r["panelHeader"] == "Scroller options for this card", r["panelHeader"])
        check("the panel is open only for a card that has options", r["panelOpenForPlain"] is False and r["panelOpenForSet"] is True, (r["panelOpenForPlain"], r["panelOpenForSet"]))
        check("a card with only options, or only visibility, opens the panel", r["panelOpenOptionsOnly"] is True and r["panelOpenVisOnly"] is True, r)
        check("visibility uses Home Assistant's editor, given the card", r["visTag"] == "hui-card-visibility-editor" and "visibility" in r["visConfig"], r["visConfig"])
        check("visibility is saved on the card and keeps the scroller options", r["visSaved"] == {"type": "b", "visibility": [{"condition": "state", "entity": "light.a", "state": "on"}], "scroller": {"width": 90}}, r["visSaved"])
        check("an empty visibility list is removed", r["visCleared"] == {"type": "b", "scroller": {"width": 90}}, r["visCleared"])
        check("no conditions at first", r["condsNone"] == 0, r["condsNone"])
        check("a new condition is valid straight away", r["condAdded"] == [{"condition": "screen", "max_width": 767, "options": {"gap": 12}}], r["condAdded"])
        check("a condition shows its screen fields and the Behavior and Appearance groups only", r["condForms"][0] == {"min_width": "", "max_width": 767, "media_query": ""} and r["condForms"][1] == '["Behavior","Appearance"]', r["condForms"])
        check("condition options start from the scroller's values", r["optGap"] == 12, r["optGap"])
        check("only changed options are saved in a condition", r["condOptions"] == {"gap": 8, "fade": "both"}, r["condOptions"])
        check("setting an option back to the scroller's value drops it, keeping at least one", r["condBackToBase"] == {"gap": 8}, r["condBackToBase"])
        check("a condition keeps its last option even when it matches the scroller", r["condLastOption"] == {"gap": 12}, r["condLastOption"])
        check("the card's own editor is shown the card without a removed visibility", "visibility" not in r["cardEditorSees"], r["cardEditorSees"])
        check("screen fields are saved as numbers or text, empty ones dropped", r["condScreen"] == {"condition": "screen", "min_width": 400, "media_query": "(orientation: landscape)"}, r["condScreen"])
        check("the last width or query cannot be cleared", r["condLastKept"], r)
        check("the card accepts the conditions the editor writes", r["cardAccepts"] is True, r["cardAccepts"])
        check("conditions can be added and deleted", r["two"] == 2 and r["afterDel"] == [767] and r["noneLeft"], (r["two"], r["afterDel"], r["noneLeft"]))
        check("a condition that is not a screen one is kept but not edited", r["otherKind"] == [1, False], r["otherKind"])

        # Width: a scroller in a half-width cell must not grow to its content's width.
        for name, css, child in [
            ("plain 1fr columns", "display:grid;grid-template-columns:1fr 1fr;gap:10px", ""),
            ("a flex row", "display:flex;gap:10px", "flex:1 1 0"),
        ]:
            widths = page.evaluate(
                """async ([css, child]) => {
                  const host = document.getElementById('host'); host.innerHTML = ''; host.style.cssText = 'width:800px;margin:0;' + css;
                  for (let i = 0; i < 2; i++) {
                    const wrap = document.createElement('div'); if (child) wrap.style.cssText = child;
                    const card = document.createElement('horizontal-scroller-card');
                    card.setConfig({ cards: Array.from({length: 10}, (_, k) => ({ type: 'x', text: 'i' + k, w: 120, h: 60 })) });
                    wrap.appendChild(card); host.appendChild(wrap);
                  }
                  await new Promise(r => setTimeout(r, 200));
                  return [...host.children].map(c => Math.round(c.getBoundingClientRect().width));
                }""",
                [css, child],
            )
            check(f"half-width cell stays half width in {name}", all(abs(w - 395) <= 2 for w in widths), widths)
        page.evaluate("document.getElementById('host').style.cssText = ''")

        # 17. Adding a card when Home Assistant has not defined hui-card-picker yet (the real situation).
        for lazy in (True, False):
            p2 = browser.new_page(viewport={"width": 700, "height": 500})
            p2.goto(harness)
            r = p2.evaluate(
                """async (lazy) => {
                  customElements.define('hui-card-element-editor', class extends HTMLElement {
                    set value(v) { this._v = v; }
                    toggleMode() {}
                  });
                  window.loadCardHelpers = async () => ({
                    createCardElement: async () => {
                      const el = document.createElement('div');
                      el.constructor.getConfigElement = async () => {
                        if (lazy) customElements.define('hui-card-picker', class extends HTMLElement {
                          pick(config) { this.dispatchEvent(new CustomEvent('config-changed', {detail: {config}})); }
                        });
                      };
                      return el;
                    },
                  });
                  const ed = document.createElement('horizontal-scroller-card-editor');
                  document.body.appendChild(ed);
                  const events = [];
                  ed.addEventListener('config-changed', e => events.push(e.detail.config));
                  ed.setConfig({type: 'custom:horizontal-scroller-card', cards: [{type: 'a'}]});
                  const q = (s) => ed.shadowRoot.querySelector(s);
                  q('.tab.add').click();
                  const out = {};
                  await new Promise(r => setTimeout(r, lazy ? 300 : 3400));
                  out.formHidden = getComputedStyle(q('.optpanel')).display === 'none';
                  out.picker = !!q('hui-card-picker');
                  out.typeInput = !!q('.typeinput');
                  if (lazy) q('hui-card-picker').pick({type: 'c'});
                  else { q('.typeinput').value = 'custom:entity-control-card'; q('.typeadd').click(); }
                  await new Promise(r => setTimeout(r, 100));
                  out.cards = events.length ? events[events.length - 1].cards : null;
                  out.formShownAfter = getComputedStyle(q('.optpanel')).display !== 'none';
                  return out;
                }""",
                lazy,
            )
            tag = "late-defined picker" if lazy else "no picker"
            check(f"adding a card hides the width and path fields ({tag})", r["formHidden"], r)
            if lazy:
                check("the picker is loaded on demand and shown", r["picker"], r)
                check("a card picked from it is added", r["cards"] == [{"type": "a"}, {"type": "c"}], r["cards"])
            else:
                check("without a picker the card type can be typed", r["typeInput"] and r["cards"] == [{"type": "a"}, {"type": "custom:entity-control-card"}], r)
            check(f"the fields come back for the new card ({tag})", r["formShownAfter"], r)
            p2.close()

        # The spacer is the same on every row, whether or not the row fits.
        r = page.evaluate(
            """async () => {
              const host = document.getElementById('host'); host.innerHTML = ''; host.style.cssText = 'width:900px';
              const out = {};
              for (const [label, n, w] of [['fits', 3, 900], ['tight', 3, 520], ['overflows', 8, 560]]) {
                host.innerHTML = ''; host.style.width = w + 'px';
                const card = document.createElement('horizontal-scroller-card');
                card.setConfig({cards: Array.from({length: n}, (_, k) => ({type: 'x', text: 'i' + k, w: 150, h: 60, scroller: {width: 150}})), fade: 'both', fade_width: 75, keep_spacers: true, gesture: 'edges', background: false});
                host.appendChild(card); await new Promise(r => setTimeout(r, 250));
                const sr = card.shadowRoot;
                out[label] = [sr.querySelector('.spacer.start').style.width, sr.querySelector('.spacer.end').style.width, card._overflowing];
              }
              host.style.cssText = '';
              return out;
            }"""
        )
        check("the spacer is fade_width minus gap on every row", all(r[k][0] == "67px" and r[k][1] == "67px" for k in ("fits", "tight", "overflows")), r)
        check("only the row that does not fit counts as overflowing", r["fits"][2] is False and r["overflows"][2] is True, r)
        check("a row whose cards fit but not with the left spacer counts as overflowing, like any other row", r["tight"][2] is True, r)

        # The same fade on the right for the same cell, whatever the card widths: cards that fit only without
        # the spacer get the fade just as a longer row does.
        r = page.evaluate(
            """async () => {
              const host = document.getElementById('host'); host.style.cssText = 'width:520px';
              const out = {};
              for (const [label, widths] of [['three', [150, 150, 150]], ['eight', [150, 150, 150, 150, 150, 150, 150, 150]]]) {
                host.innerHTML = '';
                const card = document.createElement('horizontal-scroller-card');
                card.setConfig({cards: widths.map((w, k) => ({type: 'x', text: 'i' + k, w, h: 60, scroller: {width: w}})), fade: 'both', fade_width: 75, keep_spacers: true, gesture: 'edges', background: false});
                host.appendChild(card); await new Promise(r => setTimeout(r, 250));
                const items = [...card.shadowRoot.querySelectorAll('.item')];
                const cut = items.filter(i => i.getBoundingClientRect().right > host.getBoundingClientRect().right - 75);
                out[label] = [card._overflowing, cut.length > 0 && cut.every(i => !!(i.style.maskImage || i.style.webkitMaskImage))];
              }
              host.style.cssText = '';
              return out;
            }"""
        )
        check("the right fade appears whenever a card reaches the edge, with few cards or many", r["three"] == [True, True] and r["eight"] == [True, True], r)

        browser.close()
    server.shutdown()

    print()
    if failures:
        print(f"{len(failures)} FAILED: " + "; ".join(failures))
        sys.exit(1)
    print("all passed")


if __name__ == "__main__":
    run()
