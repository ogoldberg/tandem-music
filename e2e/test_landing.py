"""LAND.1: the landing page at /welcome loads under the Content-Security-Policy with no console or
policy error, fits a phone without sideways scroll, and its two actions open the studio and the
capture page. The studio stays at /."""
import pytest


def watch(page):
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
    return errors


@pytest.mark.parametrize("width,height", [(390, 844), (1440, 900)])
def test_the_landing_page_loads_clean_and_fits(page, server_url, width, height):
    errors = watch(page)
    page.set_viewport_size({"width": width, "height": height})
    response = page.goto(server_url + "/welcome")
    assert response.status == 200
    policy = response.headers["content-security-policy"]
    assert "script-src 'self'" in policy and "sha256-" not in policy  # the page has no script
    assert page.locator("h1").count() == 1 and page.locator("h1").is_visible()
    assert page.locator("script").count() == 0
    for anchor in ("built", "status", "coming"):
        assert page.locator(f"section#{anchor} h2").count() == 1
    # what is coming is a section of its own, after what is built
    assert page.evaluate("document.getElementById('built').compareDocumentPosition(document.getElementById('coming')) & 4")
    # Make it feel (MOOD.1, MOOD.2) and Make it a song (GROW.7) are in the app, so they are only under what is built;
    # the hum read against its own pitch (HUM.3) is in review, so it is only under what is coming
    for name in ("Make it feel", "Make it a song"):
        assert page.locator("#built").get_by_text(name).count() == 1, name
        assert page.locator("#coming").get_by_text(name).count() == 0, name
    assert page.locator("#built").get_by_text("sinking hum").count() == 0
    assert page.locator("#coming").get_by_text("sinking hum").count() == 1
    assert page.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth")
    for action in ("#open-studio", "#open-capture"):
        box = page.locator(action).bounding_box()
        assert box and box["height"] >= 44 and box["y"] + box["height"] <= height, (action, box)
    assert not errors, errors


def test_the_two_actions_open_the_studio_and_the_capture_page(page, server_url):
    errors = watch(page)
    page.goto(server_url + "/welcome")
    page.click("#open-studio")
    page.wait_for_url(server_url + "/")
    page.wait_for_function("document.getElementById('notecount').textContent !== ''")  # the studio started
    page.goto(server_url + "/welcome")
    page.click("#open-capture")
    page.wait_for_url(server_url + "/capture")
    page.wait_for_function("document.getElementById('record') && !document.getElementById('record').disabled")
    assert not errors, errors
