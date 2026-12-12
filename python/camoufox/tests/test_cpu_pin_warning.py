"""A launch that needs the browser pinned warns when the pin does not take.

pinned_core_count asks for a pin when the identity reports fewer cores than the
host has. When cpu_affinity.pin then fails (PinFailed: the OS refused it) or
there is no driver process to pin, the browser runs on every core while
navigator.hardwareConcurrency reports fewer, which a page timing parallel
workers measures (daijro/camoufox#1085). It used to launch silently.
"""

import asyncio
import warnings
from unittest import mock

import pytest
from camoucore import cpu_affinity
from camoucore.camoufox import async_api, sync_api, utils
from camoucore.camoufox._warnings import LeakWarning

CORES = 4


class Stop(Exception):
    pass


def _stop(*args, **kwargs):
    raise Stop


def _pin_warnings(caught):
    return [w for w in caught if issubclass(w.category, LeakWarning) and f"pinned to the {CORES} CPU cores" in str(w.message)]


def _pin(pin_result):
    """cpu_affinity.pin answering `pin_result`, or refusing when it is None."""

    def pin(pid, count):
        if pin_result is None:
            raise cpu_affinity.PinFailed("the OS refused it")
        return pin_result

    return pin


def _patched(pin_result, pid=4321):
    stack = [
        mock.patch.object(sync_api, "launch_options", lambda **kwargs: {}),
        mock.patch.object(async_api, "launch_options", lambda **kwargs: {}),
        mock.patch.object(sync_api, "spoofs_window_dimensions", lambda options: False),
        mock.patch.object(async_api, "spoofs_window_dimensions", lambda options: False),
        mock.patch.object(utils, "pinned_core_count", lambda options: CORES),
        mock.patch.object(utils, "driver_pid", lambda playwright: pid),
        mock.patch.object(cpu_affinity, "pin", _pin(pin_result)),
        mock.patch.object(cpu_affinity, "restore", lambda pid, previous: None),
        # The first step after the pin: stop there, before any browser.
        mock.patch.object(sync_api, "host_identity", _stop),
        mock.patch.object(async_api, "_launch", _stop),
    ]
    return stack


def _run_sync(pin_result, pid=4321, **kwargs):
    patches = _patched(pin_result, pid)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        for p in patches:
            p.start()
        try:
            with pytest.raises(Stop):
                sync_api._launch(mock.Mock(), None, True, None, False, None, dict(kwargs))
        finally:
            for p in reversed(patches):
                p.stop()
    return _pin_warnings(caught)


def _run_async(pin_result, pid=4321, **kwargs):
    patches = _patched(pin_result, pid)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        for p in patches:
            p.start()
        try:
            with pytest.raises(Stop):
                asyncio.run(async_api._new_browser(mock.Mock(), None, True, None, False, None, dict(kwargs)))
        finally:
            for p in reversed(patches):
                p.stop()
    return _pin_warnings(caught)


@pytest.mark.parametrize("run", [_run_sync, _run_async], ids=["sync", "async"])
class TestFailedPin:
    def test_a_refused_pin_warns(self, run):
        assert len(run(None, i_know_what_im_doing=False)) == 1

    def test_a_pin_that_took_is_quiet(self, run):
        assert run(list(range(16)), i_know_what_im_doing=False) == []

    def test_no_driver_process_warns(self, run):
        assert len(run(None, pid=None, i_know_what_im_doing=False)) == 1

    def test_the_caller_can_silence_it(self, run):
        assert run(None, i_know_what_im_doing=True) == []
