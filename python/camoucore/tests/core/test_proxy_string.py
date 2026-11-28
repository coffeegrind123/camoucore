"""The proxy URL a lookup through the proxy is sent to (Proxy.as_string).

Mirrored by typescript/camoucore/tests/core/proxy-string.test.ts.
"""

import pytest

from camoucore.ip import Proxy


@pytest.mark.parametrize(
    ("server", "expected"),
    [
        ("http://url-user:url-pass@proxy.example.com:8080", "http://field-user:field-pass@proxy.example.com:8080"),
        ("socks5://url-user:url-pass@[2001:db8::1]:1080", "socks5://field-user:field-pass@[2001:db8::1]:1080"),
    ],
)
def test_explicit_credentials_replace_url_userinfo_without_a_second_at_sign(server, expected):
    proxy = Proxy(server=server, username="field-user", password="field-pass")

    assert proxy.as_string() == expected


def test_url_userinfo_stays_without_explicit_credentials():
    assert Proxy(server="socks5://u%40ser:p%23ss@proxy.example.com:1080").as_string() == (
        "socks5://u%40ser:p%23ss@proxy.example.com:1080"
    )


def test_credentials_are_percent_encoded():
    proxy = Proxy(server="proxy.example.com:8080", username="us@er", password="p#ss/w?rd%41")

    assert proxy.as_string() == "http://us%40er:p%23ss%2Fw%3Frd%2541@proxy.example.com:8080"
