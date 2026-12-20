import base64
import hashlib
import hmac
import json
import time


SERVICE_IDENTITY_SECRET = "service-identity-test-secret-32-bytes"


def signed_identity_header(method, route, body, username, timestamp=None,
                           idempotency_key="operation-key-0001"):
    timestamp = int(time.time()) if timestamp is None else timestamp
    body_bytes = json.dumps(body).encode("utf-8")
    body_digest = hashlib.sha256(body_bytes).hexdigest()
    message = "\n".join((
        method.upper(), route, idempotency_key, str(timestamp),
        username.lower(), body_digest,
    ))
    signature = hmac.new(
        SERVICE_IDENTITY_SECRET.encode("utf-8"),
        message.encode("utf-8"), hashlib.sha256,
    ).digest()
    identity = base64.urlsafe_b64encode(username.encode("utf-8")).decode("ascii").rstrip("=")
    encoded_signature = base64.urlsafe_b64encode(signature).decode("ascii").rstrip("=")
    return f"{timestamp}.{identity}.{encoded_signature}"
