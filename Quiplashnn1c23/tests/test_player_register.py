import importlib
import hashlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import azure.functions as func
from azure.cosmos.exceptions import CosmosHttpResponseError, CosmosResourceExistsError
from async_test_helpers import run_async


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
        self.container.query_items.side_effect = lambda **_: iter(())
        function_app.player_container = self.container

    def request(self, payload, idempotency_key="register-operation-0001"):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/player/register",
            body=json.dumps(payload).encode(),
            headers={"Idempotency-Key": idempotency_key},
        )

    def body(self, response):
        return json.loads(response.get_body())

    def register_player(self, request):
        return run_async(function_app.register_player(request))

    def test_registers_valid_player(self):
        response = self.register_player(self.request({
            "username": "Luisx",
            "password": "pythonrulz",
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        saved_player = self.container.create_item.call_args.args[0]
        self.assertEqual("Luisx", saved_player["username"])
        self.assertEqual("luisx", saved_player["normalized_username"])
        self.assertEqual(0, saved_player["games_played"])
        self.assertEqual(0, saved_player["total_score"])
        self.assertTrue(saved_player["id"])
        self.assertEqual("luisx", saved_player["normalized_username"])
        self.assertNotIn("password", saved_player)
        self.assertTrue(saved_player["password_hash"].startswith("pbkdf2_sha256$600000$"))
        self.assertTrue(saved_player["registration_operation_id"])

    def test_accepts_length_boundaries(self):
        for username, password in (
            ("abcde", "12345678"),
            ("abcdefghijkl", "123456789012"),
            ("longpass", "x" * 128),
        ):
            with self.subTest(username=username, password=password):
                response = self.register_player(self.request({
                    "username": username,
                    "password": password,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual(
                    {"result": True, "msg": "OK"},
                    self.body(response),
                )

    def test_rejects_case_insensitive_duplicate(self):
        self.container.query_items.side_effect = lambda **_: iter(({
            "id": "existing-id", "username": "Luisx", "password_hash": "stored",
            "registration_operation_id": "another-operation",
        },))

        response = self.register_player(self.request({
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

    def test_registration_retry_returns_success_without_creating_a_second_account(self):
        accounts = {}
        self.container.query_items.side_effect = lambda **kwargs: iter(
            [accounts[kwargs["parameters"][0]["value"]]]
            if kwargs["parameters"][0]["value"] in accounts else []
        )

        def create_account(account):
            accounts[account["username"].casefold()] = account

        self.container.create_item.side_effect = create_account
        payload = {"username": "Luisx", "password": "pythonrulz"}

        first = self.register_player(self.request(payload))
        retry = self.register_player(self.request(payload))

        self.assertEqual(200, first.status_code)
        self.assertEqual(200, retry.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(retry))
        self.assertEqual(1, self.container.create_item.call_count)

    def test_concurrent_case_insensitive_registration_uses_same_atomic_player_id(self):
        operation_id = hashlib.sha256(
            b"luisx:register-operation-0001"
        ).hexdigest()
        stable_player_id = str(function_app.uuid.uuid5(
            function_app.uuid.NAMESPACE_URL, "quiplash:player:luisx"
        ))
        self.container.create_item.side_effect = CosmosResourceExistsError(
            status_code=409, message="already exists"
        )
        self.container.read_item.return_value = {
            "id": stable_player_id, "username": "Luisx",
            "registration_operation_id": operation_id,
        }
        with patch.object(function_app, "verify_login", return_value=True):
            response = self.register_player(self.request({
                "username": "LUISX", "password": "pythonrulz",
            }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        self.container.create_item.assert_called_once()
        created = self.container.create_item.call_args.args[0]
        self.assertEqual(stable_player_id, self.container.read_item.call_args.kwargs["item"])
        self.assertEqual(created["id"], stable_player_id)

    def test_existing_account_collision_reads_normalized_partition_after_cutover(self):
        operation_id = hashlib.sha256(b"luisx:register-operation-0001").hexdigest()
        stable_player_id = str(function_app.uuid.uuid5(
            function_app.uuid.NAMESPACE_URL, "quiplash:player:luisx"
        ))
        self.container.create_item.side_effect = CosmosResourceExistsError(
            status_code=409, message="already exists"
        )
        self.container.read_item.return_value = {
            "id": stable_player_id, "username": "Luisx",
            "registration_operation_id": operation_id,
        }
        with patch.dict(os.environ, {"PlayerPartitionKeyPath": "/normalized_username"}), \
                patch.object(function_app, "verify_login", return_value=True):
            response = self.register_player(self.request({
                "username": "LUISX", "password": "pythonrulz",
            }))

        self.assertEqual(200, response.status_code)
        self.assertEqual("luisx", self.container.read_item.call_args.kwargs["partition_key"])

    def test_requires_registration_idempotency_key(self):
        response = self.register_player(self.request(
            {"username": "Luisx", "password": "pythonrulz"}, idempotency_key="short"
        ))
        self.assertEqual(400, response.status_code)

    def test_rejects_invalid_username_lengths(self):
        for username in ("four", "thirteenchars"):
            with self.subTest(username=username):
                response = self.register_player(self.request({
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
                response = self.register_player(self.request({
                    "username": "Luisx",
                    "password": password,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual({
                    "result": False,
                    "msg": "Password less than 8 characters or more than 128 characters.",
                }, self.body(response))

    def test_rejects_invalid_request(self):
        response = self.register_player(self.request({"username": "Luisx"}))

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
            headers={"Idempotency-Key": "register-operation-0001"},
        )

        response = self.register_player(request)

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
            response = self.register_player(self.request({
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
