import hashlib
import hmac
import secrets


ITERATIONS = 600_000
ALGORITHM = "pbkdf2_sha256"
MAX_PASSWORD_LENGTH = 128


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS)
    return f"{ALGORITHM}${ITERATIONS}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        algorithm, rounds, salt_hex, digest_hex = encoded.split("$")
        if algorithm != ALGORITHM or int(rounds) != ITERATIONS:
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(digest_hex)
        if len(salt) != 16 or len(expected) != 32:
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITERATIONS)
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError, AttributeError):
        return False


DUMMY_PASSWORD_HASH = hash_password(secrets.token_hex(32))


def verify_login(password: str, account) -> bool:
    if len(password) > MAX_PASSWORD_LENGTH:
        return False
    encoded = account.get("password_hash") if account else DUMMY_PASSWORD_HASH
    valid = verify_password(password, encoded)
    return account is not None and valid
