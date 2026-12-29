"""
Camoucat's SOCKS5 proxy credentials, which Juggler sends itself, and the public
IPv6 lookup through a proxy. The rest of the proxy and public IP helpers are
camoucore.ip.
"""

import json
from functools import lru_cache
from typing import Any, Dict, Optional, Tuple
from urllib.parse import unquote, urlsplit

import requests
from camoucore.ip import DIRECT_IP_TIMEOUT, PROXIED_IP_TIMEOUT, Proxy, valid_ipv6

from .exceptions import InvalidProxy


# A caller-declared map of SOCKS5 credentials by "host:port", which the
# camoucat-pro-free browser's Juggler still reads (NetworkObserver.js) and clears
# once read. The launchers themselves send a proxy's credentials through
# PROXY_AUTH_ENV and proxy_auth_init_script; a caller's map passes through the
# launch environment unchanged.
PROXY_CREDENTIALS_ENV = 'CAMOU_PROXY_CREDENTIALS'
SOCKS5_SCHEMES = ('socks5', 'socks5h')


def split_socks_credentials(
    proxy: Optional[Dict[str, Any]],
) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Dict[str, str]]]]:
    """Split SOCKS5 credentials from Playwright's public proxy settings.

    Playwright's driver rejects SOCKS5 proxies that carry credentials. Return a
    proxy without them for Playwright (socks5h read as socks5, host
    lower-cased, an IPv6 host bracketed), plus credentials keyed by lower-case
    ``host:port`` for Juggler. Credentials in the server URL are
    percent-decoded; explicit username/password fields take precedence. A
    malformed SOCKS5 server raises InvalidProxy rather than reaching the
    browser, so a setup error fails closed.
    """
    if proxy is None:
        return None, None

    server = proxy.get('server')
    if not isinstance(server, str) or not server:
        raise InvalidProxy(f"Invalid proxy server: {server!r}")

    if '://' not in server:
        scheme = server.split(':', 1)[0].lower()
        if scheme in SOCKS5_SCHEMES or server.startswith(('/', '.', '?', '#')) or '/' in server:
            raise InvalidProxy(f"Invalid proxy server: {server}")
        # Playwright accepts a scheme-less HTTP endpoint in host:port form.
        return proxy, None

    try:
        parsed = urlsplit(server)
        host = parsed.hostname
    except ValueError as exception:
        raise InvalidProxy(f"Invalid proxy server: {server}") from exception
    try:
        port = parsed.port
    except ValueError as exception:
        raise InvalidProxy(f"Invalid proxy server port: {server}") from exception

    if parsed.scheme.lower() not in SOCKS5_SCHEMES:
        return proxy, None
    if not host:
        raise InvalidProxy(f"Invalid proxy server, missing host: {server}")
    if parsed.path or parsed.query or parsed.fragment:
        raise InvalidProxy(f"Invalid proxy server: {server}")

    host_port = parsed.netloc.rsplit('@', 1)[-1]
    if host_port.endswith(':'):
        raise InvalidProxy(f"Invalid proxy server port: {server}")
    if port is not None and not 1 <= port <= 65535:
        raise InvalidProxy(f"Invalid proxy server port: {server}")
    if port is None:
        # Playwright serializes a missing SOCKS port as NaN for Juggler.
        raise InvalidProxy(f"A SOCKS5 proxy needs an explicit port: {server}")

    for field in ('username', 'password'):
        value = proxy.get(field)
        if value is not None and not isinstance(value, str):
            raise InvalidProxy(f"Invalid proxy {field}: expected a string")

    if 'username' in proxy:
        username = proxy['username'] or ''
    else:
        username = unquote(parsed.username or '')
    if 'password' in proxy:
        password = proxy['password'] or ''
    else:
        password = unquote(parsed.password or '')

    if password and not username:
        raise InvalidProxy("A SOCKS5 proxy password requires a username")

    playwright_proxy = dict(proxy)
    playwright_proxy.pop('username', None)
    playwright_proxy.pop('password', None)
    normalized_host = host.lower()
    normalized_server = f"[{normalized_host}]" if ':' in normalized_host else normalized_host
    normalized_server += f":{port}"
    playwright_proxy['server'] = f"socks5://{normalized_server}"

    if not username:
        return playwright_proxy, None
    return playwright_proxy, {
        f"{normalized_host}:{port}": {
            "username": username,
            "password": password,
        }
    }


