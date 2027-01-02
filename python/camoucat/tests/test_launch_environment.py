"""Regression tests for per-launch environment isolation."""

import copy
import json
import os

import pytest

from camoucore.camoucat import utils


@pytest.fixture
def isolated_launch_dependencies(monkeypatch):
    """Keep launch_options focused on environment assembly, without a browser."""
    monkeypatch.setattr(utils, "add_default_addons", lambda *args, **kwargs: None)
    monkeypatch.setattr(utils, "generate_fingerprint", lambda *args, **kwargs: object())
    monkeypatch.setattr(utils, "from_fpgen", lambda *args, **kwargs: {})
    monkeypatch.setattr(utils, "get_screen_cons", lambda *args, **kwargs: None)
    monkeypatch.setattr(utils, "_generate_random_font_subset", lambda *args, **kwargs: [])
    monkeypatch.setattr(utils, "draw_voice_config", lambda *args, **kwargs: {"voices": []})
    monkeypatch.setattr(utils, "fix_navigator_arch", lambda *args: None)
    monkeypatch.setattr(utils, "follow_baseline_protection", lambda *args: None)
    monkeypatch.setattr(utils, "clamp_window_dimensions", lambda *args: None)
    monkeypatch.setattr(utils, "set_media_devices_defaults", lambda *args, **kwargs: None)
    monkeypatch.setattr(utils, "installed_verstr", lambda: "152.0.4-beta.28")
    monkeypatch.setattr(utils, "validate_config", lambda *args, **kwargs: None)
    monkeypatch.setattr(utils, "get_env_vars", lambda *args, **kwargs: {})
    monkeypatch.setattr(utils, "launch_path", lambda: "/test/camoucat")


def _launch_with_virtual_display(**kwargs):
    return utils.launch_options(
        virtual_display=":4242",
        headless=True,
        block_webgl=True,
        i_know_what_im_doing=True,
        **kwargs,
    )


def test_virtual_display_does_not_mutate_process_environment(
    monkeypatch, isolated_launch_dependencies
):
    monkeypatch.delenv("DISPLAY", raising=False)
    monkeypatch.setenv("GDK_BACKEND", "wayland")
    monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    monkeypatch.setenv("MOZ_ENABLE_WAYLAND", "1")
    keys = ("DISPLAY", "GDK_BACKEND", "WAYLAND_DISPLAY", "MOZ_ENABLE_WAYLAND")
    before = {key: os.environ.get(key) for key in keys}

    options = _launch_with_virtual_display()

    assert {key: os.environ.get(key) for key in keys} == before
    assert options["env"]["DISPLAY"] == ":4242"
    assert options["env"]["GDK_BACKEND"] == "x11"
    assert "WAYLAND_DISPLAY" not in options["env"]
    assert options["env"]["MOZ_ENABLE_WAYLAND"] == "0"


def test_virtual_display_does_not_mutate_caller_environment(
    isolated_launch_dependencies,
):
    caller_env = {
        "UNCHANGED": "value",
        "GDK_BACKEND": "wayland",
        "WAYLAND_DISPLAY": "wayland-0",
        "MOZ_ENABLE_WAYLAND": "1",
    }
    before = caller_env.copy()

    options = _launch_with_virtual_display(env=caller_env)

    assert caller_env == before
    assert options["env"]["UNCHANGED"] == "value"
    assert options["env"]["DISPLAY"] == ":4242"
    assert options["env"]["GDK_BACKEND"] == "x11"
    assert "WAYLAND_DISPLAY" not in options["env"]
    assert options["env"]["MOZ_ENABLE_WAYLAND"] == "0"



def test_launch_does_not_mutate_caller_inputs(monkeypatch, isolated_launch_dependencies):
    """A caller's mappings, reused for a second launch, must not carry the first
    launch's identity in. The first launch's webGl:vendor left in a reused config
    read as a GPU the caller named, so the second launch covered its canvas."""
    monkeypatch.setattr(utils, "add_default_addons", lambda addons, *_: addons.append("/default-addon"))
    monkeypatch.setattr(utils, "confirm_paths", lambda paths: None)
    inputs = {
        "config": {"navigator.userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"},
        "firefox_user_prefs": {"caller.pref": 1},
        "args": ["-caller-arg"],
        "addons": ["/caller-addon"],
    }
    before = copy.deepcopy(inputs)

    options = utils.launch_options(block_webgl=True, i_know_what_im_doing=True, **inputs)

    assert inputs == before
    assert options["firefox_user_prefs"]["caller.pref"] == 1

