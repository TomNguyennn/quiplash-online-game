import azure.functions as func
import json
import logging
from azure.functions import HttpRequest, HttpResponse
import uuid

import os
from azure.cosmos import CosmosClient
from azure.cosmos.exceptions import CosmosHttpResponseError, CosmosResourceNotFoundError
from pydantic import ValidationError

from utils.Player import Player

quiplash_db = CosmosClient.from_connection_string(os.environ["AzureCosmosDBConnectionString"])
quiplash_db_proxy = quiplash_db.get_database_client(os.environ["DatabaseName"])
player_container = quiplash_db_proxy.get_container_client(os.environ["PlayerContainerName"])
prompt_container = quiplash_db_proxy.get_container_client(os.environ["PromptsContainerName"])

app = func.FunctionApp()


def response(result: bool, msg: str, status_code: int = 200) -> HttpResponse:
    return HttpResponse(
        json.dumps({"result": result, "msg": msg}),
        status_code=status_code,
        mimetype="application/json"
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

        player_container.create_item(player.model_dump())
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
            query="SELECT TOP 1 VALUE c.id FROM c WHERE LOWER(c.username) = @username AND c.password = @password",
            parameters=[
                {"name": "@username", "value": data["username"].lower()},
                {"name": "@password", "value": data["password"]}
            ],
            enable_cross_partition_query=True
        )), None)
    except CosmosHttpResponseError:
        logging.exception("Cosmos DB error while logging in player")
        return response(False, "Server error", 500)

    if player is None:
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
        player_id = next(iter(player_container.query_items(
            query="SELECT TOP 1 VALUE c.id FROM c WHERE LOWER(c.username) = @username",
            parameters=[
                {"name": "@username", "value": data["username"].lower()}
            ],
            enable_cross_partition_query=True
        )), None)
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
