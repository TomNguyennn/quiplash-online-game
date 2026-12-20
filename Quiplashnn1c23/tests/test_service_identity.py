import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import azure.functions as func
from service_identity_fixtures import SERVICE_IDENTITY_SECRET, signed_identity_header

PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

from utils.service_identity import verify_service_identity


class ServiceIdentityTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(
            "os.environ", {"SERVICE_IDENTITY_SECRET": SERVICE_IDENTITY_SECRET}
        )
        environment.start()
        self.addCleanup(environment.stop)

    def request(self, body, username="Alice", timestamp=None,
                idempotency_key="operation-key-0001"):
        body_bytes = json.dumps(body).encode("utf-8")
        header = signed_identity_header(
            "POST", "prompt/create", body, username, timestamp, idempotency_key
        )
        return func.HttpRequest(
            method="POST",
            url="https://functions.example/prompt/create",
            body=body_bytes,
            headers={
                "Idempotency-Key": idempotency_key,
                "X-Quiplash-Service-Identity": header,
            },
        )

    def test_accepts_a_fresh_signature_bound_to_the_request(self):
        request = self.request({"username": "Alice", "text": "A question"})

        identity = verify_service_identity(request, "alice")

        self.assertEqual("Alice", identity)

    def test_rejects_a_signature_when_the_request_body_changes(self):
        request = self.request({"username": "Alice", "text": "Original"})
        changed_request = func.HttpRequest(
            method="POST",
            url=request.url,
            body=json.dumps({"username": "Alice", "text": "Changed"}).encode(),
            headers={
                "Idempotency-Key": "operation-key-0001",
                "X-Quiplash-Service-Identity": request.headers[
                    "X-Quiplash-Service-Identity"
                ],
            },
        )

        self.assertIsNone(verify_service_identity(changed_request, "Alice"))

    def test_rejects_an_expired_signature(self):
        request = self.request(
            {"username": "Alice"}, timestamp=int(time.time()) - 120
        )

        self.assertIsNone(verify_service_identity(request, "Alice"))

    def test_rejects_a_changed_idempotency_key(self):
        request = self.request({"username": "Alice"})
        changed_request = func.HttpRequest(
            method="POST",
            url=request.url,
            body=request.get_body(),
            headers={
                "Idempotency-Key": "changed-operation-0001",
                "X-Quiplash-Service-Identity": request.headers[
                    "X-Quiplash-Service-Identity"
                ],
            },
        )

        self.assertIsNone(verify_service_identity(changed_request, "Alice"))

    def test_rejects_identity_mismatch(self):
        request = self.request({"username": "Alice"}, username="Bob")

        self.assertIsNone(verify_service_identity(request, "Alice"))


if __name__ == "__main__":
    unittest.main()
