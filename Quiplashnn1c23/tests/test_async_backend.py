import importlib
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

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
    "azure.cosmos.aio.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


class AsyncPager:
    def __init__(self, values):
        self.values = values

    def __aiter__(self):
        async def iterate():
            for value in self.values:
                yield value

        return iterate()


class AsyncContainer:
    def __init__(self, values):
        self.values = values

    def query_items(self, **_):
        return AsyncPager(self.values)


class AsyncBackendTests(unittest.TestCase):
    def test_function_settings_accept_workspace_environment_names(self):
        with patch.dict(os.environ, {"DATABASE_NAME": "quiplash"}):
            self.assertEqual(
                "quiplash",
                function_app.required_setting("DatabaseName", "DATABASE_NAME"),
            )

    def test_async_cosmos_queries_are_consumed_as_async_iterators(self):
        container = AsyncContainer([{"id": "one"}, {"id": "two"}])
        ensure_client = AsyncMock()
        with patch.object(function_app, "ensure_cosmos_client", ensure_client):
            first = run_async(function_app.query_first_async(container, query="query"))
            all_items = run_async(function_app.query_all_async(container, query="query"))

        self.assertEqual({"id": "one"}, first)
        self.assertEqual([{"id": "one"}, {"id": "two"}], all_items)
        self.assertEqual(2, ensure_client.await_count)

    def test_async_cosmos_operations_are_awaited_on_the_function_loop(self):
        callback = AsyncMock(return_value={"id": "player-1"})
        ensure_client = AsyncMock()
        with patch.object(function_app, "ensure_cosmos_client", ensure_client):
            player = run_async(function_app.database_call(callback, "player-1"))

        self.assertEqual({"id": "player-1"}, player)
        callback.assert_awaited_once_with("player-1")
        ensure_client.assert_awaited_once_with()


if __name__ == "__main__":
    unittest.main()
