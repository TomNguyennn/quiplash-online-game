import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from utils.passwords import hash_password, verify_password


class PasswordTests(unittest.TestCase):
    def test_password_round_trip(self):
        self.assertTrue(verify_password("a long password", hash_password("a long password")))

    def test_wrong_password_is_rejected(self):
        self.assertFalse(verify_password("wrong", hash_password("correct")))

    def test_equal_passwords_have_distinct_salts(self):
        self.assertNotEqual(hash_password("same"), hash_password("same"))

    def test_malformed_or_plaintext_credentials_are_rejected(self):
        for value in (None, "plaintext", "pbkdf2_sha256$999999999999$x$y"):
            with self.subTest(value=value):
                self.assertFalse(verify_password("password", value))