class TestFontFallbackAsyncPref:
    """Per-character font fallback must not skip families whose
    charmap is not loaded yet.

    Gecko's GlobalFontFallback walks the shared font list for a family covering
    the character; in a content process with async fallback on it hits the
    `!family.IsFullyInitialized()` branch, schedules a cmap load and SKIPS the
    family, so the first measurement of a character only one bundled family
    provides returns the primary family's .notdef. Linux takes that path for
    every fallback (UseCmapsDuringSystemFallback), so the font-hijacker change
    that restored this on macOS cannot reach it there.

    macOS must NOT get the pref: it uses the CoreText fallback, and forcing the
    synchronous scan changed the face picked for U+1E9E in Futura (stock 21.733
    -> 27.267), measured on a real Mac mini.
    """

    PREF = "gfx.font_rendering.fallback.async"

    def _prefs_for(self, ua, isolated):
        return utils.launch_options(
            config={"navigator.userAgent": ua},
            i_know_what_im_doing=True,
        )["firefox_user_prefs"]

    def test_linux_disables_async_font_fallback(self, isolated_launch_dependencies):
        prefs = self._prefs_for("Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0", None)
        assert prefs[self.PREF] is False

    def test_macos_keeps_async_font_fallback(self, isolated_launch_dependencies, monkeypatch):
        monkeypatch.setattr(utils, "_host_os_key", lambda: "mac")
        prefs = self._prefs_for(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:152.0) Gecko/20100101 Firefox/152.0", None
        )
        assert self.PREF not in prefs

    def test_windows_keeps_async_font_fallback(self, isolated_launch_dependencies, monkeypatch):
        monkeypatch.setattr(utils, "_host_os_key", lambda: "win")
        prefs = self._prefs_for(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0", None
        )
        assert self.PREF not in prefs

    def test_caller_pref_wins(self, isolated_launch_dependencies):
        prefs = utils.launch_options(
            config={"navigator.userAgent": "Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0"},
            firefox_user_prefs={"gfx.font_rendering.fallback.async": True},
            i_know_what_im_doing=True,
        )["firefox_user_prefs"]
        assert prefs[self.PREF] is True


class TestUiLocaleFollowsIntlLocale:
    """The packaged browser locale must follow the spoofed Intl locale.

    With locale="fr-FR" and the browser left on en-US, Intl formatting went
    French while input.validationMessage and XML parse errors stayed English --
    a mix no real Firefox produces. Packages now bake in the language packs;
    intl.locale.requested selects one, and must always be set because an empty
    value would follow the host OS locale.
    """

    PREF = "intl.locale.requested"
    UA = "Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0"

    def _prefs(self, **kwargs):
        return utils.launch_options(
            config={"navigator.userAgent": self.UA, **kwargs.pop("config", {})},
            i_know_what_im_doing=True,
            **kwargs,
        )["firefox_user_prefs"]

    def test_default_identity_pins_en_us(self, isolated_launch_dependencies):
        assert self._prefs()[self.PREF] == "en-US"

    def test_spoofed_locale_selects_matching_ui_locale(self, isolated_launch_dependencies):
        # handle_locale adds the likely script; Gecko's filtering negotiation
        # treats a packaged "fr" as a range, so fr-Latn-FR still selects fr.
        assert self._prefs(locale="fr-FR")[self.PREF] == "fr-Latn-FR"
        assert self._prefs(locale="pt-BR")[self.PREF] == "pt-Latn-BR"

    def test_first_of_several_locales_wins(self, isolated_launch_dependencies):
        assert self._prefs(locale="de-DE, en-US")[self.PREF] == "de-Latn-DE"

    def test_geoip_style_config_locale_is_used(self, isolated_launch_dependencies):
        config = {"locale:language": "ja", "locale:region": "JP"}
        assert self._prefs(config=config)[self.PREF] == "ja-JP"

    def test_script_subtag_is_kept(self, isolated_launch_dependencies):
        config = {"locale:language": "zh", "locale:script": "Hant", "locale:region": "TW"}
        assert self._prefs(config=config)[self.PREF] == "zh-Hant-TW"

    def test_caller_pref_wins(self, isolated_launch_dependencies):
        prefs = self._prefs(locale="fr-FR", firefox_user_prefs={self.PREF: "de"})
        assert prefs[self.PREF] == "de"


class TestToggleSettingsAreWrittenBothWays:
    """Fresh profiles omit off toggles; persistent profiles clear old values."""

    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"
    TOGGLES = [
        ("block_webrtc", "media.peerconnection.enabled", True, False),
        ("block_images", "permissions.default.image", 1, 2),
        ("disable_coop", "browser.tabs.remote.useCrossOriginOpenerPolicy", True, False),
    ]

    def _prefs(self, **kwargs):
        return utils.launch_options(
            config={"navigator.userAgent": self.UA}, i_know_what_im_doing=True, **kwargs
        )["firefox_user_prefs"]

    @pytest.mark.parametrize("flag, pref, stock, toggled", TOGGLES)
    def test_off_writes_nothing_as_stock_does(self, isolated_launch_dependencies, flag, pref, stock, toggled):
        assert pref not in self._prefs()

    @pytest.mark.parametrize("flag, pref, stock, toggled", TOGGLES)
    def test_off_clears_a_value_an_earlier_launch_left(self, isolated_launch_dependencies, tmp_path,
                                                       flag, pref, stock, toggled):
        (tmp_path / "prefs.js").write_text(f'user_pref("{pref}", {json.dumps(toggled)});\n')
        assert utils.saved_pref(str(tmp_path), pref) == toggled
        prefs = {}
        utils.set_toggle_pref(prefs, pref, False, stock, toggled, str(tmp_path))
        assert prefs == {pref: stock}
        (tmp_path / "prefs.js").write_text(f'user_pref("{pref}", {json.dumps(stock)});\n')
        prefs = {}
        utils.set_toggle_pref(prefs, pref, False, stock, toggled, str(tmp_path))
        assert prefs == {}

    @pytest.mark.parametrize("flag, pref, stock, toggled", TOGGLES)
    def test_on_writes_the_toggled_value(self, isolated_launch_dependencies, flag, pref, stock, toggled):
        assert self._prefs(**{flag: True})[pref] == toggled

    @pytest.mark.parametrize("flag, pref, stock, toggled", TOGGLES)
    def test_caller_pref_wins(self, isolated_launch_dependencies, flag, pref, stock, toggled):
        assert self._prefs(firefox_user_prefs={pref: toggled})[pref] == toggled


