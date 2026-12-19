"""TM-1116: the bucket as a dictionary, for the tests that call `/v1/files` (CI starts Supabase
without Storage, and a test must not write to a real bucket)."""

from mermia_api.v1.files import StorageError


class MemoryStorage:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.signed: list[tuple[str, int]] = []
        self.down = False

    def put(self, path: str, data: bytes, mime: str) -> None:
        if self.down:
            raise StorageError("down")
        self.objects[path] = (data, mime)

    def sign(self, path: str, seconds: int) -> str:
        if self.down:
            raise StorageError("down")
        self.signed.append((path, seconds))
        return f"https://storage.test/object/sign/raw-files/{path}?token=t{len(self.signed)}"
