import contextlib
import io
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from migrations import password_hashes


class MigrationEnvironmentTests(unittest.TestCase):
    def setUp(self):
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)
        self.project_root = Path(temporary_directory.name)
        self.enterContext(patch.object(password_hashes, "PROJECT_ROOT", self.project_root))
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.object(sys, "argv", [
            "password_hashes.py", "plan", "--database", "test", "--container", "players",
        ]))
        self.create_client = self.enterContext(patch(
            "azure.cosmos.CosmosClient.from_connection_string"
        ))
        client = self.create_client.return_value.__enter__.return_value
        database = client.get_database_client.return_value
        database.get_container_client.return_value.query_items.return_value = [0]
        self.enterContext(contextlib.redirect_stdout(io.StringIO()))

    def test_loads_connection_string_from_project_root(self):
        (self.project_root / ".env").write_text(
            "AZURE_COSMOS_DB_CONNECTION_STRING=test-connection\n", encoding="utf-8"
        )

        password_hashes.main()

        self.create_client.assert_called_once_with("test-connection")

    def test_existing_environment_takes_precedence(self):
        (self.project_root / ".env").write_text(
            "AZURE_COSMOS_DB_CONNECTION_STRING=file-connection\n", encoding="utf-8"
        )
        os.environ["AZURE_COSMOS_DB_CONNECTION_STRING"] = "environment-connection"

        password_hashes.main()

        self.create_client.assert_called_once_with("environment-connection")

    def test_missing_connection_string_reports_configuration_error(self):
        with contextlib.redirect_stderr(io.StringIO()) as errors:
            with self.assertRaises(SystemExit) as raised:
                password_hashes.main()

        self.assertEqual(raised.exception.code, 2)
        self.assertIn("Set AZURE_COSMOS_DB_CONNECTION_STRING", errors.getvalue())
        self.create_client.assert_not_called()
