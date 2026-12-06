from fastapi import FastAPI

from mermia_api import v1
from mermia_api.v1 import errors

app = FastAPI(title="Tamal API")
errors.install(app)
app.include_router(v1.router)


@app.get("/health")
def health() -> dict[str, str]:
    """Liveness check for Render and uptime monitors."""
    return {"status": "ok"}
