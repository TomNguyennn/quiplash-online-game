import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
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


class GetPromptTests(unittest.TestCase):
    def setUp(self):
        self.prompt_container = Mock()
        function_app.prompt_container = self.prompt_container

    def request(self, payload):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/utils/get",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def get_prompts(self, request):
        return run_async(function_app.get_prompts(request))

    def test_returns_prompts_matching_any_tag_case_insensitively(self):
        coding_prompt = {
            "id": "one",
            "username": "Luisx",
            "texts": [{"language": "en", "text": "Coding prompt"}],
            "tags": ["Coding", "Fun"],
        }
        other_prompt = {
            "id": "two",
            "username": "Luisx",
            "texts": [{"language": "en", "text": "Other prompt"}],
            "tags": ["Other"],
        }
        self.prompt_container.query_items.return_value = iter((
            coding_prompt,
            other_prompt,
        ))

        response = self.get_prompts(self.request({
            "players": ["LUISX", "missing"],
            "tag_list": ["coding"],
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual([coding_prompt], self.body(response))
        parameters = self.prompt_container.query_items.call_args.kwargs["parameters"]
        self.assertCountEqual(["luisx", "missing"], parameters[0]["value"])

    def test_returns_empty_list_when_nothing_matches(self):
        self.prompt_container.query_items.return_value = iter(({
            "id": "one",
            "username": "Luisx",
            "texts": [],
            "tags": ["Other"],
        },))

        response = self.get_prompts(self.request({
            "players": ["Luisx"],
            "tag_list": ["Coding"],
        }))

        self.assertEqual([], self.body(response))

    def test_empty_filters_return_empty_without_querying(self):
        response = self.get_prompts(self.request({
            "players": [],
            "tag_list": ["Coding"],
        }))

        self.assertEqual([], self.body(response))
        self.prompt_container.query_items.assert_not_called()

    def test_rejects_invalid_request(self):
        response = self.get_prompts(self.request({
            "players": "Luisx",
            "tag_list": ["Coding"],
        }))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )


if __name__ == "__main__":
    unittest.main()
