"""TM-523: a TCP proxy in front of the test database that counts round trips and can add latency.

A push on staging spent its time waiting on the database, once per statement (#452). `Wire`
stands between a connection and Postgres: it counts the messages after which the client waits
for the server (a simple `Query`, or the `Sync` that ends an extended-protocol statement; psycopg
sends one of them per statement, savepoint, commit or rollback), and it can hold every chunk it
forwards for half a round trip each way, as a network between the API and the database would.

Use the URL it gives (`Wire.url`): it turns TLS off, since the proxy must read the messages.
"""

import contextlib
import queue
import socket
import struct
import threading
import time
from types import TracebackType
from typing import Self

from psycopg.conninfo import conninfo_to_dict, make_conninfo

_NOT_A_STARTUP = {80877103, 80877104}  # SSLRequest, GSSENCRequest: the real startup follows
_WAITS = {ord("Q"), ord("S")}  # Query, Sync: the client then waits for ReadyForQuery


class _Frontend:
    """Reads what a client sends, without keeping it, and counts the messages it waits after."""

    def __init__(self) -> None:
        self.waits = 0
        self._startup = True  # the first messages have no type byte
        self._head = bytearray()
        self._skip = 0

    def feed(self, data: bytes) -> None:
        at = 0
        while at < len(data):
            if self._skip:
                step = min(self._skip, len(data) - at)
                self._skip -= step
                at += step
                continue
            need = 8 if self._startup else 5
            step = min(need - len(self._head), len(data) - at)
            self._head += data[at : at + step]
            at += step
            if len(self._head) < need:
                return
            if self._startup:
                length, code = struct.unpack("!II", self._head)
                self._skip = length - 8
                self._startup = code in _NOT_A_STARTUP
            else:
                kind, length = self._head[0], struct.unpack("!I", self._head[1:5])[0]
                self._skip = length - 4
                if kind in _WAITS:
                    self.waits += 1
            self._head.clear()


class Wire:
    """`with Wire(db_url, rtt_s=0.02) as wire: psycopg.connect(wire.url)`. `round_trips` counts
    every connection made through it."""

    def __init__(self, db_url: str, *, rtt_s: float = 0.0) -> None:
        params = conninfo_to_dict(db_url)
        self._target = (str(params.get("host") or "127.0.0.1"), int(params.get("port") or 5432))
        self._half = rtt_s / 2
        self._listener = socket.create_server(("127.0.0.1", 0))
        port = self._listener.getsockname()[1]
        self.url = make_conninfo(
            db_url, host="127.0.0.1", port=str(port), sslmode="disable", gssencmode="disable"
        )
        self._frontends: list[_Frontend] = []
        self._sockets: list[socket.socket] = [self._listener]
        threading.Thread(target=self._accept, daemon=True).start()

    @property
    def round_trips(self) -> int:
        return sum(f.waits for f in self._frontends)

    def _accept(self) -> None:
        while True:
            try:
                client, _ = self._listener.accept()
            except OSError:  # closed
                return
            server = socket.create_connection(self._target)
            for s in (client, server):
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self._sockets += [client, server]
            frontend = _Frontend()
            self._frontends.append(frontend)
            self._pipe(client, server, frontend)
            self._pipe(server, client, None)

    def _pipe(self, src: socket.socket, dst: socket.socket, frontend: _Frontend | None) -> None:
        """Forwards `src` to `dst`, each chunk `_half` seconds after it arrived, in order: a
        delay line, so chunks in flight do not add up."""
        line: queue.Queue[tuple[float, bytes]] = queue.Queue()

        def read() -> None:
            while True:
                try:
                    data = src.recv(65536)
                except OSError:
                    data = b""
                if frontend is not None and data:
                    frontend.feed(data)
                line.put((time.monotonic() + self._half, data))
                if not data:
                    return

        def write() -> None:
            while True:
                due, data = line.get()
                wait = due - time.monotonic()
                if wait > 0:
                    time.sleep(wait)
                try:
                    if not data:
                        dst.shutdown(socket.SHUT_WR)
                        return
                    dst.sendall(data)
                except OSError:
                    return

        threading.Thread(target=read, daemon=True).start()
        threading.Thread(target=write, daemon=True).start()

    def close(self) -> None:
        for s in self._sockets:
            with contextlib.suppress(OSError):
                s.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        value: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()
