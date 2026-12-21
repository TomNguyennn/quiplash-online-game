import hashlib
import tempfile
import unittest
from pathlib import Path

from azure.cosmos.exceptions import CosmosResourceExistsError
from migrations.room_partition import copy_rooms, fingerprint, prepare_rooms, verify_target


class FakeRoomSource:
    def __init__(self, rooms):
        self.rooms = rooms

    def read_all_items(self):
        return iter(self.rooms)


class FakeRoomTarget:
    def __init__(self):
        self.rooms = {}
        self.fail_after_first = False

    def create_item(self, room):
        if room["id"] in self.rooms:
            raise CosmosResourceExistsError(status_code=409, message="exists")
        if self.fail_after_first and self.rooms:
            raise RuntimeError("simulated interruption")
        self.rooms[room["id"]] = dict(room)

    def read_item(self, item, partition_key):
        room = self.rooms[item]
        if room["roomId"] != partition_key:
            raise AssertionError("room read used a non-roomId partition key")
        return dict(room)

    def read_all_items(self):
        return iter(self.rooms.values())


class RoomPartitionMigrationTests(unittest.TestCase):
    def setUp(self):
        self.source = FakeRoomSource([
            {"id": "ABCD23", "code": "ABCD23", "roomId": "room-1",
             "gameState": {"phase": "answers"}, "_etag": "v1"},
        ])
        self.rooms, self.duplicates = prepare_rooms(self.source)
        self.target = FakeRoomTarget()
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary_directory.cleanup)
        self.checkpoint = Path(self.temporary_directory.name) / "rooms.json"

    def test_preserves_game_state_and_verifies_immutable_partition_data(self):
        copied = copy_rooms(self.rooms, self.target, self.checkpoint, fingerprint(self.rooms))
        verify_target(self.rooms, self.target)

        self.assertEqual(1, copied)
        expected_room_id = "room-" + hashlib.sha256(
            b"quiplash:room:ABCD23"
        ).hexdigest()
        self.assertEqual(expected_room_id, self.target.rooms["ABCD23"]["roomId"])
        self.assertEqual({"phase": "answers"}, self.target.rooms["ABCD23"]["gameState"])

    def test_checks_the_lease_before_and_after_each_target_write(self):
        heartbeats = []

        copy_rooms(self.rooms, self.target, self.checkpoint,
                   fingerprint(self.rooms), lambda: heartbeats.append(True))

        self.assertEqual(3, len(heartbeats))

    def test_detects_duplicate_room_codes_before_deriving_partition_ids(self):
        duplicate_rooms, duplicates = prepare_rooms(FakeRoomSource([
            {"id": "ABCD23", "code": "ABCD23", "roomId": "room-1"},
            {"id": "ABCD23-duplicate", "code": "ABCD23", "roomId": "room-2"},
        ]))

        self.assertEqual(2, len(duplicate_rooms))
        self.assertEqual(["ABCD23"], duplicates)

    def test_resumes_after_interruption_using_the_same_snapshot(self):
        self.source = FakeRoomSource([
            *self.source.rooms,
            {"id": "EFGH45", "code": "EFGH45", "roomId": "room-2",
             "gameState": {"phase": "lobby"}},
        ])
        self.rooms, self.duplicates = prepare_rooms(self.source)
        source_fingerprint = fingerprint(self.rooms)
        self.target.fail_after_first = True
        with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
            copy_rooms(self.rooms, self.target, self.checkpoint, source_fingerprint)
        self.target.fail_after_first = False

        copied = copy_rooms(self.rooms, self.target, self.checkpoint, source_fingerprint)
        verify_target(self.rooms, self.target)

        self.assertEqual(1, copied)
        self.assertEqual(2, len(self.target.rooms))


if __name__ == "__main__":
    unittest.main()
