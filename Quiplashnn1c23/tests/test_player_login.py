import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import azure.functions as func
from async_test_helpers import run_async


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))
from utils.passwords import hash_password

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


class LoginPlayerTests(unittest.TestCase):
    def setUp(self):
        self.container = Mock()
        function_app.player_container = self.container

    def request(self, username="LUISX", password="pythonrulz"):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/player/login",
            body=json.dumps({
                "username": username,
                "password": password,
            }).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def login_player(self, request):
        return run_async(function_app.login_player(request))

    def test_logs_in_with_case_insensitive_username(self):
        self.container.query_items.return_value = iter(({
            "id": "player-id", "username": "Luisx", "password_hash": hash_password("pythonrulz")
        },))

        response = self.login_player(self.request())

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK", "player": {
            "id": "player-id", "username": "Luisx",
        }}, self.body(response))
        parameters = self.container.query_items.call_args.kwargs["parameters"]
        self.assertEqual("luisx", parameters[0]["value"])
        self.assertEqual(1, len(parameters))

    def test_rejects_incorrect_credentials(self):
        self.container.query_items.return_value = iter(())

        response = self.login_player(self.request(password="wrongpass"))

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Username or password incorrect."},
            self.body(response),
        )


if __name__ == "__main__":
    unittest.main()
