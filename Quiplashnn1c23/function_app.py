import asyncio
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import hashlib
import inspect
import json
import logging
import os
import secrets
import time
import uuid
from pathlib import Path
from typing import cast

import azure.functions as func
import httpx
from azure.core import MatchConditions
from azure.functions import HttpRequest, HttpResponse
from azure.cosmos.aio import CosmosClient
from azure.cosmos.exceptions import CosmosBatchOperationError, CosmosHttpResponseError, CosmosResourceExistsError, CosmosResourceNotFoundError
from dotenv import load_dotenv
from pydantic import ValidationError

from utils.Player import Player, RegistrationInput
from utils.passwords import hash_password, verify_login
from utils.service_identity import verify_service_identity
from utils.Prompt import (
    Prompt,
    PromptCreateInput,
    PromptDeleteInput,
    PromptFilterInput,
    PromptModerateInput,
    TextEntry,
)

SUPPORTED_LANGUAGES = ("en", "cy", "es", "ta", "zh-Hans", "ar")
MAX_DATABASE_WORKERS = 8
HTTP_TIMEOUT_SECONDS = 15
PROMPT_OPERATION_LEASE_SECONDS = 60
MODERATION_OPERATION_PARTITION = "__moderation_operations__"
PROJECT_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(PROJECT_ROOT / ".env", override=False)


def required_setting(*names):
    for name in names:
        value = os.environ.get(name)
        if value:
            return value
    raise RuntimeError(f"Missing required setting: {' or '.join(names)}")

quiplash_db = CosmosClient.from_connection_string(required_setting(
    "AzureCosmosDBConnectionString", "AZURE_COSMOS_DB_CONNECTION_STRING"
))
quiplash_db_proxy = quiplash_db.get_database_client(required_setting(
    "DatabaseName", "DATABASE_NAME"
))
player_container = quiplash_db_proxy.get_container_client(required_setting(
    "PlayerContainerName", "PLAYER_CONTAINER_NAME"
))
prompt_container = quiplash_db_proxy.get_container_client(required_setting(
    "PromptContainerName", "PROMPT_CONTAINER_NAME"
))
DATABASE_EXECUTOR = ThreadPoolExecutor(
    max_workers=MAX_DATABASE_WORKERS,
    thread_name_prefix="cosmos",
)
COSMOS_CLIENT_READY = False
COSMOS_CLIENT_LOCK = asyncio.Lock()

app = func.FunctionApp()


def json_response(body, status_code: int = 200) -> HttpResponse:
    return HttpResponse(
        json.dumps(body, ensure_ascii=False),
        status_code=status_code,
        mimetype="application/json"
    )


def response(result: bool, msg: str, status_code: int = 200) -> HttpResponse:
    return json_response({"result": result, "msg": msg}, status_code)


async def database_call(callback, *args, **kwargs):
    if inspect.iscoroutinefunction(callback):
        await ensure_cosmos_client()
        return await callback(*args, **kwargs)
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(
        DATABASE_EXECUTOR,
        partial(callback, *args, **kwargs),
    )


async def query_first_async(container, **query):
    query.pop("enable_cross_partition_query", None)
    results = container.query_items(**query)
    if hasattr(results, "__aiter__"):
        await ensure_cosmos_client()
        async for result in results:
            return result
        return None
    return next(iter(results), None)


async def query_all_async(container, **query):
    query.pop("enable_cross_partition_query", None)
    results = container.query_items(**query)
    if hasattr(results, "__aiter__"):
        await ensure_cosmos_client()
        return [result async for result in results]
    return list(results)


async def ensure_cosmos_client():
    global COSMOS_CLIENT_READY
    if COSMOS_CLIENT_READY:
        return
    async with COSMOS_CLIENT_LOCK:
        if not COSMOS_CLIENT_READY:
            await quiplash_db.__aenter__()
            COSMOS_CLIENT_READY = True


async def post_json(url: str, body, headers: dict):
    async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_SECONDS) as client:
        service_response = await client.post(url, headers=headers, json=body)
        service_response.raise_for_status()
        return service_response.json()


