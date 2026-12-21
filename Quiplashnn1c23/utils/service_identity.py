import base64
import hashlib
import hmac
import os
import time
from urllib.parse import urlsplit


MAX_CLOCK_SKEW_SECONDS = 60


def verify_service_identity(request, requested_username: str) -> str | None:
    secret = os.environ.get("SERVICE_IDENTITY_SECRET", "").strip().encode("utf-8")
    if len(secret) < 32:
        return None

    header = request.headers.get("X-Quiplash-Service-Identity", "")
    try:
        timestamp_value, encoded_username, supplied_signature = header.split(".")
        timestamp = int(timestamp_value)
        username_bytes = base64.b64decode(
            encoded_username + "=" * (-len(encoded_username) % 4),
            altchars=b"-_", validate=True,
        )
        username = username_bytes.decode("utf-8")
    except (ValueError, UnicodeDecodeError):
        return None

    if abs(int(time.time()) - timestamp) > MAX_CLOCK_SKEW_SECONDS:
        return None
    if not username or username.casefold() != requested_username.casefold():
        return None
    idempotency_key = request.headers.get("Idempotency-Key", "")
    if not idempotency_key:
        return None

    body_digest = hashlib.sha256(request.get_body()).hexdigest()
    message = "\n".join((
        request.method.upper(),
        urlsplit(request.url).path.lstrip("/"),
        idempotency_key,
        str(timestamp),
        username.lower(),
        body_digest,
    ))
    expected_signature = hmac.new(
        secret, message.encode("utf-8"), hashlib.sha256
    ).digest()
    try:
        supplied_signature_bytes = base64.b64decode(
            supplied_signature + "=" * (-len(supplied_signature) % 4),
            altchars=b"-_", validate=True,
        )
    except ValueError:
        return None
    if not hmac.compare_digest(expected_signature, supplied_signature_bytes):
        return None
    return username