class TestCustomFontsOnlyWarning:
    UA = "Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0"
    TEXT = "Disabling OS-specific fonts"

    def _launch(self, **kwargs):
        return utils.launch_options(
            config={"navigator.userAgent": self.UA}, fonts=["Arial"], custom_fonts_only=True, **kwargs
        )

    def test_the_flag_silences_it(self, isolated_launch_dependencies, recwarn):
        self._launch(i_know_what_im_doing=True)
        assert not [w for w in recwarn if self.TEXT in str(w.message)]

    def test_without_the_flag_it_warns_and_names_the_flag(self, isolated_launch_dependencies):
        with pytest.warns(utils.LeakWarning, match=r"Disabling OS-specific fonts[\s\S]*i_know_what_im_doing=True"):
            self._launch()


class TestGeoipIPv6:
    """Without a proxy, sites reach this host over IPv6 when it has an address.

    network.dns.disableIPv6 used to be set for every IPv4 geoip address, which
    broke IPv6-only sites (daijro/camoucat#849) while IPv6 literals still
    connected. IPv6 is now kept when the host's address geolocates where the
    identity does; otherwise network:ipv4Only makes the browser behave as on an
    IPv4-only network.
    """

    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"
    IPV4 = "203.0.113.7"
    HERE = {"timezone": "America/Chicago", "locale:region": "US"}
    PLACES = {
        IPV4: HERE,
        "2001:db8::1": HERE,
        "2001:db8::2": {"timezone": "Europe/Berlin", "locale:region": "DE"},
    }

    def _launch(self, monkeypatch, host_ipv6, config=None, **kwargs):
        class Location:
            def __init__(self, config):
                self.config = config

            def as_config(self):
                return dict(self.config)

        def geolocate(ip, **kwargs):
            if ip not in self.PLACES:
                raise utils.UnknownIPLocation(ip)
            return Location(self.PLACES[ip])

        sent = {}
        monkeypatch.setattr(utils, "geoip_allowed", lambda: None)
        monkeypatch.setattr(utils, "get_geolocation", geolocate)
        monkeypatch.setattr(utils, "public_ipv6", host_ipv6 if callable(host_ipv6) else lambda: host_ipv6)
        monkeypatch.setattr(utils, "get_env_vars", lambda config, *args, **kwargs: sent.update(config) or {})
        prefs = utils.launch_options(
            config={"navigator.userAgent": self.UA, **(config or {})}, **kwargs
        )["firefox_user_prefs"]
        assert "network.dns.disableIPv6" not in prefs
        return sent

    def test_ipv6_in_the_same_place_is_kept(self, monkeypatch, isolated_launch_dependencies):
        sent = self._launch(monkeypatch, "2001:db8::1", geoip=self.IPV4)
        assert "network:ipv4Only" not in sent
        assert sent["webrtc:ipv4"] == self.IPV4

    def test_the_callers_coordinates_win_over_the_ips(self, monkeypatch, isolated_launch_dependencies):
        at_the_ip = {**self.HERE, "geolocation:latitude": 41.9, "geolocation:longitude": -87.6}
        monkeypatch.setitem(self.PLACES, self.IPV4, at_the_ip)
        mine = {"geolocation:latitude": 41.8, "geolocation:longitude": -87.7}
        sent = self._launch(monkeypatch, None, config=mine, geoip=self.IPV4)
        assert {key: sent[key] for key in mine} == mine
        assert sent["timezone"] == self.HERE["timezone"]

    def test_no_ipv6_route_is_an_ipv4_only_network(self, monkeypatch, isolated_launch_dependencies):
        sent = self._launch(monkeypatch, None, geoip=self.IPV4)
        assert sent["network:ipv4Only"] is True
        assert "webrtc:hostipv6" not in sent  # the browser does not read it

    @pytest.mark.parametrize("host_ipv6", ["2001:db8::2", "2001:db8::3"], ids=["elsewhere", "unknown"])
    def test_ipv6_that_disagrees_is_dropped_with_a_warning(
        self, monkeypatch, isolated_launch_dependencies, host_ipv6
    ):
        with pytest.warns(utils.LeakWarning, match="IPv6 address geolocates somewhere other"):
            sent = self._launch(monkeypatch, host_ipv6, geoip=self.IPV4)
        assert sent["network:ipv4Only"] is True

    def test_a_real_proxy_places_the_identity_at_its_exit(self, monkeypatch, isolated_launch_dependencies):
        asked = []
        monkeypatch.setattr(utils, "ALLOW_GEOIP", True)
        monkeypatch.setattr(utils, "public_ip", lambda proxy=None: asked.append(proxy) or self.IPV4)
        sent = self._launch(monkeypatch, None, proxy={"server": "http://proxy.example.com:3128"})
        assert asked and asked[0] and "proxy.example.com" in asked[0]  # looked up through the proxy
        assert sent["timezone"] == "America/Chicago" and sent["webrtc:ipv4"] == self.IPV4

    def test_geoip_false_keeps_a_proxied_launch_unlocated(self, monkeypatch, isolated_launch_dependencies):
        monkeypatch.setattr(utils, "ALLOW_GEOIP", True)
        monkeypatch.setattr(utils, "public_ip", lambda proxy=None: pytest.fail("geoip=False must not look up"))
        with pytest.warns(utils.LeakWarning):
            sent = self._launch(monkeypatch, None, geoip=False, proxy={"server": "http://proxy.example.com:3128"})
        assert "timezone" not in sent

    @pytest.mark.parametrize(
        "server, warns",
        [("http://proxy.example:3128", True), ("proxy.example:3128", True), ("https://proxy.example:443", True),
         ("socks5://proxy.example:1080", False)],
    )
    def test_an_http_proxy_warns_that_it_carries_no_udp(self, monkeypatch, isolated_launch_dependencies, server, warns):
        import warnings

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            self._launch(monkeypatch, None, geoip=False, proxy={"server": server})
        no_udp = [w for w in caught if "carries no UDP" in str(w.message)]
        assert bool(no_udp) is warns
        assert all("socks5://" in str(w.message) for w in no_udp)

    def test_proxy_leaves_ipv6_alone(self, monkeypatch, isolated_launch_dependencies):
        def no_lookup():
            raise AssertionError("the host's IPv6 address is not what a proxied site sees")

        sent = self._launch(
            monkeypatch, no_lookup, geoip=self.IPV4, proxy={"server": "http://127.0.0.1:3128"}
        )
        assert "network:ipv4Only" not in sent

    def test_ipv6_identity_leaves_ipv6_alone(self, monkeypatch, isolated_launch_dependencies):
        sent = self._launch(monkeypatch, None, geoip="2001:db8::1")
        assert "network:ipv4Only" not in sent
        assert sent["webrtc:ipv6"] == "2001:db8::1"
        assert "webrtc:hostipv6" not in sent  # the browser does not read it