async def translate_prompt(text: str):
    endpoint = os.environ["TranslationEndpoint"].rstrip("/")
    if not endpoint.endswith("/translate"):
        if "api.cognitive.microsofttranslator.com" in endpoint:
            endpoint += "/translate"
        else:
            endpoint += "/translator/text/translate"

    headers = {
        "Ocp-Apim-Subscription-Key": os.environ["TranslationKey"],
        "Content-type": "application/json",
        "X-ClientTraceId": str(uuid.uuid4())
    }
    headers["Ocp-Apim-Subscription-Region"] = os.environ["TranslationLocation"]

    result = (await post_json(
        f"{endpoint}?api-version=2026-06-06",
        {
            "inputs": [{
                "text": text,
                "targets": [
                    {"language": language, "deploymentName": "general"}
                    for language in SUPPORTED_LANGUAGES
                ]
            }]
        },
        headers
    ))["value"][0]
    return result["detectedLanguage"], result["translations"]


async def moderate_text(text: str):
    endpoint = os.environ["ContentSafetyEndpoint"].rstrip("/")
    return await post_json(
        f"{endpoint}/contentsafety/text:analyze?api-version=2024-09-01",
        {
            "text": text,
            "categories": ["Hate", "SelfHarm", "Sexual", "Violence"],
            "outputType": "FourSeverityLevels"
        },
        {"Ocp-Apim-Subscription-Key": os.environ["ContentSafetyKey"]}
    )


def player_partition_key(player_id: str, username: str) -> str:
    partition_path = os.environ.get("PlayerPartitionKeyPath", "/id")
    if partition_path == "/id":
        return player_id
    if partition_path == "/normalized_username":
        return username.casefold()
    raise ValueError("PlayerPartitionKeyPath must be /id or /normalized_username")


def prompt_operation_id(username: str, idempotency_key: str) -> str:
    return str(uuid.uuid5(
        uuid.NAMESPACE_URL,
        f"quiplash:prompt:{username.casefold()}:{idempotency_key}"
    ))


