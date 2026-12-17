import azure.functions as func
import json
import logging
import requests
from typing import cast
from azure.functions import HttpRequest, HttpResponse
import uuid

import os
from azure.cosmos import CosmosClient
from azure.cosmos.exceptions import CosmosHttpResponseError, CosmosResourceNotFoundError
from pydantic import ValidationError

from utils.Player import Player
from utils.passwords import hash_password, verify_password
from utils.Prompt import (
    Prompt,
    PromptCreateInput,
    PromptDeleteInput,
    PromptFilterInput,
    PromptModerateInput,
    TextEntry,
)

SUPPORTED_LANGUAGES = ("en", "cy", "es", "ta", "zh-Hans", "ar")

quiplash_db = CosmosClient.from_connection_string(os.environ["AzureCosmosDBConnectionString"])
quiplash_db_proxy = quiplash_db.get_database_client(os.environ["DatabaseName"])
player_container = quiplash_db_proxy.get_container_client(os.environ["PlayerContainerName"])
prompt_container = quiplash_db_proxy.get_container_client(os.environ["PromptContainerName"])

app = func.FunctionApp()


def json_response(body, status_code: int = 200) -> HttpResponse:
    return HttpResponse(
        json.dumps(body, ensure_ascii=False),
        status_code=status_code,
        mimetype="application/json"
    )


def response(result: bool, msg: str, status_code: int = 200) -> HttpResponse:
    return json_response({"result": result, "msg": msg}, status_code)


def post_json(url: str, body, headers: dict):
    service_response = requests.post(
        url,
        headers=headers,
        json=body,
        timeout=15
    )
    service_response.raise_for_status()
    return service_response.json()


def translate_prompt(text: str):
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

    result = post_json(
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
    )["value"][0]
    return result["detectedLanguage"], result["translations"]


def moderate_text(text: str):
    endpoint = os.environ["ContentSafetyEndpoint"].rstrip("/")
    return post_json(
        f"{endpoint}/contentsafety/text:analyze?api-version=2024-09-01",
        {
            "text": text,
            "categories": ["Hate", "SelfHarm", "Sexual", "Violence"],
            "outputType": "FourSeverityLevels"
        },
        {"Ocp-Apim-Subscription-Key": os.environ["ContentSafetyKey"]}
    )


@app.route("player/register", methods=["post"])
def register_player(req: HttpRequest) -> HttpResponse:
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
        player = Player(
            id=str(uuid.uuid4()),
            username=data["username"],
            password=data["password"],
            games_played=0,
            total_score=0,
        )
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
                "Password less than 8 characters or more than 12 characters."
            )
        return response(False, "Invalid request", 400)

    try:
        # shortcut: query-then-create can race, use an atomic username key if concurrent registration is required.
        existing_player = next(iter(player_container.query_items(
            query="SELECT TOP 1 VALUE c.id FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": player.username.lower()}
            ],
            enable_cross_partition_query=True
        )), None)
        if existing_player is not None:
            return response(False, "Username already exists.")

        stored_player = player.model_dump(exclude={"password"})
        stored_player["password_hash"] = hash_password(player.password)
        player_container.create_item(stored_player)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while registering player")
        return response(False, "Server error", 500)

    return response(True, "OK")

@app.route("player/login", methods=["post"])
def login_player(req: HttpRequest) -> HttpResponse:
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
        player = next(iter(player_container.query_items(
            query="SELECT TOP 1 c.id, c.password_hash FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": data["username"].lower()}
            ],
            enable_cross_partition_query=True
        )), None)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while logging in player")
        return response(False, "Server error", 500)

    if player is None or not verify_password(data["password"], player.get("password_hash")):
        return response(False, "Username or password incorrect.")

    return response(True, "OK")