class TestCallersLocaleIsOneUnit:
    """A caller's locale replaces geoip's language, region and script together.

    geoip's US draw carries locale:script Latn. A caller's locale="zh-TW" (no
    default script) kept it, and the launch asked for zh-Latn-TW, a tag no
    Firefox reports; a caller's own locale:language and locale:region got it
    added too. Ported from lang315/camoufox 00f8afc8f (#557).
    """

    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"
    IPV4 = "203.0.113.7"
    US = {"timezone": "America/Chicago", "locale:language": "en", "locale:region": "US", "locale:script": "Latn"}

    def _launch(self, monkeypatch, config=None, **kwargs):
        class Location:
            def as_config(_self):
                return dict(self.US)

        sent = {}
        monkeypatch.setattr(utils, "geoip_allowed", lambda: None)
        monkeypatch.setattr(utils, "get_geolocation", lambda ip, **kw: Location())
        monkeypatch.setattr(utils, "public_ipv6", lambda: None)
        monkeypatch.setattr(utils, "get_env_vars", lambda config, *args, **kw: sent.update(config) or {})
        prefs = utils.launch_options(
            config={"navigator.userAgent": self.UA, **(config or {})}, geoip=self.IPV4,
            i_know_what_im_doing=True, **kwargs
        )["firefox_user_prefs"]
        return sent, prefs["intl.locale.requested"]

    def test_a_locale_without_a_default_script_drops_geoips(self, monkeypatch, isolated_launch_dependencies):
        sent, requested = self._launch(monkeypatch, locale="zh-TW")
        assert "locale:script" not in sent
        assert requested == "zh-TW"

    def test_a_callers_locale_keys_get_none_of_geoips(self, monkeypatch, isolated_launch_dependencies):
        sent, requested = self._launch(monkeypatch, config={"locale:language": "zh", "locale:region": "TW"})
        assert "locale:script" not in sent
        assert requested == "zh-TW"

    def test_geoips_locale_is_kept_whole_without_one_of_the_callers(self, monkeypatch, isolated_launch_dependencies):
        sent, requested = self._launch(monkeypatch)
        assert sent["locale:script"] == "Latn"
        assert requested == "en-Latn-US"


