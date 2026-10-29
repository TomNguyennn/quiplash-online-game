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
    "PromptsContainerName": "prompt",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


class UpdatePlayerTests(unittest.TestCase):
    def setUp(self):
        self.container = Mock()
        self.container.query_items.return_value = iter(("player-id",))
        function_app.player_container = self.container

    def request(self, payload):
        return func.HttpRequest(
            method="PUT",
            url="http://localhost/player/update",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def test_adds_games_and_score_case_insensitively(self):
        response = function_app.update_player(self.request({
            "username": "LUISX",
            "add_to_games_played": 2,
            "add_to_score": 50,
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        parameters = self.container.query_items.call_args.kwargs["parameters"]
        self.assertEqual("luisx", parameters[0]["value"])
        self.container.patch_item.assert_called_once_with(
            item="player-id",
            partition_key="player-id",
            patch_operations=[
                {"op": "incr", "path": "/games_played", "value": 2},
                {"op": "incr", "path": "/total_score", "value": 50},
            ],
        )

    def test_accepts_zero_increments(self):
        response = function_app.update_player(self.request({
            "username": "Luisx",
            "add_to_games_played": 0,
            "add_to_score": 0,
        }))

        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        self.container.patch_item.assert_called_once()

    def test_rejects_negative_scores_without_updating(self):
        for games, score in ((-1, 0), (0, -1)):
            with self.subTest(games=games, score=score):
                self.container.reset_mock()
                response = function_app.update_player(self.request({
                    "username": "Luisx",
                    "add_to_games_played": games,
                    "add_to_score": score,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual(
                    {"result": False, "msg": "Invalid scores."},
                    self.body(response),
                )
                self.container.patch_item.assert_not_called()

    def test_rejects_nonexistent_player_without_updating(self):
        self.container.query_items.return_value = iter(())

        response = function_app.update_player(self.request({
            "username": "missing",
            "add_to_games_played": 1,
            "add_to_score": 10,
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Player does not exist."},
            self.body(response),
        )
        self.container.patch_item.assert_not_called()

    def test_rejects_invalid_request(self):
        response = function_app.update_player(self.request({
            "username": "Luisx",
            "add_to_games_played": 1,
        }))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )
        self.container.patch_item.assert_not_called()

    def test_returns_server_error_when_cosmos_fails(self):
        self.container.query_items.side_effect = CosmosHttpResponseError(
            message="unavailable"
        )

        with self.assertLogs(level="ERROR"):
            response = function_app.update_player(self.request({
                "username": "Luisx",
                "add_to_games_played": 1,
                "add_to_score": 10,
            }))

        self.assertEqual(500, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Server error"},
            self.body(response),
        )


if __name__ == "__main__":
    unittest.main()
