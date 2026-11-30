"""The browser download retries what the host failed transiently, as webdl() does.

The launcher keeps its own resumable webdl() for the browser zip; a 5xx there
failed `camoufox fetch` as surely as one in the fpgen model download did.
"""

import time
from io import BytesIO

import requests

from camoucore import download
from camoucore.camoufox import pkgman

URL = "https://example.test/camoufox.zip"


class Reply:
    def __init__(self, status: int, body: bytes = b""):
        self.status_code = status
        self.headers = {"content-length": str(len(body))}
        self._body = body

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(f"{self.status_code} for url: {URL}")

    def iter_content(self, size):
        yield self._body

    def close(self):
        pass


def test_a_5xx_browser_download_is_retried(monkeypatch):
    queue = [Reply(503), Reply(200, b"zip")]
    calls, sleeps = [], []

    def get(url, **kwargs):
        calls.append(url)
        return queue.pop(0)

    monkeypatch.setattr(download.requests, "get", get)
    monkeypatch.setattr(time, "sleep", sleeps.append)

    assert pkgman.webdl(URL, bar=False, buffer=BytesIO()).read() == b"zip"
    assert len(calls) == 2
    assert sleeps == [5]
