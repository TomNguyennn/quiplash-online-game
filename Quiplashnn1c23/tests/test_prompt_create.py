import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from service_identity_fixtures import SERVICE_IDENTITY_SECRET, signed_identity_header
from async_test_helpers import run_async

import azure.functions as func


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

ENVIRONMENT = {
    "AzureCosmosDBConnectionString": "AccountEndpoint=https://example.com/;AccountKey=fake-key;",
    "DatabaseName": "quiplash",
    "PlayerContainerName": "player",
    "PromptContainerName": "prompt",
    "TranslationEndpoint": "https://api.cognitive.microsofttranslator.com",
    "TranslationKey": "translation-key",
    "TranslationLocation": "uksouth",
    "ContentSafetyEndpoint": "https://safety.example.com",
    "ContentSafetyKey": "safety-key",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


def translations():
    return [
        {"language": language, "text": f"translated-{language}"}
        for language in function_app.SUPPORTED_LANGUAGES
    ]


class CreatePromptTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {"SERVICE_IDENTITY_SECRET": SERVICE_IDENTITY_SECRET})
        environment.start()
        self.addCleanup(environment.stop)
        self.player_container = Mock()
        self.player_container.query_items.side_effect = lambda **_: iter(("Luisx",))
        self.prompt_container = Mock()
        self.prompt_documents = {}
        self.prompt_container.read_item.side_effect = self.read_prompt
        self.prompt_container.create_item.side_effect = self.create_prompt
        self.prompt_container.replace_item.side_effect = self.replace_prompt
        function_app.player_container = self.player_container
        function_app.prompt_container = self.prompt_container

    def read_prompt(self, *, item, partition_key):
        from azure.cosmos.exceptions import CosmosResourceNotFoundError

        prompt = self.prompt_documents.get((item, partition_key))
        if prompt is None:
            raise CosmosResourceNotFoundError(status_code=404, message="not found")
        return dict(prompt)

    def create_prompt(self, prompt):
        from azure.cosmos.exceptions import CosmosResourceExistsError

        key = (prompt["id"], prompt["username"])
        if key in self.prompt_documents:
            raise CosmosResourceExistsError(status_code=409, message="already exists")
        stored = {**prompt, "_etag": "etag-1"}
        self.prompt_documents[key] = stored
        return stored

    def replace_prompt(self, *, item, body, etag, **_):
        from azure.cosmos.exceptions import CosmosHttpResponseError

        key = (item, body["username"])
        current = self.prompt_documents.get(key)
        if current is None or current["_etag"] != etag:
            raise CosmosHttpResponseError(status_code=412, message="etag changed")
        stored = {**body, "_etag": "etag-2"}
        self.prompt_documents[key] = stored
        return stored

    def request(
        self,
        payload,
        idempotency_key="prompt-operation-0001",
        include_identity=True,
        route="prompt/create",
    ):
        headers = {"Idempotency-Key": idempotency_key}
        if include_identity and isinstance(payload.get("username"), str):
            headers["X-Quiplash-Service-Identity"] = signed_identity_header(
                "POST", route, payload, payload["username"],
                idempotency_key=idempotency_key,
            )
        return func.HttpRequest(
            method="POST",
            url=f"http://localhost/{route}",
            body=json.dumps(payload).encode(),
            headers=headers,
        )

    def body(self, response):
        return json.loads(response.get_body())

    def valid_payload(self):
        return {
            "text": "The most useless Python one-line program",
            "username": "LUISX",
            "tags": ["Coding", "coding", "Fun"],
        }

    def test_creates_all_translations_and_keeps_original_source(self):
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "en", "score": 1.0}, translations())),
        ) as translate:
            response = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual(200, response.status_code)
        saved_prompt = next(iter(self.prompt_documents.values()))
        self.assertEqual({
            "result": True,
            "msg": "OK",
            "operationId": saved_prompt["id"],
            "status": "completed",
        }, self.body(response))
        self.assertEqual("Luisx", saved_prompt["username"])
        self.assertEqual(["Coding", "Fun"], saved_prompt["tags"])
        self.assertEqual(list(function_app.SUPPORTED_LANGUAGES), [
            text["language"] for text in saved_prompt["texts"]
        ])
        self.assertEqual(self.valid_payload()["text"], saved_prompt["texts"][0]["text"])
        self.assertIn("idempotency_fingerprint", saved_prompt)

    def test_retries_reuse_the_same_prompt_id(self):
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "en", "score": 1.0}, translations())),
        ) as translate:
            first = run_async(function_app.create_prompt(self.request(self.valid_payload())))
            saved_prompt = next(iter(self.prompt_documents.values()))
            retry = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual(200, first.status_code)
        self.assertEqual(200, retry.status_code, self.body(retry))
        self.assertEqual(1, self.prompt_container.create_item.call_count)
        self.assertEqual(1, translate.await_count)
        self.assertEqual(saved_prompt["id"], self.body(retry)["operationId"])
        self.assertEqual("completed", self.body(retry)["status"])

    def test_same_prompt_key_with_changed_content_is_rejected(self):
        prompt_id = function_app.prompt_operation_id("Luisx", "prompt-operation-0001")
        self.prompt_documents[(prompt_id, "Luisx")] = {
            "id": prompt_id,
            "username": "Luisx",
            "idempotency_fingerprint": "existing-fingerprint",
            "operation_status": "completed",
            "_etag": "etag-1",
        }
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "en", "score": 1.0}, translations())),
        ):
            response = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual(409, response.status_code)

    def test_an_active_translation_returns_its_durable_pending_operation(self):
        payload = self.valid_payload()
        prompt_id = function_app.prompt_operation_id("Luisx", "prompt-operation-0001")
        fingerprint = function_app.prompt_request_fingerprint("Luisx", function_app.PromptCreateInput.model_validate(payload))
        self.prompt_documents[(prompt_id, "Luisx")] = {
            "id": prompt_id,
            "username": "Luisx",
            "idempotency_fingerprint": fingerprint,
            "operation_status": "processing",
            "lease_expires_at": int(function_app.time.time()) + 30,
            "lease_token": "claimed-worker",
            "_etag": "etag-1",
        }
        with patch.object(function_app, "translate_prompt", new=AsyncMock()) as translate:
            response = run_async(function_app.create_prompt(self.request(payload)))

        self.assertEqual(202, response.status_code)
        self.assertEqual(prompt_id, self.body(response)["operationId"])
        self.assertEqual("pending", self.body(response)["status"])
        translate.assert_not_awaited()

    def test_an_expired_translation_lease_fences_the_old_worker(self):
        operation_id = function_app.prompt_operation_id("Luisx", "prompt-operation-0001")
        fingerprint = "request-fingerprint"
        self.prompt_documents[(operation_id, "Luisx")] = {
            "id": operation_id,
            "username": "Luisx",
            "idempotency_fingerprint": fingerprint,
            "operation_status": "processing",
            "lease_token": "expired-worker",
            "lease_expires_at": 0,
            "_etag": "etag-1",
        }

        claim = run_async(function_app.acquire_prompt_operation(
            "Luisx", operation_id, fingerprint
        ))
        old_worker_completed = run_async(function_app.finish_prompt_operation(
            "Luisx", operation_id, "expired-worker", {
                "id": operation_id,
                "username": "Luisx",
                "texts": [],
                "tags": ["fun"],
            },
        ))
        new_worker_completed = run_async(function_app.finish_prompt_operation(
            "Luisx", operation_id, claim["lease_token"], {
                "id": operation_id,
                "username": "Luisx",
                "texts": [],
                "tags": ["fun"],
            },
        ))

        self.assertEqual("claimed", claim["status"])
        self.assertNotEqual("expired-worker", claim["lease_token"])
        self.assertFalse(old_worker_completed)
        self.assertTrue(new_worker_completed)
        self.assertEqual("completed", self.prompt_documents[(operation_id, "Luisx")]["operation_status"])

    def test_prompt_status_returns_the_completed_operation(self):
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "en", "score": 1.0}, translations())),
        ):
            run_async(function_app.create_prompt(self.request(self.valid_payload())))
        request = self.request(
            {"username": "LUISX"}, route="prompt/status"
        )

        result = run_async(function_app.prompt_operation_status(request))

        self.assertEqual(200, result.status_code)
        self.assertEqual("completed", self.body(result)["status"])
        self.assertEqual(
            function_app.prompt_operation_id("Luisx", "prompt-operation-0001"),
            self.body(result)["operationId"],
        )

    def test_rejects_prompt_and_tag_boundaries(self):
        cases = (
            ({**self.valid_payload(), "text": "x" * 19},
             "Prompt less than 20 characters or more than 100 characters."),
            ({**self.valid_payload(), "text": "x" * 101},
             "Prompt less than 20 characters or more than 100 characters."),
            ({**self.valid_payload(), "tags": []},
             "There must be at least one tag."),
            ({**self.valid_payload(), "tags": ["x"]},
             "Tag less than 2 characters or more than 10 characters."),
            ({**self.valid_payload(), "tags": ["x" * 11]},
             "Tag less than 2 characters or more than 10 characters."),
        )
        for payload, message in cases:
            with self.subTest(message=message, payload=payload):
                response = run_async(function_app.create_prompt(self.request(payload)))
                self.assertEqual({"result": False, "msg": message}, self.body(response))

        self.prompt_container.create_item.assert_not_called()

    def test_requires_idempotency_key(self):
        response = run_async(function_app.create_prompt(
            self.request(self.valid_payload(), idempotency_key="short")
        ))

        self.assertEqual(400, response.status_code)
        self.player_container.query_items.assert_not_called()

    def test_rejects_missing_service_identity_before_lookup(self):
        request = self.request(self.valid_payload(), include_identity=False)

        response = run_async(function_app.create_prompt(request))

        self.assertEqual(401, response.status_code)
        self.player_container.query_items.assert_not_called()

    def test_rejects_unsupported_language(self):
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "fr", "score": 1.0}, translations())),
        ):
            response = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual("failed", self.body(response)["status"])
        self.assertEqual("Unsupported language.", self.body(response)["msg"])
        self.assertEqual(36, len(self.body(response)["operationId"]))
        self.assertEqual("failed", next(iter(self.prompt_documents.values()))["operation_status"])

    def test_rejects_low_language_confidence(self):
        with patch.object(
            function_app,
            "translate_prompt",
            new=AsyncMock(return_value=({"language": "en", "score": 0.1}, translations())),
        ):
            response = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual("failed", self.body(response)["status"])
        self.assertEqual("Unsupported language.", self.body(response)["msg"])

    def test_rejects_missing_player_before_translation(self):
        self.player_container.query_items.side_effect = lambda **_: iter(())
        with patch.object(function_app, "translate_prompt", new=AsyncMock()) as translate:
            response = run_async(function_app.create_prompt(self.request(self.valid_payload())))

        self.assertEqual(404, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Player not found."},
            self.body(response),
        )
        translate.assert_not_awaited()

    def test_uses_2026_nmt_translation_request(self):
        service_result = {
            "value": [{
                "detectedLanguage": {"language": "en", "score": 1.0},
                "translations": translations(),
            }]
        }
        with patch.dict(os.environ, ENVIRONMENT), patch.object(
            function_app, "post_json", new=AsyncMock(return_value=service_result)
        ) as post:
            detected, translated = run_async(function_app.translate_prompt("Hello world"))

        self.assertEqual("en", detected["language"])
        self.assertEqual(translations(), translated)
        url, body, headers = post.call_args.args
        self.assertEqual(
            "https://api.cognitive.microsofttranslator.com/translate?api-version=2026-06-06",
            url,
        )
        self.assertEqual("uksouth", headers["Ocp-Apim-Subscription-Region"])
        self.assertEqual(
            [
                {"language": language, "deploymentName": "general"}
                for language in function_app.SUPPORTED_LANGUAGES
            ],
            body["inputs"][0]["targets"],
        )

    def test_post_json_uses_an_async_http_client(self):
        import httpx

        captured_requests = []
        transport = httpx.MockTransport(lambda request: (
            captured_requests.append(request) or httpx.Response(200, json={"ok": True})
        ))
        client = httpx.AsyncClient(transport=transport, timeout=15)
        with patch.object(function_app.httpx, "AsyncClient", return_value=client):
            result = run_async(function_app.post_json(
                "https://example.com",
                {"text": "hello"},
                {"Authorization": "key"},
            ))

        self.assertEqual({"ok": True}, result)
        self.assertEqual(1, len(captured_requests))
        self.assertEqual("POST", captured_requests[0].method)
        self.assertEqual({"text": "hello"}, json.loads(captured_requests[0].content))
        self.assertEqual("key", captured_requests[0].headers["Authorization"])


if __name__ == "__main__":
    unittest.main()