class TestPrefsReachStartup:
    """Launcher prefs must be readable by camoucat.cfg at startup.

    Playwright's non-persistent launch writes no user.js, so firefox_user_prefs
    only arrived via juggler after startup; intl.locale.requested lost the race
    against Gecko's pre-created string bundles on Windows.
    """

    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"

    def test_prefs_are_passed_as_env(self, isolated_launch_dependencies):

        opts = utils.launch_options(config={"navigator.userAgent": self.UA}, locale="fr-FR", i_know_what_im_doing=True)
        chunks = sorted((k for k in opts["env"] if k.startswith("CAMOU_PREFS_")), key=lambda k: int(k.rsplit("_", 1)[1]))
        assert chunks and chunks[0] == "CAMOU_PREFS_1"
        prefs = json.loads("".join(opts["env"][k] for k in chunks))
        assert prefs == opts["firefox_user_prefs"]
        assert prefs["intl.locale.requested"] == "fr-Latn-FR"

    def test_large_prefs_are_chunked_in_order(self, monkeypatch):

        monkeypatch.setattr(utils, "OS_NAME", "win")
        prefs = {f"camoufox.test.pref{i}": "x" * 50 for i in range(200)}
        env = utils.get_pref_env_vars(prefs)
        assert len(env) > 1 and all(len(v) <= 2047 for v in env.values())
        joined = "".join(env[f"CAMOU_PREFS_{i}"] for i in range(1, len(env) + 1))
        assert json.loads(joined) == prefs

    def test_no_prefs_no_env(self):
        assert utils.get_pref_env_vars({}) == {}


class TestWindowsScrollbarsFollowVersion:
    """Windows 11 draws overlay scrollbars by default (stock 152.0.4 on Win11: 0 px),
    Windows 10 classic 17 px ones; the identity's font draw decides the version."""

    PREF = "ui.useOverlayScrollbars"
    WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"

    def _prefs(self, fonts, ua=None):
        return utils.launch_options(
            config={"navigator.userAgent": ua or self.WIN_UA, "fonts": fonts},
            i_know_what_im_doing=True,
        )["firefox_user_prefs"]

    def test_windows_11_fonts_get_overlay(self, isolated_launch_dependencies):
        assert self._prefs(["Arial", "Segoe UI Variable Text"])[self.PREF] == 1

    def test_windows_10_fonts_get_classic(self, isolated_launch_dependencies):
        assert self._prefs(["Arial", "Segoe UI", "Calibri"])[self.PREF] == 0

    def test_windows_10_with_sans_serif_collection_gets_classic(self, isolated_launch_dependencies):
        # A Windows 10 update ships Sans Serif Collection: 16% of real Windows
        # Firefox font lists have it without any Windows 11 family.
        assert self._prefs(["Arial", "Segoe UI", "Sans Serif Collection"])[self.PREF] == 0

    def test_other_oses_overlay(self, isolated_launch_dependencies):
        ua = "Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0"
        assert self._prefs(["DejaVu Sans"], ua=ua)[self.PREF] == 1


class TestColourSchemeOfAnotherOs:
    """An identity of another OS reads light in a window and headless alike; on
    its own OS the browser follows the desktop, as stock does."""

    PREF = "ui.systemUsesDarkTheme"
    WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"

    def _prefs(self, monkeypatch, host, **options):
        monkeypatch.setattr(utils, "_host_os_key", lambda: host)
        return utils.launch_options(
            config={"navigator.userAgent": self.WIN_UA},
            i_know_what_im_doing=True,
            **options,
        )["firefox_user_prefs"]

    def test_another_os_is_light(self, monkeypatch, isolated_launch_dependencies):
        assert self._prefs(monkeypatch, "lin")[self.PREF] == 0

    def test_own_os_follows_the_desktop(self, monkeypatch, isolated_launch_dependencies):
        assert self.PREF not in self._prefs(monkeypatch, "win")

    def test_caller_pref_wins(self, monkeypatch, isolated_launch_dependencies):
        prefs = self._prefs(monkeypatch, "lin", firefox_user_prefs={self.PREF: 1})
        assert prefs[self.PREF] == 1


