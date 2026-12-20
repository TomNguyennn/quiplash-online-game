import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from migrations.shared_throughput import clean_item, fingerprint, load_snapshot, restore_database


class SharedThroughputTests(unittest.TestCase):
    def test_only_cosmos_metadata_is_removed(self):
        self.assertEqual({"id": "player", "_custom": 1}, clean_item({
            "id": "player", "_custom": 1, "_etag": "old", "_ts": 123,
        }))

    def test_corrupted_backup_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "snapshot.json"
            snapshot = {"version": 1, "containers": []}
            checksum = fingerprint(snapshot)
            snapshot["containers"].append({"changed": True})
            path.write_text(json.dumps({"snapshot": snapshot, "sha256": checksum}))
            with self.assertRaisesRegex(ValueError, "checksum"):
                load_snapshot(path)

    def test_restore_provisions_capacity_only_at_database_level(self):
        client = Mock()
        database = client.create_database.return_value
        database.create_container.return_value.read_all_items.return_value = [{"id": "alice"}]
        restore_database(client, "quiplash", {"containers": [{
            "definition": {"id": "player", "partitionKey": {"paths": ["/id"]}},
            "items": [{"id": "alice"}],
        }, {
            "definition": {"id": "prompt", "partitionKey": {"paths": ["/username"]}},
            "items": [{"id": "alice"}],
        }]})
        client.create_database.assert_called_once_with(id="quiplash", offer_throughput=1000)
        for call in database.create_container.call_args_list:
            self.assertNotIn("offer_throughput", call.kwargs)
        prompt_definition = next(
            call.kwargs for call in database.create_container.call_args_list
            if call.kwargs["id"] == "prompt"
        )
        self.assertEqual(-1, prompt_definition["default_ttl"])
        self.assertEqual("sessions", database.create_container.call_args.kwargs["id"])

    def test_existing_database_error_does_not_modify_or_delete_data(self):
        client = Mock()
        client.create_database.side_effect = RuntimeError("Already exists")
        with self.assertRaises(RuntimeError):
            restore_database(client, "quiplash", {"containers": []})
        client.delete_database.assert_not_called()
