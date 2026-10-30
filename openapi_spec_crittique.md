# Critique of the Quiplash OpenAPI Specification

## 1. Use resource routes and appropriate HTTP methods

Routes such as `POST /prompt/delete` describe actions rather than resources. I would use `POST /prompts` for creation and `DELETE /players/{username}/prompts` for deleting a player's prompts. The current `PUT /player/update` adds to existing counters, rather than replacing the player, so `PATCH /players/{username}/statistics` with clearly documented increment fields would better express its behaviour. Resource routes make operations easier to discover and extend. These changes would require clients and tests to adopt the new paths and methods. This would enesure RESTfulnes.

## 2. Return status codes that reflect the outcome

The specification returns HTTP 200 for failed registration, incorrect login credentials, and invalid player updates, leaving clients to inspect `result` and `msg` to find out what happened. I would use 201 for successful registration, 409 for an existing username, 400 for invalid input, 401 for incorrect login credentials, and 404 when a player does not exist. A consistent error schema could still include a message. Accurate status codes improve client handling, monitoring, and generated documentation.

## 3. Document function-key authentication

The assignment supplies a Function App key for the deployed API, but the OpenAPI document defines no security scheme or operation-level security requirement. I would add an `apiKey` security scheme for the `x-functions-key` header and apply it to the protected operations. The specification should also describe the response when the key is missing or invalid, without including a real key. This would let Swagger UI and generated clients prompt for the required credential and help developers distinguish access failures from application errors.
