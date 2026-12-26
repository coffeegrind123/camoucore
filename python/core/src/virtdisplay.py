import os
import signal
import select
import subprocess  # nosec
import time
from shutil import which
from typing import Dict, List, Optional, Tuple

from .exceptions import (
    CannotExecuteXvfb,
    CannotFindXvfb,
    VirtualDisplayNotSupported,
)
from .host import OS_NAME
from .product import Product

# Safe timeout for Xvfb writing display num, prevents infinite hang. A cold first
# Xvfb on a fresh host took 0.6-8.4 s to report, so 10 s
# failed launches that would have succeeded.
DISPLAYFD_READ_TIMEOUT_S = 30.0
# How long a stopped server gets to exit.
STOP_TIMEOUT_S = 5.0

# The Composite extension stays disabled (Xvfb's `-extension COMPOSITE`); the
# launcher's <NAME>_VIRTUAL_DISPLAY_COMPOSITE=1 enables it.
COMPOSITE_KEY = "VIRTUAL_DISPLAY_COMPOSITE"
# <NAME>_VIRTUAL_DISPLAY_SIZE="<width>x<height>[x<depth>]" fixes the screen
# geometry; otherwise it is the engine's (Engine.virtual_screen) until the
# launcher fit()s it to the identity.
SCREEN_KEY = "VIRTUAL_DISPLAY_SIZE"

SOCKET_DIR = "/tmp/.X11-unix"
# The numbers tried where SOCKET_DIR cannot be written. They start above the ones
# desktops use: a server on :0 would answer for WSLg's own display.
ABSTRACT_DISPLAYS = range(99, 200)


def _resolve_screen(product: Product) -> str:
    """Screen geometry for Xvfb's -screen argument."""
    value = (product.getenv(SCREEN_KEY) or "").strip()
    if not value:
        return product.engine.virtual_screen
    parts = value.lower().split("x")
    if len(parts) not in (2, 3) or not all(p.isdigit() and int(p) > 0 for p in parts):
        raise VirtualDisplayNotSupported(
            f"{product.env_var(SCREEN_KEY)} must look like '1920x1080' or '1920x1080x24', "
            f"got {value!r}"
        )
    if len(parts) == 2:
        parts.append("24")
    return "x".join(parts)


def _display_taken(number: int) -> bool:
    if os.path.exists(f"/tmp/.X{number}-lock") or os.path.exists(f"{SOCKET_DIR}/X{number}"):
        return True
    with open("/proc/net/unix", encoding="utf-8", errors="replace") as sockets:
        return any(line.endswith(f"@{SOCKET_DIR}/X{number}\n") for line in sockets)