@app.route("player/update", methods=["put"])
def update_player(req: HttpRequest) -> HttpResponse:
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

    if data["add_to_games_played"] < 0 or data["add_to_score"] < 0:
        return response(False, "Invalid scores.")

    try:
        player_id = cast(str | None, next(iter(player_container.query_items(
            query="SELECT TOP 1 VALUE c.id FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": data["username"].lower()}
            ],
            enable_cross_partition_query=True
        )), None))
        if player_id is None:
            return response(False, "Player does not exist.")

        player_container.patch_item(
            item=player_id,
            partition_key=player_id,
            patch_operations=[
                {
                    "op": "incr",
                    "path": "/games_played",
                    "value": data["add_to_games_played"]
                },
                {
                    "op": "incr",
                    "path": "/total_score",
                    "value": data["add_to_score"]
                }
            ]
        )
    except CosmosResourceNotFoundError:
        return response(False, "Player does not exist.")
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while updating player")
        return response(False, "Server error", 500)

    return response(True, "OK")


@app.route("prompt/create", methods=["post"])
def create_prompt(req: HttpRequest) -> HttpResponse:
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

    try:
        username = cast(str | None, next(iter(player_container.query_items(
            query="SELECT TOP 1 VALUE c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": prompt_input.username.lower()}
            ],
            enable_cross_partition_query=True
        )), None))
        if username is None:
            return response(False, "Player not found.", 404)

        detected_language, translations = translate_prompt(prompt_input.text)
        source_language = detected_language["language"]
        if (
            source_language not in SUPPORTED_LANGUAGES
            or detected_language["score"] < 0.2
        ):
            return response(False, "Unsupported language.")

        translated_text = {
            translation["language"]: translation["text"]
            for translation in translations
        }
        translated_text[source_language] = prompt_input.text
        prompt = Prompt(
            id=str(uuid.uuid4()),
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
        prompt_container.create_item(prompt.model_dump())
    except (
        CosmosHttpResponseError,
        requests.RequestException,
        KeyError,
        TypeError,
        ValueError,
        IndexError
    ):
        logging.exception("Error while creating prompt")
        return response(False, "Server error", 500)

    return response(True, "OK")


@app.route("prompt/moderate", methods=["post"])
def moderate_prompts(req: HttpRequest) -> HttpResponse:
    try:
        prompt_input = PromptModerateInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    results = []
    try:
        for prompt_id in prompt_input.prompt_ids:
            prompt = next(iter(prompt_container.query_items(
                query="SELECT TOP 1 c.id, c.texts FROM c WHERE c.id = @id",
                parameters=[{"name": "@id", "value": prompt_id}],
                enable_cross_partition_query=True
            )), None)
            if prompt is None:
                continue

            english_text = next(
                text["text"]
                for text in prompt["texts"]
                if text["language"] == "en"
            )
            analysis = moderate_text(english_text)["categoriesAnalysis"]
            average_severity = sum(
                category["severity"] for category in analysis
            ) / 4
            results.append({
                "prompt-id": prompt["id"],
                "outcome": average_severity > 2,
                "average_severity": average_severity
            })
    except (
        CosmosHttpResponseError,
        requests.RequestException,
        KeyError,
        TypeError,
        ValueError,
        IndexError,
        StopIteration
    ):
        logging.exception("Error while moderating prompts")
        return response(False, "Server error", 500)

    return json_response({"success": results})


@app.route("prompt/delete", methods=["post"])
def delete_prompts(req: HttpRequest) -> HttpResponse:
    try:
        prompt_input = PromptDeleteInput.model_validate(req.get_json())
    except ValueError:
        return response(False, "Invalid request", 400)

    try:
        username = next(iter(player_container.query_items(
            query="SELECT TOP 1 VALUE c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": prompt_input.username.lower()}
            ],
            enable_cross_partition_query=True
        )), None)
        if username is None:
            return response(
                False,
                "Player not found so cannot be deleted",
                404
            )

        prompts = list(prompt_container.query_items(
            query="SELECT c.id, c.username FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": prompt_input.username.lower()}
            ],
            enable_cross_partition_query=True
        ))
        for prompt in prompts:
            prompt_container.delete_item(
                item=prompt["id"],
                partition_key=prompt["username"]
            )
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while deleting prompts")
        return response(False, "Server error", 500)

    return response(True, f"{len(prompts)} prompts deleted")


@app.route("utils/get", methods=["post"])
def get_prompts(req: HttpRequest) -> HttpResponse:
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
        prompts = prompt_container.query_items(
            query=(
                "SELECT c.id, c.username, c.texts, c.tags FROM c "
                "WHERE ARRAY_CONTAINS(@players, LOWER(c.username))"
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
