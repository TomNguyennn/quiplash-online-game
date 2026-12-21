import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import azure.functions as func
from azure.cosmos.exceptions import CosmosResourceNotFoundError

from async_test_helpers import run_async


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

ENVIRONMENT = {
    "AzureCosmosDBConnectionString": "AccountEndpoint=https://example.com/;AccountKey=fake-key;",
    "DatabaseName": "quiplash",
    "PlayerContainerName": "player",
    "PromptContainerName": "prompt",
}
ADMIN_SECRET = "prompt-admin-test-secret-over-32-bytes"

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


class DeletePromptTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {"PROMPT_ADMIN_SECRET": ADMIN_SECRET})
        environment.start()
        self.addCleanup(environment.stop)
        self.player_container = Mock()
        self.player_container.query_items.side_effect = lambda **_: iter(("Luisx",))
        self.items = {
            "one": {"id": "one", "username": "Luisx", "texts": [], "tags": []},
            "two": {"id": "two", "username": "Luisx", "texts": [], "tags": []},
        }
        self.prompt_container = Mock()
        self.prompt_container.query_items.side_effect = lambda **_: iter(
            {"id": item["id"]} for item in self.items.values() if "texts" in item
        )

        def read_item(*, item, partition_key):
            if item not in self.items or self.items[item]["username"] != partition_key:
                raise CosmosResourceNotFoundError(message="Missing")
            return dict(self.items[item])

        def create_item(item):
            self.items[item["id"]] = dict(item)

        def replace_item(*, item, body):
            self.items[item] = dict(body)

        def delete_item(*, item, partition_key):
            read_item(item=item, partition_key=partition_key)
            del self.items[item]

        self.prompt_container.read_item.side_effect = read_item
        self.prompt_container.create_item.side_effect = create_item
        self.prompt_container.replace_item.side_effect = replace_item
        self.prompt_container.delete_item.side_effect = delete_item
        function_app.player_container = self.player_container
        function_app.prompt_container = self.prompt_container

    def request(self, payload, *, route="prompt/delete", admin=True, key="delete-operation-0001"):
        headers = {"Idempotency-Key": key}
        if admin:
            headers["X-Quiplash-Admin-Secret"] = ADMIN_SECRET
        return func.HttpRequest(
            method="POST", url=f"http://localhost/{route}",
            body=json.dumps(payload).encode(), headers=headers,
        )

    def result(self, request, *, preview=False):
        handler = function_app.preview_prompt_deletion if preview else function_app.delete_prompts
        return run_async(handler(request))

    def body(self, result):
        return json.loads(result.get_body())

    def test_preview_lists_only_saved_prompts_for_an_admin(self):
        result = self.result(self.request({"username": "LUISX"}, route="prompt/delete/preview"), preview=True)

        self.assertEqual({"username": "Luisx", "prompt-ids": ["one", "two"]}, self.body(result))

    def test_deletion_retries_do_not_remove_a_new_prompt(self):
        request = self.request({"username": "LUISX", "prompt-ids": ["one", "two"]})

        first = self.result(request)
        self.items["new"] = {"id": "new", "username": "Luisx", "texts": [], "tags": []}
        retry = self.result(request)

        self.assertEqual(200, first.status_code)
        self.assertEqual(200, retry.status_code)
        self.assertEqual({"result": True, "msg": "2 prompts deleted"}, self.body(retry))
        self.assertIn("new", self.items)
        self.assertEqual(2, self.prompt_container.delete_item.call_count)

    def test_changed_prompt_ids_with_the_same_key_conflict(self):
        self.result(self.request({"username": "Luisx", "prompt-ids": ["one"]}))

        result = self.result(self.request({"username": "Luisx", "prompt-ids": ["two"]}))

        self.assertEqual(409, result.status_code)
        self.assertIn("two", self.items)

    def test_missing_admin_secret_is_rejected_before_lookup(self):
        result = self.result(self.request({"username": "Luisx", "prompt-ids": ["one"]}, admin=False))

        self.assertEqual(403, result.status_code)
        self.player_container.query_items.assert_not_called()

    def test_missing_player_and_invalid_input_are_rejected(self):
        self.player_container.query_items.side_effect = lambda **_: iter(())
        missing = self.result(self.request({"username": "unknown", "prompt-ids": ["one"]}))
        invalid = self.result(self.request({"username": "Luisx", "prompt-ids": []}))

        self.assertEqual(404, missing.status_code)
        self.assertEqual(400, invalid.status_code)


if __name__ == "__main__":
    unittest.main()
