import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from async_test_helpers import run_async

import azure.functions as func


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

ENVIRONMENT = {
    "AzureCosmosDBConnectionString": "AccountEndpoint=https://example.com/;AccountKey=fake-key;",
    "DatabaseName": "quiplash",
    "PlayerContainerName": "player",
    "PromptContainerName": "prompt",
    "ContentSafetyEndpoint": "https://safety.example.com",
    "ContentSafetyKey": "safety-key",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


def analysis(*severities):
    return {
        "categoriesAnalysis": [
            {"category": category, "severity": severity}
            for category, severity in zip(
                ("Hate", "SelfHarm", "Sexual", "Violence"), severities
            )
        ]
    }


class ModeratePromptTests(unittest.TestCase):
    def setUp(self):
        self.prompt_container = Mock()
        self.documents = {}
        self.prompts = {}
        self.prompt_container.read_item.side_effect = self.read_document
        self.prompt_container.create_item.side_effect = self.create_document
        self.prompt_container.replace_item.side_effect = self.replace_document
        self.prompt_container.query_items.side_effect = self.query_prompts
        function_app.prompt_container = self.prompt_container

    def read_document(self, *, item, partition_key):
        from azure.cosmos.exceptions import CosmosResourceNotFoundError

        document = self.documents.get((item, partition_key))
        if document is None:
            raise CosmosResourceNotFoundError(status_code=404, message="not found")
        return dict(document)

    def create_document(self, document):
        from azure.cosmos.exceptions import CosmosResourceExistsError

        key = (document["id"], document["username"])
        if key in self.documents:
            raise CosmosResourceExistsError(status_code=409, message="already exists")
        stored = {**document, "_etag": "etag-1"}
        self.documents[key] = stored
        return stored

    def replace_document(self, *, item, body, etag, **_):
        from azure.cosmos.exceptions import CosmosHttpResponseError

        key = (item, body["username"])
        current = self.documents.get(key)
        if current is None or current["_etag"] != etag:
            raise CosmosHttpResponseError(status_code=412, message="etag changed")
        stored = {**body, "_etag": f"etag-{int(etag.split('-')[1]) + 1}"}
        self.documents[key] = stored
        return stored

    def query_prompts(self, **query):
        prompt_id = next((
            parameter["value"]
            for parameter in query.get("parameters", [])
            if parameter["name"] == "@id"
        ), None)
        prompt = self.prompts.get(prompt_id)
        return iter((prompt,) if prompt else ())

    def request(self, payload, route="prompt/moderate", idempotency_key="moderation-operation-001"):
        return func.HttpRequest(
            method="POST",
            url=f"http://localhost/{route}",
            body=json.dumps(payload).encode(),
            headers={"Idempotency-Key": idempotency_key},
        )

    def body(self, response):
        return json.loads(response.get_body())

    def test_returns_safe_and_unsafe_averages_and_ignores_missing_ids(self):
        self.prompts = {
            "unsafe": {"id": "unsafe", "texts": [{"language": "en", "text": "bad"}]},
            "safe": {"id": "safe", "texts": [{"language": "en", "text": "fine"}]},
        }
        with patch.object(
            function_app,
            "moderate_text",
            new=AsyncMock(side_effect=(analysis(4, 4, 2, 2), analysis(0, 0, 2, 0))),
        ) as moderate:
            payload = {"prompt-ids": ["unsafe", "safe", "missing"]}
            response = run_async(function_app.moderate_prompts(self.request(payload)))
            retry = run_async(function_app.moderate_prompts(self.request(payload)))
            status = run_async(function_app.moderation_operation_status(self.request(
                payload, route="prompt/moderate/status"
            )))

        self.assertEqual(200, response.status_code)
        self.assertEqual("completed", self.body(response)["status"])
        self.assertEqual([
            {"prompt-id": "unsafe", "outcome": True, "average_severity": 3.0},
            {"prompt-id": "safe", "outcome": False, "average_severity": 0.5},
        ], self.body(response)["success"])
        self.assertEqual(self.body(response), self.body(retry))
        self.assertEqual(self.body(response), self.body(status))
        self.assertEqual(2, moderate.await_count)

    def test_returns_pending_for_an_active_moderation_operation(self):
        operation_id = function_app.moderation_operation_id("moderation-operation-001")
        fingerprint = function_app.moderation_request_fingerprint(["prompt-1"])
        self.documents[(operation_id, function_app.MODERATION_OPERATION_PARTITION)] = {
            "id": operation_id,
            "username": function_app.MODERATION_OPERATION_PARTITION,
            "operation_status": "processing",
            "idempotency_fingerprint": fingerprint,
            "lease_token": "active-worker",
            "lease_expires_at": int(function_app.time.time()) + 30,
            "_etag": "etag-1",
        }
        with patch.object(function_app, "moderate_text", new=AsyncMock()) as moderate:
            response = run_async(function_app.moderate_prompts(self.request({
                "prompt-ids": ["prompt-1"]
            })))

        self.assertEqual(202, response.status_code)
        self.assertEqual("pending", self.body(response)["status"])
        moderate.assert_not_awaited()

    def test_requires_an_idempotency_key(self):
        request = func.HttpRequest(
            method="POST",
            url="http://localhost/prompt/moderate",
            body=json.dumps({"prompt-ids": []}).encode(),
        )

        response = run_async(function_app.moderate_prompts(request))

        self.assertEqual(400, response.status_code)

    def test_expired_moderation_lease_fences_the_old_worker(self):
        operation_id = function_app.moderation_operation_id("moderation-operation-001")
        fingerprint = function_app.moderation_request_fingerprint(["prompt-1"])
        self.documents[(operation_id, function_app.MODERATION_OPERATION_PARTITION)] = {
            "id": operation_id,
            "username": function_app.MODERATION_OPERATION_PARTITION,
            "operation_status": "processing",
            "idempotency_fingerprint": fingerprint,
            "lease_token": "expired-worker",
            "lease_expires_at": 0,
            "_etag": "etag-1",
        }

        claim = run_async(function_app.acquire_moderation_operation(operation_id, fingerprint))
        old_worker_completed = run_async(function_app.finish_moderation_operation(
            operation_id, "expired-worker", [{"prompt-id": "prompt-1"}]
        ))
        new_worker_completed = run_async(function_app.finish_moderation_operation(
            operation_id, claim["lease_token"], [{"prompt-id": "prompt-1"}]
        ))

        self.assertEqual("claimed", claim["status"])
        self.assertNotEqual("expired-worker", claim["lease_token"])
        self.assertFalse(old_worker_completed)
        self.assertTrue(new_worker_completed)

    def test_status_poll_reclaims_an_expired_operation_and_finishes_it(self):
        prompt_ids = ["prompt-1"]
        key = "moderation-operation-001"
        operation_id = function_app.moderation_operation_id(key)
        fingerprint = function_app.moderation_request_fingerprint(prompt_ids)
        self.documents[(operation_id, function_app.MODERATION_OPERATION_PARTITION)] = {
            "id": operation_id,
            "username": function_app.MODERATION_OPERATION_PARTITION,
            "operation_status": "processing",
            "idempotency_fingerprint": fingerprint,
            "lease_token": "expired-worker",
            "lease_expires_at": 0,
            "_etag": "etag-1",
        }
        self.prompts["prompt-1"] = {
            "id": "prompt-1",
            "texts": [{"language": "en", "text": "A safe prompt"}],
        }
        with patch.object(
            function_app,
            "moderate_text",
            new=AsyncMock(return_value=analysis(0, 0, 0, 0)),
        ) as moderate:
            status = run_async(function_app.moderation_operation_status(self.request(
                {"prompt-ids": prompt_ids},
                route="prompt/moderate/status",
                idempotency_key=key,
            )))

        self.assertEqual(200, status.status_code)
        self.assertEqual("completed", self.body(status)["status"])
        self.assertEqual(1, moderate.await_count)

    def test_rejects_invalid_request(self):
        response = run_async(function_app.moderate_prompts(self.request({
            "prompt-ids": [123]
        })))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )

    def test_uses_content_safety_text_api(self):
        with patch.dict(os.environ, ENVIRONMENT), patch.object(
            function_app,
            "post_json",
            new=AsyncMock(return_value=analysis(0, 0, 0, 0)),
        ) as post:
            result = run_async(function_app.moderate_text("English prompt"))

        self.assertEqual(analysis(0, 0, 0, 0), result)
        url, body, headers = post.call_args.args
        self.assertEqual(
            "https://safety.example.com/contentsafety/text:analyze?api-version=2024-09-01",
            url,
        )
        self.assertEqual("FourSeverityLevels", body["outputType"])
        self.assertEqual("safety-key", headers["Ocp-Apim-Subscription-Key"])


if __name__ == "__main__":
    unittest.main()