def socks5_auth(proxy: Optional[Dict[str, Any]]) -> Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    """
    Splits a SOCKS5 proxy's username and password from what Playwright is given.

    Playwright refuses a `socks5://` proxy that has a username ("Browser does
    not support socks5 proxy authentication"), but Juggler can send them
    (RFC 1929). Returns the proxy without its credentials (socks5h normalized
    to socks5), and the credentials with the proxy's host and port, for
    Juggler; or the proxy unchanged and None when it is not SOCKS5 or has no
    credentials. split_socks_credentials does the parsing and validation.
    """
    bare, credentials = split_socks_credentials(proxy)
    if not credentials:
        return bare, None
    ((endpoint, selected),) = credentials.items()
    host, port = endpoint.rsplit(':', 1)
    return bare, {'host': host, 'port': int(port), **selected}


def validated_proxy(proxy: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """
    The proxy as split_socks_credentials validates and normalizes it, with a
    SOCKS5 proxy's selected credentials kept on it as username and password:
    the form a lookup through the proxy and a context's new_context() take
    (socks5_auth moves them to Juggler at the launch, attach_socks5_auth for a
    context).
    """
    bare, credentials = split_socks_credentials(proxy)
    if not credentials:
        return bare
    return {**bare, **next(iter(credentials.values()))}


# The environment variable that carries a launch-level SOCKS5 proxy's
# credentials to Juggler (TargetRegistry.js), which clears it once read.
PROXY_AUTH_ENV = 'CAMOU_PROXY_AUTH'


def proxy_auth_env(auth: Dict[str, Any]) -> Dict[str, str]:
    """The environment that hands a launch-level proxy's credentials to Juggler."""
    return {PROXY_AUTH_ENV: json.dumps(auth, separators=(',', ':'))}


def launch_proxy_auth(launch_options: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """The credentials proxy_auth_env put in a launch's environment, or None.

    Playwright gives a persistent context the launch proxy as the context's
    own, and Juggler sends only a context's own credentials with it, so that
    context needs them in an init script as well.
    """
    value = (launch_options.get('env') or {}).get(PROXY_AUTH_ENV)
    return json.loads(value) if value else None


def proxy_auth_init_script(auth: Dict[str, Any]) -> str:
    """
    The init script that hands a context's SOCKS5 credentials to Juggler.

    Juggler takes it out of the context's init scripts (TargetRegistry.js), so
    it never reaches a page or a content process. It is valid JavaScript that
    does nothing, should a browser without that support run it.
    """
    return f"camoufoxProxyAuth: ({json.dumps(auth, separators=(',', ':'))});"


@lru_cache(maxsize=None)
def public_ipv6(proxy: Optional[str] = None) -> Optional[str]:
    """
    This host's public IPv6 address, or the exit's behind `proxy`; None when it
    has none it can reach the internet from. The hosts have AAAA records only,
    so an answer proves the route.

    camoucore.ip.public_ipv6 takes no proxy; this stays until it does.
    """
    for url in ("https://api6.ipify.org", "https://v6.ident.me"):
        try:
            resp = requests.get(
                url,
                proxies=Proxy.as_requests_proxy(proxy) if proxy else None,
                timeout=PROXIED_IP_TIMEOUT if proxy else DIRECT_IP_TIMEOUT,
                verify=True,
            )
            resp.raise_for_status()
        except requests.RequestException:
            continue
        ip = resp.text.strip()
        if valid_ipv6(ip):
            return ip
    return None