class TestHeadlessLinuxReadsTheDesktop:
    """Headless Firefox on Linux has no GTK, so its look-and-feel is stand-ins (Firefox blue accent,
    'sans-serif' system font, a 4 px drag threshold). A headless Linux identity reads the ui.* prefs
    stock reads on Ubuntu GNOME instead (headless-desktop.json); headed, GTK gives the desktop's."""

    LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64; rv:159.0) Gecko/20100101 Firefox/159.0"
    WIN_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:159.0) Gecko/20100101 Firefox/159.0"

    def _prefs(self, monkeypatch, headless, ua=None, host="lin", **kwargs):
        monkeypatch.setattr(utils, "_host_os_key", lambda: host)
        return utils.launch_options(config={"navigator.userAgent": ua or self.LINUX_UA}, headless=headless,
                                    i_know_what_im_doing=True, **kwargs)["firefox_user_prefs"]

    def test_headless_linux_identity_reads_ubuntu_gnome(self, monkeypatch, isolated_launch_dependencies):
        prefs = self._prefs(monkeypatch, True)
        for pref, value in utils.HEADLESS_DESKTOP["lin"]["prefs"].items():
            assert prefs[pref] == value, pref
        assert prefs["ui.accentcolor"] == "rgb(233, 84, 32)"
        assert prefs["ui.font.menu"] == "Ubuntu Sans" and prefs["ui.dragThresholdX"] == 8

    def test_a_callers_pref_wins(self, monkeypatch, isolated_launch_dependencies):
        prefs = self._prefs(monkeypatch, True, firefox_user_prefs={"ui.accentcolor": "#3584e4"})
        assert prefs["ui.accentcolor"] == "#3584e4"

    def test_headed_and_other_hosts_and_identities_are_left_alone(self, monkeypatch, isolated_launch_dependencies):
        for headless, ua, host in ((False, None, "lin"), (True, self.WIN_UA, "lin"), (True, None, "win")):
            prefs = self._prefs(monkeypatch, headless, ua=ua, host=host)
            # This fork gives a Windows identity Windows's own accent (launcher-constants.json),
            # so the check is that none gets GNOME's, not that none has an accent at all.
            gnome = utils.HEADLESS_DESKTOP["lin"]["prefs"]
            assert prefs.get("ui.accentcolor") != gnome["ui.accentcolor"], (headless, ua, host)
            assert prefs.get("ui.dragThresholdX") != gnome["ui.dragThresholdX"], (headless, ua, host)

    def test_a_virtual_display_has_no_desktop_either(self, monkeypatch, isolated_launch_dependencies):
        gnome = utils.HEADLESS_DESKTOP["lin"]["prefs"]
        prefs = self._prefs(monkeypatch, False, virtual_display=":99")
        assert {pref: prefs[pref] for pref in gnome} == gnome
        windows = self._prefs(monkeypatch, False, ua=self.WIN_UA, virtual_display=":99")
        assert windows.get("ui.accentcolor") != gnome["ui.accentcolor"]

    def test_a_windows_identity_starts_a_drag_as_windows_does(self, monkeypatch, isolated_launch_dependencies):
        """nsLookAndFeel on Windows: SM_CXDRAG - 1, so a drag starts at the fourth pixel."""
        prefs = self._prefs(monkeypatch, True, ua=self.WIN_UA)
        assert (prefs["ui.dragThresholdX"], prefs["ui.dragThresholdY"]) == (3, 3)
        assert "ui.dragThresholdX" not in self._prefs(monkeypatch, True, ua=self.WIN_UA, host="win")


class TestNativeWindowsVariantFonts:
    """A native Windows identity claims the Win11 font variant iff the host has it."""

    def test_native_windows_11_host_claims_variant(self, monkeypatch):
        from camoucore.camoucat import fingerprints as fp
        monkeypatch.setattr(fp, "_host_has_variant_fonts", lambda target_os: True)
        fonts = fp._generate_random_font_subset("windows", seed=1, native=True)
        assert fp.WINDOWS_11_MARKER_FONTS <= set(fonts)

    def test_native_windows_10_host_does_not(self, monkeypatch):
        from camoucore.camoucat import fingerprints as fp
        monkeypatch.setattr(fp, "_host_has_variant_fonts", lambda target_os: False)
        fonts = fp._generate_random_font_subset("windows", seed=1, native=True)
        assert not (fp.WINDOWS_11_MARKER_FONTS & set(fonts))

    def test_non_windows_hosts_never_report_variant(self):
        from camoucore.camoucat import fingerprints as fp
        assert fp._host_has_variant_fonts("linux") is False
        assert fp._host_has_variant_fonts("macos") is False


class _Usage:
    """shutil.disk_usage's namedtuple, with only `total` filled in."""

    def __init__(self, total):
        self.total = total
        self.used = 0
        self.free = total


