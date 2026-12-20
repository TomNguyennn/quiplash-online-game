import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch
from async_test_helpers import run_async

import azure.functions as func


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

ENVIRONMENT = {
    "AzureCosmosDBConnectionString": "AccountEndpoint=https://example.com/;AccountKey=fake-key;",
    "DatabaseName": "quiplash",
    "PlayerContainerName": "player",
    "PromptContainerName": "prompt",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


class DeletePromptTests(unittest.TestCase):
    def setUp(self):
        self.player_container = Mock()
        self.player_container.query_items.return_value = iter(("Luisx",))
        self.prompt_container = Mock()
        function_app.player_container = self.player_container
        function_app.prompt_container = self.prompt_container

    def request(self, payload):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/prompt/delete",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def delete_prompts(self, request):
        return run_async(function_app.delete_prompts(request))

    def test_deletes_all_prompts_for_case_insensitive_username(self):
        self.prompt_container.query_items.return_value = iter((
            {"id": "one", "username": "Luisx"},
            {"id": "two", "username": "Luisx"},
        ))

        response = self.delete_prompts(self.request({"username": "LUISX"}))

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            {"result": True, "msg": "2 prompts deleted"},
            self.body(response),
        )
        self.prompt_container.delete_item.assert_has_calls((
            call(item="one", partition_key="Luisx"),
            call(item="two", partition_key="Luisx"),
        ))

    def test_returns_zero_when_player_has_no_prompts(self):
        self.prompt_container.query_items.return_value = iter(())

        response = self.delete_prompts(self.request({"username": "Luisx"}))

        self.assertEqual(
            {"result": True, "msg": "0 prompts deleted"},
            self.body(response),
        )

    def test_rejects_missing_player(self):
        self.player_container.query_items.return_value = iter(())

        response = self.delete_prompts(self.request({"username": "missing"}))

        self.assertEqual(404, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Player not found so cannot be deleted"},
            self.body(response),
        )
        self.prompt_container.delete_item.assert_not_called()

    def test_rejects_invalid_request(self):
        response = self.delete_prompts(self.request({}))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )


if __name__ == "__main__":
    unittest.main()
