import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
from service_identity_fixtures import SERVICE_IDENTITY_SECRET, signed_identity_header
from async_test_helpers import run_async

import azure.functions as func
from azure.cosmos.exceptions import CosmosBatchOperationError, CosmosHttpResponseError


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


class UpdatePlayerTests(unittest.TestCase):
    def setUp(self):
        environment = patch.dict(os.environ, {"SERVICE_IDENTITY_SECRET": SERVICE_IDENTITY_SECRET})
        environment.start()
        self.addCleanup(environment.stop)
        self.container = Mock()
        self.container.query_items.side_effect = lambda **_: iter(({
            "id": "player-id", "username": "Luisx",
        },))
        self.container.read_item.return_value = {
            "id": "player-id", "username": "Luisx", "games_played": 0,
            "total_score": 0, "score_awards": {}, "_etag": "v1",
        }
        function_app.player_container = self.container

    def request(self, payload, idempotency_key="score-operation-0001", include_identity=True):
        body = json.dumps(payload).encode()
        headers = {"Idempotency-Key": idempotency_key}
        if include_identity and isinstance(payload.get("username"), str):
            headers["X-Quiplash-Service-Identity"] = signed_identity_header(
                "PUT", "player/update", payload, payload["username"],
                idempotency_key=idempotency_key,
            )
        return func.HttpRequest(
            method="PUT",
            url="http://localhost/player/update",
            body=body,
            headers=headers,
        )

    def body(self, response):
        return json.loads(response.get_body())

    def update_player(self, request):
        return run_async(function_app.update_player(request))

    def test_adds_games_and_score_case_insensitively(self):
        response = self.update_player(self.request({
            "username": "LUISX",
            "add_to_games_played": 2,
            "add_to_score": 50,
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        parameters = self.container.query_items.call_args.kwargs["parameters"]
        self.assertEqual("luisx", parameters[0]["value"])
        updated = self.container.replace_item.call_args.kwargs["body"]
        self.assertEqual(2, updated["games_played"])
        self.assertEqual(50, updated["total_score"])
        self.assertIn("score-operation-0001", updated["score_awards"])

    def test_reads_and_replaces_players_by_normalized_username_after_cutover(self):
        with patch.dict(os.environ, {"PlayerPartitionKeyPath": "/normalized_username"}):
            response = self.update_player(self.request({
                "username": "Luisx", "add_to_games_played": 1, "add_to_score": 10,
            }))

        self.assertEqual(200, response.status_code)
        self.assertEqual("luisx", self.container.read_item.call_args.kwargs["partition_key"])
        operations = self.container.execute_item_batch.call_args.args[0]
        self.assertEqual("luisx", self.container.execute_item_batch.call_args.kwargs["partition_key"])
        self.assertEqual("luisx", operations[0][1][0]["normalized_username"])
        self.assertEqual("Luisx", operations[1][1][1]["username"])
        self.assertNotIn("score-operation-0001", operations[1][1][1]["score_awards"])

    def test_accepts_zero_increments(self):
        response = self.update_player(self.request({
            "username": "Luisx",
            "add_to_games_played": 0,
            "add_to_score": 0,
        }))

        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        self.container.replace_item.assert_called_once()

    def test_rejects_negative_scores_without_updating(self):
        for games, score in ((-1, 0), (0, -1)):
            with self.subTest(games=games, score=score):
                self.container.reset_mock()
                response = self.update_player(self.request({
                    "username": "Luisx",
                    "add_to_games_played": games,
                    "add_to_score": score,
                }))
                self.assertEqual(200, response.status_code)
                self.assertEqual(
                    {"result": False, "msg": "Invalid scores."},
                    self.body(response),
                )
                self.container.replace_item.assert_not_called()

    def test_rejects_nonexistent_player_without_updating(self):
        self.container.query_items.side_effect = lambda **_: iter(())

        response = self.update_player(self.request({
            "username": "missing",
            "add_to_games_played": 1,
            "add_to_score": 10,
        }))

        self.assertEqual(200, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Player does not exist."},
            self.body(response),
        )
        self.container.replace_item.assert_not_called()

    def test_rejects_invalid_request(self):
        response = self.update_player(self.request({
            "username": "Luisx",
            "add_to_games_played": 1,
        }))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )
        self.container.replace_item.assert_not_called()

    def test_rejects_missing_idempotency_key(self):
        response = self.update_player(self.request({
            "username": "Luisx", "add_to_games_played": 1, "add_to_score": 10,
        }, idempotency_key="short"))

        self.assertEqual(400, response.status_code)
        self.container.read_item.assert_not_called()

    def test_rejects_missing_service_identity_before_lookup(self):
        request = self.request({
            "username": "Luisx", "add_to_games_played": 1, "add_to_score": 10,
        }, include_identity=False)

        response = self.update_player(request)

        self.assertEqual(401, response.status_code)
        self.container.query_items.assert_not_called()

    def test_retries_do_not_increment_score_twice(self):
        player = {
            "id": "player-id", "username": "Luisx", "games_played": 0,
            "total_score": 0, "score_awards": {}, "_etag": "v1",
        }
        self.container.read_item.side_effect = lambda **_: dict(player)

        def replace_item(**values):
            player.update(values["body"])
            player["_etag"] = "v2"

        self.container.replace_item.side_effect = replace_item
        payload = {"username": "Luisx", "add_to_games_played": 1, "add_to_score": 10}

        first = self.update_player(self.request(payload))
        retry = self.update_player(self.request(payload))

        self.assertEqual(200, first.status_code)
        self.assertEqual(200, retry.status_code)
        self.assertEqual(1, player["games_played"])
        self.assertEqual(10, player["total_score"])
        self.assertEqual(1, self.container.replace_item.call_count)

    def test_reused_score_key_with_different_input_is_rejected(self):
        player = {
            "id": "player-id", "username": "Luisx", "games_played": 1,
            "total_score": 10,
            "score_awards": {"score-operation-0001": "an-existing-fingerprint"},
            "_etag": "v1",
        }
        self.container.read_item.return_value = player

        response = self.update_player(self.request({
            "username": "Luisx", "add_to_games_played": 1, "add_to_score": 99,
        }))

        self.assertEqual(409, response.status_code)
        self.container.replace_item.assert_not_called()

    def test_normalized_award_replay_keeps_the_total_and_one_history_item(self):
        player = {
            "id": "player-id", "username": "Luisx", "normalized_username": "luisx",
            "games_played": 0, "total_score": 0, "score_awards": {}, "_etag": "v1",
        }
        awards = {}

        def read_item(*, item, partition_key):
            self.assertEqual("luisx", partition_key)
            return dict(player) if item == "player-id" else awards[item]

        def execute_item_batch(operations, *, partition_key):
            award = operations[0][1][0]
            if award["id"] in awards:
                raise CosmosBatchOperationError(status_code=409, message="Duplicate award", headers={})
            awards[award["id"]] = award
            player.update(operations[1][1][1])

        self.container.read_item.side_effect = read_item
        self.container.execute_item_batch.side_effect = execute_item_batch
        payload = {"username": "Luisx", "add_to_games_played": 1, "add_to_score": 10}

        with patch.dict(os.environ, {"PlayerPartitionKeyPath": "/normalized_username"}):
            first = self.update_player(self.request(payload))
            retry = self.update_player(self.request(payload))

        self.assertEqual(200, first.status_code)
        self.assertEqual(200, retry.status_code)
        self.assertEqual(10, player["total_score"])
        self.assertEqual(1, len(awards))
        self.assertEqual(10, next(iter(awards.values()))["score"])

    def test_returns_server_error_when_cosmos_fails(self):
        self.container.query_items.side_effect = CosmosHttpResponseError(
            message="unavailable"
        )

        with self.assertLogs(level="ERROR"):
            response = self.update_player(self.request({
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