def prompt_request_fingerprint(username: str, prompt_input: PromptCreateInput) -> str:
    request = {
        "username": username.casefold(),
        "text": prompt_input.text,
        "tags": prompt_input.tags,
    }
    encoded_request = json.dumps(request, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(encoded_request).hexdigest()


def prompt_operation_response(operation_id: str, status: str, message: str = "OK") -> HttpResponse:
    status_code = 202 if status == "pending" else 200
    return json_response({
        "result": status != "failed",
        "msg": message,
        "operationId": operation_id,
        "status": status,
    }, status_code)


async def acquire_prompt_operation(username: str, operation_id: str, request_fingerprint: str):
    for _ in range(8):
        try:
            existing = await database_call(
                prompt_container.read_item, item=operation_id, partition_key=username
            )
        except CosmosResourceNotFoundError:
            existing = None
        if existing is None:
            lease_token = secrets.token_urlsafe(24)
            operation = {
                "id": operation_id,
                "username": username,
                "operation_type": "prompt_create",
                "operation_status": "processing",
                "idempotency_fingerprint": request_fingerprint,
                "lease_token": lease_token,
                "lease_expires_at": int(time.time()) + PROMPT_OPERATION_LEASE_SECONDS,
                "ttl": 24 * 60 * 60,
            }
            try:
                await database_call(prompt_container.create_item, operation)
                return {"status": "claimed", "lease_token": lease_token}
            except CosmosResourceExistsError:
                continue

        if existing.get("idempotency_fingerprint") != request_fingerprint:
            return {"status": "conflict"}
        if existing.get("operation_status") == "completed" or (
            "texts" in existing and "tags" in existing
        ):
            return {"status": "completed"}
        now = int(time.time())
        if (
            existing.get("operation_status") == "processing"
            and existing.get("lease_expires_at", 0) > now
        ):
            return {"status": "pending"}

        lease_token = secrets.token_urlsafe(24)
        operation = {
            **{key: value for key, value in existing.items() if not key.startswith("_")},
            "operation_status": "processing",
            "lease_token": lease_token,
            "lease_expires_at": now + PROMPT_OPERATION_LEASE_SECONDS,
        }
        try:
            await database_call(
                prompt_container.replace_item,
                item=operation_id,
                body=operation,
                etag=existing.get("_etag"),
                match_condition=MatchConditions.IfNotModified,
            )
            return {"status": "claimed", "lease_token": lease_token}
        except CosmosHttpResponseError as error:
            if error.status_code not in (409, 412):
                raise
    raise CosmosHttpResponseError(message="Prompt operation changed repeatedly.", status_code=409)


async def finish_prompt_operation(username: str, operation_id: str, lease_token: str, prompt_document: dict):
    try:
        operation = await database_call(
            prompt_container.read_item, item=operation_id, partition_key=username
        )
    except CosmosResourceNotFoundError:
        return False
    if operation.get("lease_token") != lease_token or operation.get("lease_expires_at", 0) <= int(time.time()):
        return False

    completed_prompt = {
        **prompt_document,
        "idempotency_fingerprint": operation["idempotency_fingerprint"],
        "operation_status": "completed",
    }
    await database_call(
        prompt_container.replace_item,
        item=operation_id,
        body=completed_prompt,
        etag=operation.get("_etag"),
        match_condition=MatchConditions.IfNotModified,
    )
    return True


async def fail_prompt_operation(username: str, operation_id: str, lease_token: str, message: str):
    try:
        operation = await database_call(
            prompt_container.read_item, item=operation_id, partition_key=username
        )
    except CosmosResourceNotFoundError:
        return
    if operation.get("lease_token") != lease_token:
        return
    failed_operation = {
        key: value for key, value in operation.items() if not key.startswith("_")
    }
    failed_operation.update({
        "operation_status": "failed",
        "operation_message": message,
        "lease_expires_at": 0,
    })
    await database_call(
        prompt_container.replace_item,
        item=operation_id,
        body=failed_operation,
        etag=operation.get("_etag"),
        match_condition=MatchConditions.IfNotModified,
    )


def moderation_operation_id(idempotency_key: str) -> str:
    return hashlib.sha256(f"quiplash:moderation:{idempotency_key}".encode("utf-8")).hexdigest()


def moderation_request_fingerprint(prompt_ids: list[str]) -> str:
    encoded_request = json.dumps(prompt_ids, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded_request).hexdigest()


async def acquire_moderation_operation(
    operation_id: str,
    request_fingerprint: str,
    allow_create: bool = True,
):
    for _ in range(8):
        try:
            existing = await database_call(
                prompt_container.read_item,
                item=operation_id,
                partition_key=MODERATION_OPERATION_PARTITION,
            )
        except CosmosResourceNotFoundError:
            existing = None
        if existing is None:
            if not allow_create:
                return {"status": "not_found"}
            lease_token = secrets.token_urlsafe(24)
            operation = {
                "id": operation_id,
                "username": MODERATION_OPERATION_PARTITION,
                "operation_type": "prompt_moderation",
                "operation_status": "processing",
                "idempotency_fingerprint": request_fingerprint,
                "lease_token": lease_token,
                "lease_expires_at": int(time.time()) + PROMPT_OPERATION_LEASE_SECONDS,
                "ttl": 24 * 60 * 60,
            }
            try:
                await database_call(prompt_container.create_item, operation)
                return {"status": "claimed", "lease_token": lease_token}
            except CosmosResourceExistsError:
                continue

        if existing.get("idempotency_fingerprint") != request_fingerprint:
            return {"status": "conflict"}
        if existing.get("operation_status") == "completed":
            return {"status": "completed", "results": existing.get("operation_results", [])}
        now = int(time.time())
        if existing.get("operation_status") == "processing" and existing.get("lease_expires_at", 0) > now:
            return {"status": "pending"}

        lease_token = secrets.token_urlsafe(24)
        operation = {
            **{key: value for key, value in existing.items() if not key.startswith("_")},
            "operation_status": "processing",
            "lease_token": lease_token,
            "lease_expires_at": now + PROMPT_OPERATION_LEASE_SECONDS,
        }
        try:
            await database_call(
                prompt_container.replace_item,
                item=operation_id,
                body=operation,
                etag=existing.get("_etag"),
                match_condition=MatchConditions.IfNotModified,
            )
            return {"status": "claimed", "lease_token": lease_token}
        except CosmosHttpResponseError as error:
            if error.status_code not in (409, 412):
                raise
    raise CosmosHttpResponseError(message="Moderation operation changed repeatedly.", status_code=409)


async def renew_moderation_operation(operation_id: str, lease_token: str) -> bool:
    try:
        operation = await database_call(
            prompt_container.read_item,
            item=operation_id,
            partition_key=MODERATION_OPERATION_PARTITION,
        )
    except CosmosResourceNotFoundError:
        return False
    if operation.get("lease_token") != lease_token or operation.get("lease_expires_at", 0) <= int(time.time()):
        return False
    renewed = {
        key: value for key, value in operation.items() if not key.startswith("_")
    }
    renewed["lease_expires_at"] = int(time.time()) + PROMPT_OPERATION_LEASE_SECONDS
    try:
        await database_call(
            prompt_container.replace_item,
            item=operation_id,
            body=renewed,
            etag=operation.get("_etag"),
            match_condition=MatchConditions.IfNotModified,
        )
        return True
    except CosmosHttpResponseError as error:
        if error.status_code in (409, 412):
            return False
        raise


async def finish_moderation_operation(operation_id: str, lease_token: str, results: list[dict]) -> bool:
    try:
        operation = await database_call(
            prompt_container.read_item,
            item=operation_id,
            partition_key=MODERATION_OPERATION_PARTITION,
        )
    except CosmosResourceNotFoundError:
        return False
    if operation.get("lease_token") != lease_token or operation.get("lease_expires_at", 0) <= int(time.time()):
        return False
    completed = {
        key: value for key, value in operation.items() if not key.startswith("_")
    }
    completed.update({
        "operation_status": "completed",
        "operation_results": results,
        "lease_expires_at": 0,
    })
    await database_call(
        prompt_container.replace_item,
        item=operation_id,
        body=completed,
        etag=operation.get("_etag"),
        match_condition=MatchConditions.IfNotModified,
    )
    return True


async def perform_moderation(prompt_ids: list[str], operation_id: str, lease_token: str):
    results = []
    for prompt_id in prompt_ids:
        if not await renew_moderation_operation(operation_id, lease_token):
            return None
        prompt = await query_first_async(
            prompt_container,
            query=(
                "SELECT TOP 1 c.id, c.texts FROM c WHERE c.id = @id "
                "AND IS_DEFINED(c.texts)"
            ),
            parameters=[{"name": "@id", "value": prompt_id}],
            enable_cross_partition_query=True,
        )
        if prompt is None:
            continue
        english_text = next(
            text["text"] for text in prompt["texts"] if text["language"] == "en"
        )
        analysis = (await moderate_text(english_text))["categoriesAnalysis"]
        average_severity = sum(category["severity"] for category in analysis) / 4
        results.append({
            "prompt-id": prompt["id"],
            "outcome": average_severity > 2,
            "average_severity": average_severity,
        })
    if not await finish_moderation_operation(operation_id, lease_token, results):
        return None
    return results


@app.route("player/register", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def register_player(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        data = req.get_json()
    except ValueError:
        return response(False, "Invalid request", 400)

    if (
        not isinstance(data, dict)
        or not isinstance(data.get("username"), str)
        or not isinstance(data.get("password"), str)
    ):
        return response(False, "Invalid request", 400)

    try:
        registration = RegistrationInput.model_validate(data)
    except ValidationError as error:
        invalid_fields = {item["loc"][0] for item in error.errors()}
        if "username" in invalid_fields:
            return response(
                False,
                "Username less than 5 characters or more than 12 characters."
            )
        if "password" in invalid_fields:
            return response(
                False,
                "Password less than 8 characters or more than 128 characters."
            )
        return response(False, "Invalid request", 400)

    try:
        existing_player = await query_first_async(player_container,
            query="SELECT TOP 1 c.id, c.username, c.password_hash, c.registration_operation_id FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": registration.username.lower()}
            ],
            enable_cross_partition_query=True
        )
        registration_operation_id = hashlib.sha256(
            f"{registration.username.casefold()}:{idempotency_key}".encode("utf-8")
        ).hexdigest()
        if existing_player is not None:
            if existing_player.get("registration_operation_id") == registration_operation_id:
                if await database_call(verify_login, registration.password, existing_player):
                    return response(True, "OK")
                return response(False, "Idempotency key was already used for different input.", 409)
            return response(False, "Username already exists.")

        player = Player(
            id=str(uuid.uuid5(uuid.NAMESPACE_URL, f"quiplash:player:{registration.username.casefold()}")),
            normalized_username=registration.username.casefold(),
            password_hash=await database_call(hash_password, registration.password),
            username=registration.username,
            registration_operation_id=registration_operation_id,
        )
        await database_call(player_container.create_item, player.model_dump())
    except CosmosResourceExistsError:
        try:
            existing_player = await database_call(
                player_container.read_item,
                item=player.id,
                partition_key=player_partition_key(player.id, registration.username),
            )
        except CosmosResourceNotFoundError:
            logging.exception("Registration ID collision could not be read")
            return response(False, "Server error", 500)
        if existing_player.get("registration_operation_id") != registration_operation_id:
            return response(False, "Username already exists.")
        if await database_call(verify_login, registration.password, existing_player):
            return response(True, "OK")
        return response(False, "Idempotency key was already used for different input.", 409)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while registering player")
        return response(False, "Server error", 500)

    return response(True, "OK")

@app.route("player/login", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def login_player(req: HttpRequest) -> HttpResponse:
    try:
        data = req.get_json()
    except ValueError:
        return response(False, "Invalid request", 400)

    if (
        not isinstance(data, dict)
        or not isinstance(data.get("username"), str)
        or not isinstance(data.get("password"), str)
    ):
        return response(False, "Invalid request", 400)

    try:
        player = await query_first_async(player_container,
            query="SELECT TOP 1 c.id, c.username, c.password_hash FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": data["username"].lower()}
            ],
            enable_cross_partition_query=True
        )
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while logging in player")
        return response(False, "Server error", 500)

    if not await database_call(verify_login, data["password"], player):
        return response(False, "Username or password incorrect.")

    return json_response({"result": True, "msg": "OK", "player": {
        "id": player["id"], "username": player["username"],
    }})