class TestStorageQuotaFollowsHostDisk:
    """The storage quota a page reads must be the host's, not a constant.

    Gecko derives navigator.storage.estimate().quota from the disk: the
    temporary-storage limit is GetDiskCapacity() / 2 and the group limit a page
    reads is min(that / 5, 10 GiB). camoucat.cfg used to pin the limit to
    52428800 KB -- 50 GiB, which is exactly nsRFPService::GetSpoofedStorageLimit()
    and reports 10 GiB on every host whatever its disk holds.

    Deriving it from the host keeps the shape Gecko produces (a 100 GB+ disk
    reports the 10 GiB cap, a smaller one reports capacity / 10) while ignoring
    the disk Playwright's throwaway profile happens to land on -- a tmpfs /tmp
    is a RAM-sized volume no real profile lives on.
    """

    PREF = "dom.quotaManager.temporaryStorage.fixedLimit"
    UA = "Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0"

    def _prefs(self, **kwargs):
        return utils.launch_options(
            config={"navigator.userAgent": self.UA},
            i_know_what_im_doing=True,
            **kwargs,
        )["firefox_user_prefs"]

    def test_limit_is_half_the_host_disk(self, monkeypatch, isolated_launch_dependencies):
        # 512 GiB, the way a filesystem reports it: a multiple of the block size.
        capacity = 512 * 1024**3
        monkeypatch.setattr(utils.shutil, "disk_usage", lambda _p: _Usage(capacity))
        assert self._prefs()[self.PREF] == capacity // 2 // 1024

    def test_small_disk_reports_less_than_the_cap(
        self, monkeypatch, isolated_launch_dependencies
    ):
        # A 40 GB VPS: stock reports 4 GB, not the 10 GiB cap. The old pin
        # claimed 10 GiB here, which that machine's own Firefox never says.
        capacity = 40 * 1000**3
        monkeypatch.setattr(utils.shutil, "disk_usage", lambda _p: _Usage(capacity))
        limit_kb = self._prefs()[self.PREF]
        group_limit = min(limit_kb * 1024 // 5, 10 * 1024**3)
        assert group_limit == capacity // 2 // 5
        assert group_limit < 10 * 1024**3

    def test_multi_terabyte_disk_stays_in_int32(
        self, monkeypatch, isolated_launch_dependencies
    ):
        monkeypatch.setattr(utils.shutil, "disk_usage", lambda _p: _Usage(16 * 1024**4))
        limit_kb = self._prefs()[self.PREF]
        assert limit_kb <= 2**31 - 1
        # Still above 50 GiB, so the page reads the same 10 GiB cap stock does.
        assert limit_kb * 1024 // 5 >= 10 * 1024**3

    def test_unreadable_disk_leaves_gecko_to_measure(
        self, monkeypatch, isolated_launch_dependencies
    ):
        def _raise(_p):
            raise OSError("no such device")

        monkeypatch.setattr(utils.shutil, "disk_usage", _raise)
        assert self.PREF not in self._prefs()

    def test_caller_pref_wins(self, monkeypatch, isolated_launch_dependencies):
        monkeypatch.setattr(utils.shutil, "disk_usage", lambda _p: _Usage(512 * 1024**3))
        prefs = self._prefs(firefox_user_prefs={self.PREF: 1234})
        assert prefs[self.PREF] == 1234


class TestStockMediaDefaults:
    """The host's own media features, not Playwright's emulated ones.

    Playwright emulates four media features on every context whether or not the
    caller asked: colorScheme "light", and no-preference values for
    reducedMotion / forcedColors / contrast. The page then reads those whatever
    the machine is set to -- measured 2026-09-18, headed on an Xvfb with
    GTK_THEME=Adwaita:dark: stock Firefox reported
    `(prefers-color-scheme: dark)`, camoucat reported light.

    "no-override" is Playwright's opt-out: no emulation is sent and the browser
    answers from the host.
    """

    def test_defaults_are_no_override(self):
        assert utils.STOCK_MEDIA_DEFAULTS == {
            "color_scheme": "no-override",
            "reduced_motion": "no-override",
            "forced_colors": "no-override",
            "contrast": "no-override",
        }

    def test_new_page_and_new_context_get_them(self):
        class FakeBrowser:
            def __init__(self):
                self.calls = []

            def new_page(self, **kwargs):
                self.calls.append(("new_page", kwargs))

            def new_context(self, **kwargs):
                self.calls.append(("new_context", kwargs))

        browser = FakeBrowser()
        utils.attach_stock_media_defaults(browser)
        browser.new_page()
        browser.new_context()
        for _, kwargs in browser.calls:
            assert kwargs["color_scheme"] == "no-override"
            assert kwargs["reduced_motion"] == "no-override"
            assert kwargs["forced_colors"] == "no-override"
            assert kwargs["contrast"] == "no-override"

    def test_caller_value_wins(self):
        class FakeBrowser:
            def __init__(self):
                self.kwargs = None

            def new_context(self, **kwargs):
                self.kwargs = kwargs

        browser = FakeBrowser()
        utils.attach_stock_media_defaults(browser)
        browser.new_context(color_scheme="dark", forced_colors="active")
        assert browser.kwargs["color_scheme"] == "dark"
        assert browser.kwargs["forced_colors"] == "active"
        # the ones the caller left alone still follow the host
        assert browser.kwargs["reduced_motion"] == "no-override"


class TestSharedTrafficProxyWarning:
    """The browser's own traffic belongs to no context. A browser launched
    without a proxy sends it through the first proxied context's proxy, so a
    context proxy there gets a LeakWarning recommending a launch proxy."""

    class FakeBrowser:
        def new_page(self, **kwargs):
            return kwargs

        def new_context(self, **kwargs):
            return kwargs

    def test_a_context_proxy_without_a_launch_proxy_warns(self):
        from camoucore.camoucat._warnings import LeakWarning

        browser = utils.attach_shared_traffic_warning(self.FakeBrowser())
        for create in (browser.new_page, browser.new_context):
            with pytest.warns(LeakWarning, match="launch-level `proxy`"):
                create(proxy={"server": "http://127.0.0.1:8080"})

    def test_no_context_proxy_does_not(self):
        import warnings

        browser = utils.attach_shared_traffic_warning(self.FakeBrowser())
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            browser.new_context()
            browser.new_page(proxy=None)


class TestDesktopOnlyWarning:
    """Camoucat has only desktop identities and Juggler never enters Responsive
    Design Mode, so is_mobile on new_page()/new_context() gets a LeakWarning."""

    class FakeBrowser:
        def new_page(self, **kwargs):
            return kwargs

        def new_context(self, **kwargs):
            return kwargs

    def test_is_mobile_warns(self):
        from camoucore.camoucat._warnings import LeakWarning

        browser = utils.attach_desktop_only_warning(self.FakeBrowser())
        for create in (browser.new_page, browser.new_context):
            with pytest.warns(LeakWarning, match="built for desktops"):
                assert create(is_mobile=True) == {"is_mobile": True}

    def test_a_desktop_context_does_not(self):
        import warnings

        browser = utils.attach_desktop_only_warning(self.FakeBrowser())
        with warnings.catch_warnings():
            warnings.simplefilter("error")
            browser.new_context(viewport={"width": 800, "height": 600}, is_mobile=False)
            browser.new_page()


class TestNoIntelMacOnACoreCountNoneHas:
    """An x86 launch on a host whose core count no Intel Mac has draws no Mac.

    The launch reports the host's logical core count (a page times parallel
    workers and measures it), and no Intel Mac has 22. Measured on cg.22 with a
    22-core host: os="macos" with an x86 cpu failed 6 of 6 launches with "No
    recorded mac GPU fits a WxH screen", and with block_webgl 6 of 6 presented
    an Intel Mac reporting 22 cores, which no machine is. Ported from
    lang315/camoufox 492cda18d (#697).
    """

    X86 = {"arch": "x86", "manufacturer": "intel"}

    def _drawn_os(self, monkeypatch, cores, **kwargs):
        from camoucore.camoucat import fingerprints

        monkeypatch.setattr(fingerprints, "host_cpu_count", lambda: cores)
        drawn = []
        monkeypatch.setattr(utils, "generate_fingerprint", lambda *a, **kw: drawn.append(kw.get("os")) or object())
        utils.launch_options(cpu=self.X86, i_know_what_im_doing=True, **kwargs)
        return drawn[0]

    @pytest.mark.parametrize("cores", [22, 23])
    def test_an_x86_mac_alone_is_refused(self, monkeypatch, isolated_launch_dependencies, cores):
        with pytest.raises(ValueError, match="no Intel Mac reports 22 logical cores"):
            self._drawn_os(monkeypatch, cores, os="macos")

    def test_another_os_is_drawn_instead(self, monkeypatch, isolated_launch_dependencies):
        # The OS is drawn per launch; 16 draws would all miss a Mac 1 time in 65536.
        assert {self._drawn_os(monkeypatch, 22, os=["macos", "windows"]) for _ in range(16)} == {"windows"}

    def test_a_count_an_intel_mac_has_still_draws_one(self, monkeypatch, isolated_launch_dependencies):
        assert self._drawn_os(monkeypatch, 16, os="macos") == "macos"


class TestCallersPositionIsOneUnit:
    """A caller's coordinates replace the exit's place, accuracy included.

    One coordinate alone was paired with the exit's other one, a point in
    neither place. Ported from lang315/camoufox 911871f8 (#793).
    """

    UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0"
    EXIT = {"geolocation:latitude": 41.8, "geolocation:longitude": -87.6, "geolocation:accuracy": 20.0}

    def _launch(self, monkeypatch, looked_up, config):
        class Location:
            def as_config(_self):
                return {**self.EXIT, "timezone": "America/Chicago"}

        sent = {}
        monkeypatch.setattr(utils, "geoip_allowed", lambda: None)
        monkeypatch.setattr(utils, "get_geolocation", lambda ip, **kw: looked_up.append(ip) or Location())
        monkeypatch.setattr(utils, "public_ipv6", lambda: None)
        monkeypatch.setattr(utils, "get_env_vars", lambda config, *args, **kw: sent.update(config) or {})
        utils.launch_options(
            config={"navigator.userAgent": self.UA, **config}, geoip="203.0.113.7", i_know_what_im_doing=True
        )
        return {key: value for key, value in sent.items() if key.startswith("geolocation:")}

    def test_both_coordinates_replace_the_exits_place(self, monkeypatch, isolated_launch_dependencies):
        mine = {"geolocation:latitude": 10.0, "geolocation:longitude": 20.0}
        assert self._launch(monkeypatch, [], mine) == mine

    @pytest.mark.parametrize("key", ["geolocation:latitude", "geolocation:longitude"])
    def test_one_alone_is_refused_before_the_lookup(self, monkeypatch, isolated_launch_dependencies, key):
        looked_up = []
        with pytest.raises(ValueError, match="geolocation:latitude and geolocation:longitude"):
            self._launch(monkeypatch, looked_up, {key: 10.0})
        assert not looked_up

    def test_without_the_callers_the_exits_place_is_used(self, monkeypatch, isolated_launch_dependencies):
        assert self._launch(monkeypatch, [], {}) == self.EXIT
