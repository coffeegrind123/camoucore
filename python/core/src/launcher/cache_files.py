"""
The JSON files launchers share in an install directory (config.json,
repo_cache.json): read whole, replaced in one step, and changed under a lock.

The lock is a file made with O_EXCL rather than flock(), because Node has no
flock and both languages' launchers must keep each other out
(typescript/core/src/launcher/cache-files.ts, the same protocol).
"""

import json
import os
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, Optional, TypeVar

from ..download import write_atomic
from ..host import OS_NAME

LOCK_NAME = '.config.lock'
POLL_S = 0.01
# A holder reads and writes one small file, which takes milliseconds. A lock
# that has not changed hands for this long belongs to a process that was killed.
STALE_S = 10.0
LOCK_WAIT_S = 30.0
# Windows refuses to replace, or for a moment to open, a file that another
# process has open.
REFUSED_WAIT_S = 2.0

# The locks this thread holds: nobody else replaces the files under them.
_held = threading.local()

T = TypeVar('T')


def while_refused(op: Callable[[], T]) -> T:
    """`op`, repeated while Windows refuses it because another process has the file open."""
    deadline = time.monotonic() + REFUSED_WAIT_S
    while True:
        try:
            return op()
        except PermissionError:
            if OS_NAME != 'win' or time.monotonic() >= deadline:
                raise
        time.sleep(POLL_S)


def _take(lock: Path, token: str) -> bool:
    try:
        fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
    except FileExistsError:
        return False
    except PermissionError:
        # Windows, while the last holder's file is being deleted.
        if OS_NAME != 'win':
            raise
        return False
    with os.fdopen(fd, 'w', encoding='utf-8') as file:
        file.write(token)
    return True


def _holder(lock: Path) -> Optional[str]:
    try:
        return lock.read_text(encoding='utf-8')
    except OSError:
        return None


@contextmanager
def cache_lock(directory: Path) -> Iterator[None]:
    """Hold the lock on `directory`'s JSON files. Not reentrant."""
    lock = directory / LOCK_NAME
    token = uuid.uuid4().hex
    started = since = time.monotonic()
    seen = None
    while not _take(lock, token):
        now = time.monotonic()
        holder = _holder(lock)
        if holder != seen:
            seen, since = holder, now
        elif holder is not None and now - since >= STALE_S:
            while_refused(lambda: lock.unlink(missing_ok=True))
            seen = None
            continue
        if now - started >= LOCK_WAIT_S:
            raise TimeoutError(f'{lock}: another process holds this lock')
        time.sleep(POLL_S)
    held = _held.__dict__.setdefault('locks', set())
    held.add(lock)
    try:
        yield
    finally:
        held.discard(lock)
        # A holder stopped for longer than STALE_S has lost the lock to another.
        if _holder(lock) == token:
            while_refused(lambda: lock.unlink(missing_ok=True))


def read_json(path: Path) -> Dict[str, Any]:
    """The JSON object in `path`; empty when the file is missing or holds something else."""
    deadline = time.monotonic() + REFUSED_WAIT_S
    while True:
        try:
            data = json.loads(while_refused(path.read_bytes))
            return data if isinstance(data, dict) else {}
        except FileNotFoundError:
            # Windows shows no file for a moment while another launch replaces it.
            lock = path.parent / LOCK_NAME
            replacing = OS_NAME == 'win' and lock not in _held.__dict__.get('locks', ()) and lock.exists()
            if not replacing or time.monotonic() >= deadline:
                return {}
        except ValueError:
            return {}
        time.sleep(POLL_S)


def write_json(path: Path, data: Dict[str, Any]) -> None:
    """Replace `path` in one step. The caller holds the directory's lock."""
    content = json.dumps(data, indent=2, ensure_ascii=False).encode('utf-8')
    while_refused(lambda: write_atomic(path, content))
