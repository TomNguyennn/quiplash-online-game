import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import azure.functions as func
from azure.cosmos.exceptions import CosmosHttpResponseError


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
) as cosmos_client:
    function_app = importlib.import_module("function_app")


class RegisterPlayerTests(unittest.TestCase):
    def setUp(self):
        self.container = Mock()
        self.container.query_items.return_value = iter(())
        function_app.player_container = self.container

    def request(self, payload):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/player/register",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def test_registers_valid_player(self):
        response = function_app.register_player(self.request({
            "username": "Luisx",
            "password": "pythonrulz",
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        saved_player = self.container.create_item.call_args.args[0]
        self.assertEqual("Luisx", saved_player["username"])
        self.assertEqual(0, saved_player["games_played"])
        self.assertEqual(0, saved_player["total_score"])
        self.assertTrue(saved_player["id"])
        self.assertNotIn("password", saved_player)
        self.assertTrue(saved_player["password_hash"].startswith("pbkdf2_sha256$600000$"))

    def test_accepts_length_boundaries(self):
        for username, password in (
            ("abcde", "12345678"),
            ("abcdefghijkl", "123456789012"),
            ("longpass", "x" * 128),
        ):
            with self.subTest(username=username, password=password):
                response = function_app.register_player(self.request({
                    "username": username,
                    "password": password,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual(
                    {"result": True, "msg": "OK"},
                    self.body(response),
                )

    def test_rejects_case_insensitive_duplicate(self):
        self.container.query_items.return_value = iter(("existing-id",))

        response = function_app.register_player(self.request({
            "username": "LUISX",
            "password": "pythonrulz",
        }))

        self.assertEqual(
            {"result": False, "msg": "Username already exists."},
            self.body(response),
        )
        parameters = self.container.query_items.call_args.kwargs["parameters"]
        self.assertEqual("luisx", parameters[0]["value"])
        self.container.create_item.assert_not_called()

    def test_rejects_invalid_username_lengths(self):
        for username in ("four", "thirteenchars"):
            with self.subTest(username=username):
                response = function_app.register_player(self.request({
                    "username": username,
                    "password": "pythonrulz",
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual({
                    "result": False,
                    "msg": "Username less than 5 characters or more than 12 characters.",
                }, self.body(response))

    def test_rejects_invalid_password_lengths(self):
        for password in ("short", "x" * 129):
            with self.subTest(password=password):
                response = function_app.register_player(self.request({
                    "username": "Luisx",
                    "password": password,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual({
                    "result": False,
                    "msg": "Password less than 8 characters or more than 128 characters.",
                }, self.body(response))

    def test_rejects_invalid_request(self):
        response = function_app.register_player(self.request({"username": "Luisx"}))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )

    def test_rejects_malformed_json(self):
        request = func.HttpRequest(
            method="POST",
            url="http://localhost/player/register",
            body=b"{",
        )

        response = function_app.register_player(request)

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )

    def test_returns_server_error_when_cosmos_fails(self):
        self.container.query_items.side_effect = CosmosHttpResponseError(
            message="unavailable"
        )

        with self.assertLogs(level="ERROR"):
            response = function_app.register_player(self.request({
                "username": "Luisx",
                "password": "pythonrulz",
            }))

        self.assertEqual(500, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Server error"},
            self.body(response),
        )


if __name__ == "__main__":
    unittest.main()