@app.route("player/update", methods=["put"], auth_level=func.AuthLevel.FUNCTION)
async def update_player(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        data = req.get_json()
    except ValueError:
        return response(False, "Invalid request", 400)

    if (
        not isinstance(data, dict)
        or not isinstance(data.get("username"), str)
        or type(data.get("add_to_games_played")) is not int
        or type(data.get("add_to_score")) is not int
    ):
        return response(False, "Invalid request", 400)

    service_username = verify_service_identity(req, data["username"])
    if service_username is None:
        return response(False, "Service identity is invalid.", 401)

    if data["add_to_games_played"] < 0 or data["add_to_score"] < 0:
        return response(False, "Invalid scores.")

    try:
        player = await query_first_async(player_container,
            query="SELECT TOP 1 c.id, c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[{"name": "@username", "value": service_username.lower()}],
            enable_cross_partition_query=True
        )
        if player is None:
            return response(False, "Player does not exist.")
        player_id = cast(str, player["id"])
        partition_key = player_partition_key(player_id, player["username"])

        request_fingerprint = hashlib.sha256(json.dumps({
            "username": service_username.casefold(),
            "add_to_games_played": data["add_to_games_played"],
            "add_to_score": data["add_to_score"],
        }, sort_keys=True).encode("utf-8")).hexdigest()
        for attempt in range(8):
            current_player = await database_call(
                player_container.read_item, item=player_id, partition_key=partition_key
            )
            score_awards = current_player.get("score_awards", {})
            prior_fingerprint = score_awards.get(idempotency_key)
            if prior_fingerprint is not None:
                if prior_fingerprint != request_fingerprint:
                    return response(False, "Idempotency key was already used for different input.", 409)
                return response(True, "OK")

            updated_player = {
                name: value for name, value in current_player.items()
                if not name.startswith("_")
            }
            updated_player["games_played"] = current_player.get("games_played", 0) + data["add_to_games_played"]
            updated_player["total_score"] = current_player.get("total_score", 0) + data["add_to_score"]
            normalized_partition = os.environ.get("PlayerPartitionKeyPath") == "/normalized_username"
            if not normalized_partition:
                updated_player["score_awards"] = {**score_awards, idempotency_key: request_fingerprint}
            try:
                if normalized_partition:
                    award = {
                        "id": f"score-award-{idempotency_key}",
                        "normalized_username": partition_key,
                        "operation_type": "score_award",
                        "request_fingerprint": request_fingerprint,
                        "score": data["add_to_score"],
                        "games_played": data["add_to_games_played"],
                        "awarded_at": int(time.time()),
                    }
                    await database_call(player_container.execute_item_batch, [
                        ("create", (award,)),
                        ("replace", (player_id, updated_player), {"if_match_etag": current_player["_etag"]}),
                    ], partition_key=partition_key)
                else:
                    await database_call(
                        player_container.replace_item,
                        item=player_id,
                        body=updated_player,
                        etag=current_player["_etag"],
                        match_condition=MatchConditions.IfNotModified,
                    )
                break
            except CosmosBatchOperationError as error:
                if error.status_code == 409:
                    try:
                        existing_award = await database_call(
                            player_container.read_item, item=award["id"], partition_key=partition_key
                        )
                    except CosmosResourceNotFoundError:
                        continue
                    if existing_award["request_fingerprint"] != request_fingerprint:
                        return response(False, "Idempotency key was already used for different input.", 409)
                    return response(True, "OK")
                if error.status_code != 412:
                    raise
            except CosmosHttpResponseError as error:
                if error.status_code not in (409, 412):
                    raise
                logging.info(
                    "Score persistence conflict; retrying with the latest player ETag "
                    "(attempt %s)", attempt + 1,
                )
            if attempt == 7:
                logging.warning("Score persistence stopped after repeated ETag conflicts")
                return response(False, "Score update conflicted; retry with the same key.", 409)
        else:
            return response(False, "Score update conflicted; retry with the same key.", 409)
    except CosmosResourceNotFoundError:
        return response(False, "Player does not exist.")
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while updating player")
        return response(False, "Server error", 500)

    return response(True, "OK")


@app.route("prompt/create", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def create_prompt(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        data = req.get_json()
    except ValueError:
        return response(False, "Invalid request", 400)

    try:
        prompt_input = PromptCreateInput.model_validate(data)
    except ValidationError as error:
        errors = error.errors()
        if any(
            item["loc"] == ("text",)
            and item["type"] in {"string_too_short", "string_too_long"}
            for item in errors
        ):
            return response(
                False,
                "Prompt less than 20 characters or more than 100 characters."
            )
        if any(
            item["loc"] == ("tags",) and item["type"] == "too_short"
            for item in errors
        ):
            return response(False, "There must be at least one tag.")
        if any(
            item["loc"][:1] == ("tags",)
            and item["type"] in {"string_too_short", "string_too_long"}
            for item in errors
        ):
            return response(
                False,
                "Tag less than 2 characters or more than 10 characters."
            )
        return response(False, "Invalid request", 400)

    service_username = verify_service_identity(req, prompt_input.username)
    if service_username is None:
        return response(False, "Service identity is invalid.", 401)

    try:
        player = await query_first_async(player_container,
            query="SELECT TOP 1 VALUE c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": service_username.lower()}
            ],
            enable_cross_partition_query=True
        )
        username = cast(str | None, player)
        if username is None:
            return response(False, "Player not found.", 404)

        request_fingerprint = prompt_request_fingerprint(service_username, prompt_input)
        prompt_id = prompt_operation_id(username, idempotency_key)
        claim = await acquire_prompt_operation(username, prompt_id, request_fingerprint)
        if claim["status"] == "conflict":
            return response(False, "Idempotency key was already used for different input.", 409)
        if claim["status"] == "completed":
            return prompt_operation_response(prompt_id, "completed")
        if claim["status"] == "pending":
            return prompt_operation_response(prompt_id, "pending", "Prompt translation is in progress.")

        lease_token = claim["lease_token"]
        detected_language, translations = await translate_prompt(prompt_input.text)
        source_language = detected_language["language"]
        if (
            source_language not in SUPPORTED_LANGUAGES
            or detected_language["score"] < 0.2
        ):
            await fail_prompt_operation(username, prompt_id, lease_token, "Unsupported language.")
            return prompt_operation_response(prompt_id, "failed", "Unsupported language.")

        translated_text = {
            translation["language"]: translation["text"]
            for translation in translations
        }
        translated_text[source_language] = prompt_input.text
        prompt = Prompt(
            id=prompt_id,
            username=username,
            texts=[
                TextEntry(
                    language=language,
                    text=translated_text[language]
                )
                for language in SUPPORTED_LANGUAGES
            ],
            tags=prompt_input.tags
        )
        prompt_document = prompt.model_dump()
        if not await finish_prompt_operation(username, prompt_id, lease_token, prompt_document):
            return prompt_operation_response(prompt_id, "pending", "Prompt translation is still in progress.")
    except (
        CosmosHttpResponseError,
        httpx.HTTPError,
        KeyError,
        TypeError,
        ValueError,
        IndexError
    ):
        logging.exception("Error while creating prompt")
        if "lease_token" in locals():
            try:
                await fail_prompt_operation(username, prompt_id, lease_token, "Prompt creation failed.")
            except CosmosHttpResponseError:
                logging.exception("Could not save the failed prompt operation status")
        return response(False, "Server error", 500)

    return prompt_operation_response(prompt_id, "completed")


@app.route("prompt/status", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def prompt_operation_status(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        data = req.get_json()
    except ValueError:
        return response(False, "Invalid request", 400)
    if not isinstance(data, dict) or not isinstance(data.get("username"), str):
        return response(False, "Invalid request", 400)

    service_username = verify_service_identity(req, data["username"])
    if service_username is None:
        return response(False, "Service identity is invalid.", 401)
    try:
        player = await query_first_async(
            player_container,
            query="SELECT TOP 1 VALUE c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[{"name": "@username", "value": service_username.lower()}],
            enable_cross_partition_query=True,
        )
        username = cast(str | None, player)
        if username is None:
            return response(False, "Player not found.", 404)
        operation_id = prompt_operation_id(username, idempotency_key)
        operation = await database_call(
            prompt_container.read_item, item=operation_id, partition_key=username
        )
    except CosmosResourceNotFoundError:
        return response(False, "Prompt operation was not found.", 404)
    except CosmosHttpResponseError:
        logging.exception("Could not read prompt operation status")
        return response(False, "Server error", 500)

    if "texts" in operation and "tags" in operation:
        return prompt_operation_response(operation_id, "completed")
    if operation.get("operation_status") == "failed":
        return prompt_operation_response(
            operation_id,
            "failed",
            operation.get("operation_message", "Prompt creation failed."),
        )
    return prompt_operation_response(
        operation_id, "pending", "Prompt translation is in progress."
    )


@app.route("prompt/moderate", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def moderate_prompts(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        prompt_input = PromptModerateInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    operation_id = moderation_operation_id(idempotency_key)
    request_fingerprint = moderation_request_fingerprint(prompt_input.prompt_ids)
    try:
        claim = await acquire_moderation_operation(operation_id, request_fingerprint)
    except CosmosHttpResponseError:
        logging.exception("Could not claim moderation operation")
        return response(False, "Moderation operation could not be claimed.", 409)
    if claim["status"] == "conflict":
        return response(False, "Idempotency key was already used for different input.", 409)
    if claim["status"] == "completed":
        return json_response({
            "operationId": operation_id,
            "status": "completed",
            "success": claim["results"],
        })
    if claim["status"] == "pending":
        return json_response({
            "operationId": operation_id,
            "status": "pending",
            "success": [],
        }, 202)

    result = await run_moderation_operation(
        prompt_input.prompt_ids, operation_id, claim["lease_token"]
    )
    return result


@app.route("prompt/moderate/status", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def moderation_operation_status(req: HttpRequest) -> HttpResponse:
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        prompt_input = PromptModerateInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    operation_id = moderation_operation_id(idempotency_key)
    request_fingerprint = moderation_request_fingerprint(prompt_input.prompt_ids)
    try:
        claim = await acquire_moderation_operation(
            operation_id, request_fingerprint, allow_create=False
        )
    except CosmosHttpResponseError:
        logging.exception("Could not claim moderation operation during status recovery")
        return response(False, "Server error", 500)
    if claim["status"] == "not_found":
        return response(False, "Moderation operation was not found.", 404)
    if claim["status"] == "conflict":
        return response(False, "Idempotency key was already used for different input.", 409)
    if claim["status"] == "completed":
        return json_response({
            "operationId": operation_id,
            "status": "completed",
            "success": claim["results"],
        })
    if claim["status"] == "pending":
        return json_response({
            "operationId": operation_id,
            "status": "pending",
            "success": [],
        }, 202)
    return await run_moderation_operation(
        prompt_input.prompt_ids, operation_id, claim["lease_token"]
    )


async def run_moderation_operation(prompt_ids: list[str], operation_id: str, lease_token: str):
    try:
        results = await perform_moderation(prompt_ids, operation_id, lease_token)
    except (
        CosmosHttpResponseError,
        httpx.HTTPError,
        KeyError,
        TypeError,
        ValueError,
        IndexError,
        StopIteration,
    ):
        logging.exception("Error while moderating prompts")
        try:
            await fail_prompt_operation(
                MODERATION_OPERATION_PARTITION,
                operation_id,
                lease_token,
                "Prompt moderation failed.",
            )
        except CosmosHttpResponseError:
            logging.exception("Could not save the failed moderation status")
        return json_response({
            "operationId": operation_id,
            "status": "failed",
            "success": [],
            "msg": "Server error",
        }, 500)
    if results is None:
        return json_response({
            "operationId": operation_id,
            "status": "pending",
            "success": [],
        }, 202)
    return json_response({
        "operationId": operation_id,
        "status": "completed",
        "success": results,
    })


def is_prompt_admin(req: HttpRequest) -> bool:
    configured = os.environ.get("PROMPT_ADMIN_SECRET", "")
    supplied = req.headers.get("X-Quiplash-Admin-Secret", "")
    return len(configured.encode("utf-8")) >= 32 and secrets.compare_digest(configured, supplied)


async def prompt_owner(username: str):
    return await query_first_async(player_container,
        query="SELECT TOP 1 VALUE c.username FROM c WHERE LOWER(c.username) = @username",
        parameters=[{"name": "@username", "value": username.casefold()}],
        enable_cross_partition_query=True,
    )


@app.route("prompt/delete/preview", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def preview_prompt_deletion(req: HttpRequest) -> HttpResponse:
    if not is_prompt_admin(req):
        return response(False, "Admin authorization is required.", 403)
    try:
        username = req.get_json()["username"]
        if not isinstance(username, str) or not username.strip():
            raise ValueError
        owner = await prompt_owner(username)
        if owner is None:
            return response(False, "Player not found.", 404)
        prompts = await query_all_async(prompt_container,
            query="SELECT c.id FROM c WHERE c.username = @username AND IS_DEFINED(c.texts) AND IS_DEFINED(c.tags)",
            parameters=[{"name": "@username", "value": owner}],
            partition_key=owner,
        )
        return json_response({"username": owner, "prompt-ids": [prompt["id"] for prompt in prompts]})
    except (KeyError, TypeError, ValueError):
        return response(False, "Invalid request", 400)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while previewing prompt deletion")
        return response(False, "Server error", 500)


@app.route("prompt/delete", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def delete_prompts(req: HttpRequest) -> HttpResponse:
    if not is_prompt_admin(req):
        return response(False, "Admin authorization is required.", 403)
    idempotency_key = req.headers.get("Idempotency-Key", "")
    if not 16 <= len(idempotency_key) <= 128 or not all(
        character.isalnum() or character in "_-" for character in idempotency_key
    ):
        return response(False, "A valid Idempotency-Key is required.", 400)
    try:
        prompt_input = PromptDeleteInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    try:
        username = await prompt_owner(prompt_input.username)
        if username is None:
            return response(False, "Player not found.", 404)
        operation_id = str(uuid.uuid5(uuid.NAMESPACE_URL,
            f"quiplash:prompt-delete:{username.casefold()}:{idempotency_key}"))
        fingerprint = hashlib.sha256(json.dumps({
            "username": username.casefold(),
            "prompt_ids": sorted(prompt_input.prompt_ids),
        }, sort_keys=True).encode("utf-8")).hexdigest()
        try:
            operation = await database_call(prompt_container.read_item,
                item=operation_id, partition_key=username)
        except CosmosResourceNotFoundError:
            operation = {
                "id": operation_id, "username": username,
                "operation_type": "prompt_delete", "operation_status": "processing",
                "idempotency_fingerprint": fingerprint, "ttl": 24 * 60 * 60,
            }
            try:
                await database_call(prompt_container.create_item, operation)
            except CosmosResourceExistsError:
                operation = await database_call(prompt_container.read_item,
                    item=operation_id, partition_key=username)
        if operation["idempotency_fingerprint"] != fingerprint:
            return response(False, "Idempotency key was already used for different input.", 409)
        if operation["operation_status"] == "completed":
            return response(True, f"{len(prompt_input.prompt_ids)} prompts deleted")
        for prompt_id in prompt_input.prompt_ids:
            try:
                prompt = await database_call(prompt_container.read_item,
                    item=prompt_id, partition_key=username)
                if "texts" not in prompt or "tags" not in prompt:
                    return response(False, "Prompt ID is invalid.", 400)
                await database_call(prompt_container.delete_item,
                    item=prompt_id, partition_key=username)
            except CosmosResourceNotFoundError:
                continue
        operation["operation_status"] = "completed"
        await database_call(prompt_container.replace_item,
            item=operation_id, body=operation)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while deleting prompts")
        return response(False, "Server error", 500)

    return response(True, f"{len(prompt_input.prompt_ids)} prompts deleted")


@app.route("utils/get", methods=["post"], auth_level=func.AuthLevel.FUNCTION)
async def get_prompts(req: HttpRequest) -> HttpResponse:
    try:
        prompt_input = PromptFilterInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    normalized_players = list({
        player.lower() for player in prompt_input.players
    })
    normalized_tags = {tag.casefold() for tag in prompt_input.tag_list}
    if not normalized_players or not normalized_tags:
        return json_response([])

    try:
        prompts = await query_all_async(prompt_container,
            query=(
                "SELECT c.id, c.username, c.texts, c.tags FROM c "
                "WHERE ARRAY_CONTAINS(@players, LOWER(c.username)) "
                "AND IS_DEFINED(c.texts) AND IS_DEFINED(c.tags)"
            ),
            parameters=[
                {"name": "@players", "value": normalized_players}
            ],
            enable_cross_partition_query=True
        )
        matching_prompts = [
            prompt for prompt in prompts
            if any(tag.casefold() in normalized_tags for tag in prompt["tags"])
        ]
    except (CosmosHttpResponseError, KeyError, TypeError):
        logging.exception("Cosmos DB error while getting prompts")
        return response(False, "Server error", 500)

    return json_response(matching_prompts)
