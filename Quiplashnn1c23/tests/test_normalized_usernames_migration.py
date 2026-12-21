import tempfile
import unittest
from pathlib import Path

from azure.cosmos.exceptions import CosmosResourceExistsError
from migrations.normalized_usernames import (
    fingerprint,
    migrate_players,
    prepare_players,
    verify_target,
)


class FakeSource:
    def __init__(self, players):
        self.players = players

    def read_all_items(self):
        return iter(self.players)


class FakeTarget:
    def __init__(self):
        self.players = {}
        self.fail_after_first = False

    def create_item(self, player):
        if player["id"] in self.players:
            raise CosmosResourceExistsError(status_code=409, message="exists")
        if self.fail_after_first and self.players:
            raise RuntimeError("simulated interruption")
        self.players[player["id"]] = dict(player)

    def read_item(self, item, partition_key):
        player = self.players[item]
        if player["normalized_username"] != partition_key:
            raise AssertionError("read used a different partition key")
        return dict(player)

    def read_all_items(self):
        return iter(self.players.values())


class NormalizedUsernameMigrationTests(unittest.TestCase):
    def setUp(self):
        self.source = FakeSource([
            {"id": "player-a", "username": "Alice", "total_score": 10, "_etag": "v1"},
            {"id": "player-b", "username": "Bob", "total_score": 20, "_etag": "v2"},
        ])
        self.players, self.duplicates = prepare_players(self.source)
        self.source_fingerprint = fingerprint(self.players)
        self.target = FakeTarget()
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.checkpoint = Path(self.temporary_directory.name) / "checkpoint.json"

    def test_normalizes_usernames_and_detects_case_insensitive_duplicates(self):
        players, duplicates = prepare_players(FakeSource([
            {"id": "one", "username": "Alice"},
            {"id": "two", "username": "ALICE"},
        ]))

        self.assertEqual(["alice", "alice"], [p["normalized_username"] for p in players])
        self.assertEqual({"alice": ["one", "two"]}, duplicates)

    def test_checks_the_lease_before_and_after_each_target_write(self):
        heartbeats = []

        migrate_players(self.players, self.target, self.checkpoint,
                        self.source_fingerprint, lambda: heartbeats.append(True))

        self.assertEqual(6, len(heartbeats))

    def test_resumes_after_an_interruption_without_copying_a_record_twice(self):
        self.target.fail_after_first = True
        with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
            migrate_players(self.players, self.target, self.checkpoint, self.source_fingerprint)
        self.target.fail_after_first = False

        copied = migrate_players(self.players, self.target, self.checkpoint, self.source_fingerprint)
        verify_target(self.players, self.target)

        self.assertEqual(1, copied)
        self.assertEqual(2, len(self.target.players))

    def test_rejects_resume_when_the_source_changed(self):
        self.checkpoint.write_text('{"sourceFingerprint":"old","lastPlayerId":"player-a"}')

        with self.assertRaisesRegex(ValueError, "source changed"):
            migrate_players(self.players, self.target, self.checkpoint, self.source_fingerprint)


if __name__ == "__main__":
    unittest.main()
