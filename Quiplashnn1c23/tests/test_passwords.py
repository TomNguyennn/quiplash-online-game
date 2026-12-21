import sys
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from utils.passwords import hash_password, verify_password, verify_login


class PasswordTests(unittest.TestCase):
    def test_unknown_account_still_performs_password_derivation(self):
        with patch("utils.passwords.hashlib.pbkdf2_hmac", return_value=bytes(32)) as derive:
            self.assertFalse(verify_login("incorrect", None))
        derive.assert_called_once()

    def test_login_rejects_oversized_password_without_hashing(self):
        with patch("utils.passwords.hashlib.pbkdf2_hmac") as derive:
            self.assertFalse(verify_login("x" * 129, None))
        derive.assert_not_called()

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