class VirtualDisplay:
    """A minimal virtual display implementation for Linux."""

    def __init__(
        self,
        product: Product,
        debug: bool = False,
        screen: Optional[str] = None,
        composite: Optional[bool] = None,
    ) -> None:
        self.product = product
        self.debug = debug
        #: A size the caller chose; fit() leaves it alone.
        self.fixed = bool(screen or (product.getenv(SCREEN_KEY) or "").strip())
        self.screen = screen or _resolve_screen(product)
        if composite is None:
            composite = (product.getenv(COMPOSITE_KEY) or "0").strip() in ("1", "true")
        self.composite = composite
        self.proc: Optional[subprocess.Popen] = None
        self._display: Optional[int] = None

    @property
    def size(self) -> Tuple[int, int]:
        """The display's width and height in pixels."""
        width, height = self.screen.lower().split('x')[:2]
        return int(width), int(height)

    def fit(self, width: int, height: int) -> None:
        """Size a display that is not yet started to `width` x `height` pixels,
        unless its size was fixed."""
        if self.fixed or self.proc is not None:
            return
        depth = self.screen.lower().split('x')[2]
        self.screen = f"{width}x{height}x{depth}"

    @property
    def xvfb_args(self) -> tuple:
        return (
            # fmt: off
            "-screen", "0", self.screen,
            "-ac",
            "-nolisten", "tcp",
            "-extension", "RENDER",
            "+extension", "GLX",
            "+extension" if self.composite else "-extension", "COMPOSITE",
            "-extension", "XVideo",
            "-extension", "XVideo-MotionCompensation",
            "-extension", "XINERAMA",
            "-fp", "built-ins",
            "-nocursor",
            "-br",
            # fmt: on
        )

    @property
    def xvfb_path(self) -> str:
        path = which("Xvfb")
        if not path:
            raise CannotFindXvfb("Please install Xvfb to use headless mode.")
        if not os.access(path, os.X_OK):
            raise CannotExecuteXvfb(f"I do not have permission to execute Xvfb: {path}")
        return path

    @property
    def setpriv_path(self) -> str:
        path = which("setpriv")
        if not path:
            raise CannotFindXvfb("Please install util-linux (for setpriv) to use headless mode.")
        return path

    # What get() calls the server in its errors, and what it raises.
    _name = "Xvfb"
    _error = CannotExecuteXvfb

    def _wrapper(self) -> List[str]:
        """What execs the server. setpriv's parent-death signal stops Xvfb when
        this process dies without reaching kill(), even by SIGKILL; SIGTERM lets
        Xvfb remove its own lock and socket."""
        return [self.setpriv_path, "--pdeathsig", "TERM"]

    def _command(self) -> List[str]:
        """The server's argv, less -displayfd, which get() adds."""
        return [self.xvfb_path, *self.xvfb_args]

    def _server_env(self) -> Optional[Dict[str, str]]:
        # Force Mesa software GLX; we don't use the GPU anyway.
        return {**os.environ, "__GLX_VENDOR_LIBRARY_NAME": "mesa", "LIBGL_ALWAYS_SOFTWARE": "1"}

    def _starting(self) -> None:
        """Called about every 100ms while the server has not reported a display."""

    def _ready(self) -> None:
        """Called once the server has reported its display."""

    def get(self) -> str:
        self._assert_linux()

        if self.proc is None:
            if self._socket_dir_unwritable():
                self._start_abstract()
            else:
                self._start()
            self._ready()
        elif self.debug:
            print(f"Using virtual display: {self._display}")

        return f":{self._display}"

    def _socket_dir_unwritable(self) -> bool:
        """Whether Xvfb cannot make its socket: WSLg mounts the folder read-only."""
        return os.path.isdir(SOCKET_DIR) and not os.access(SOCKET_DIR, os.W_OK)

    def _start_abstract(self) -> None:
        """Start on the abstract socket alone, which needs no file, on the first
        free number: with -displayfd choosing, the server fails on every one.
        Ported from lang315/camoufox 31039f40 (#838)."""
        for number in ABSTRACT_DISPLAYS:
            if _display_taken(number):
                continue
            try:
                return self._start(number)
            except CannotExecuteXvfb:
                # Another launch can have taken it since.
                if not _display_taken(number):
                    raise
        raise self._error(
            f"{self._name} found no free display from :{ABSTRACT_DISPLAYS[0]} to :{ABSTRACT_DISPLAYS[-1]}, "
            f"and cannot write {SOCKET_DIR}"
        )

    def _start(self, number: Optional[int] = None) -> None:
        """Start the server on `number`'s abstract socket, or by default on the display it picks."""
        # Launch the server with -displayfd so it picks a free display
        # number atomically and reports it back. Avoids userspace races.
        # subprocess.Popen's pass_fds keeps an fd at its parent number in
        # the child (unlike Node's `stdio: [..., 'pipe']` which renumbers
        # to 3), so we tell the server that exact number.
        program, *args = self._command()
        read_fd, write_fd = os.pipe()
        cmd = [*self._wrapper(), program, "-displayfd", str(write_fd), *args]
        if number is not None:
            cmd += [f":{number}", "-nolisten", "unix"]
        if self.debug:
            print("Starting virtual display:", " ".join(cmd))
        self.proc = subprocess.Popen(  # nosec
            cmd,
            stdin=subprocess.DEVNULL,
            stdout=None if self.debug else subprocess.DEVNULL,
            stderr=None if self.debug else subprocess.DEVNULL,
            start_new_session=True,
            pass_fds=(write_fd,),
            env=self._server_env(),
        )
        os.close(write_fd)  # so the read end EOFs when the server closes its end

        buf = b""
        deadline = time.monotonic() + DISPLAYFD_READ_TIMEOUT_S
        try:
            while b"\n" not in buf:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    self.kill()
                    raise self._error(
                        f"{self._name} did not report a display within "
                        f"{int(DISPLAYFD_READ_TIMEOUT_S * 1000)}ms"
                    )
                if not select.select([read_fd], [], [], min(remaining, 0.1))[0]:
                    self._starting()
                    continue
                chunk = os.read(read_fd, 64)
                if not chunk:
                    # The pipe can close a moment before the exit, and kill()
                    # drops the process, so its status is read here.
                    try:
                        status = f"exit={self.proc.wait(timeout=STOP_TIMEOUT_S)}"
                    except subprocess.TimeoutExpired:
                        status = "still running"
                    self.kill()
                    raise self._error(f"{self._name} did not report a display (got {buf!r}, {status})")
                buf += chunk
        finally:
            os.close(read_fd)

        try:
            self._display = int(buf.strip())
        except ValueError:
            self.kill()
            raise self._error(f"{self._name} wrote non-integer display: {buf!r}")

    def kill(self) -> None:
        """Stop Xvfb if it is running, and remove its lock and socket either way.

        The cleanup deliberately does NOT depend on whether we did the killing.
        It used to: the whole body sat behind `self.proc.poll() is None`, so a
        display whose Xvfb had already died -- crashed, OOM-killed, or reaped
        with the browser's process group -- was never cleaned up at all.

        That is backwards. A SIGKILLed Xvfb never gets to remove its own socket,
        so the crash path is precisely the one where /tmp/.X11-unix/X<n> is left
        behind. Those accumulate, and because -displayfd scans upward for a free
        number, every stranded socket pushes the next display higher until a
        long-running host stops being able to allocate one.

        A server that has not reported its display yet leaves files nobody can
        name, so it gets SIGTERM first and removes them itself.
        """
        if not self.proc:
            return

        if self.proc.poll() is None:
            if self.debug:
                print("Terminating virtual display:", self._display)
            try:
                if self._display is None:
                    self.proc.terminate()
                    try:
                        self.proc.wait(timeout=STOP_TIMEOUT_S)
                    except subprocess.TimeoutExpired:
                        pass
                self.proc.send_signal(signal.SIGKILL)
                self.proc.wait(timeout=STOP_TIMEOUT_S)
            except Exception:
                pass
        elif self.debug:
            print("Virtual display already exited:", self._display)

        for path in (
            f"/tmp/.X{self._display}-lock",
            f"{SOCKET_DIR}/X{self._display}",
        ):
            try:
                os.remove(path)
            except OSError:
                # Missing is the normal case; anything else (a permission error
                # from a number another user has since claimed) must not take
                # down a teardown path.
                pass

        self.proc = None

    @staticmethod
    def _assert_linux() -> None:
        if OS_NAME != "lin":
            raise VirtualDisplayNotSupported("Virtual display is only supported on Linux.")
