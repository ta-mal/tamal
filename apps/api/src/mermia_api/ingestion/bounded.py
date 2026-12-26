"""Reading an uploaded workbook in a process of its own, with a deadline.

A few bytes can keep openpyxl busy for minutes or fill gigabytes (a long number format, thousands of
sheets), and in the API's process that would stop every other request, the POS's too. A reader's
module calls `answer` when it runs as a program and `read` from the API.
"""

import json
import logging
import subprocess
import sys
import threading
from collections.abc import Callable

from .errors import MalformedReport, ReportError, UnknownReport, UnreadableFile

logger = logging.getLogger(__name__)

REFUSED = 3  # how the reader's process ends with a message for the person
READ_SECONDS = 10  # the fullest template takes about one
WAIT_SECONDS = 2  # a request that waits holds a thread and a connection the POS may need
BUSY_ES = "Se está leyendo otro archivo. Espera unos segundos y súbelo otra vez."
_one_at_a_time = threading.Lock()  # the memory of one read is bounded, not that of forty
_ERRORS = {e.code: e for e in (ReportError, UnreadableFile, UnknownReport, MalformedReport)}


def read(module: str, data: bytes, too_much_es: str) -> bytes:
    """What `module` answers for `data`; a `ReportError` it raised is raised here again."""
    if not _one_at_a_time.acquire(timeout=WAIT_SECONDS):
        raise MalformedReport(BUSY_ES, "another file is being read")
    try:
        done = subprocess.run(
            [sys.executable, "-m", module], input=data, capture_output=True, timeout=READ_SECONDS
        )
    except subprocess.TimeoutExpired:
        raise MalformedReport(too_much_es, f"over {READ_SECONDS} seconds") from None
    finally:
        _one_at_a_time.release()
    said = done.stderr[-4000:].decode(errors="replace")
    if done.returncode == REFUSED:
        if said:  # what the reader logged: maybe a bug of ours
            logger.warning("%s: %s", module, said)
        code, message_es, detail = json.loads(done.stdout)
        raise _ERRORS[code](message_es, detail)
    if done.returncode < 0:  # the system killed it, for its memory
        raise MalformedReport(too_much_es, f"killed by signal {-done.returncode}")
    if done.returncode != 0:
        raise RuntimeError(f"the reader ended with {done.returncode}: {said[-500:]!r}")
    return done.stdout


def answer(reader: Callable[[bytes], str]) -> None:
    """The program `read` starts: the file comes in by stdin, `reader`'s JSON goes out."""
    try:
        sys.stdout.buffer.write(reader(sys.stdin.buffer.read()).encode())
    except ReportError as refused:
        sys.stdout.write(json.dumps([refused.code, refused.message_es, refused.detail]))
        sys.exit(REFUSED)
