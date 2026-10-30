import importlib
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import azure.functions as func


PROJECT_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_DIR))

ENVIRONMENT = {
    "AzureCosmosDBConnectionString": "AccountEndpoint=https://example.com/;AccountKey=fake-key;",
    "DatabaseName": "quiplash",
    "PlayerContainerName": "player",
    "PromptsContainerName": "prompt",
    "TranslationEndpoint": "https://api.cognitive.microsofttranslator.com",
    "TranslationKey": "translation-key",
    "TranslationLocation": "uksouth",
    "ContentSafetyEndpoint": "https://safety.example.com",
    "ContentSafetyKey": "safety-key",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


def translations():
    return [
        {"language": language, "text": f"translated-{language}"}
        for language in function_app.SUPPORTED_LANGUAGES
    ]


class CreatePromptTests(unittest.TestCase):
    def setUp(self):
        self.player_container = Mock()
        self.player_container.query_items.return_value = iter(("Luisx",))
        self.prompt_container = Mock()
        function_app.player_container = self.player_container
        function_app.prompt_container = self.prompt_container

    def request(self, payload):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/prompt/create",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def valid_payload(self):
        return {
            "text": "The most useless Python one-line program",
            "username": "LUISX",
            "tags": ["Coding", "coding", "Fun"],
        }

    def test_creates_all_translations_and_keeps_original_source(self):
        with patch.object(
            function_app,
            "translate_prompt",
            return_value=({"language": "en", "score": 1.0}, translations()),
        ):
            response = function_app.create_prompt(self.request(self.valid_payload()))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"result": True, "msg": "OK"}, self.body(response))
        saved_prompt = self.prompt_container.create_item.call_args.args[0]
        self.assertEqual("Luisx", saved_prompt["username"])
        self.assertEqual(["Coding", "Fun"], saved_prompt["tags"])
        self.assertEqual(list(function_app.SUPPORTED_LANGUAGES), [
            text["language"] for text in saved_prompt["texts"]
        ])
        self.assertEqual(self.valid_payload()["text"], saved_prompt["texts"][0]["text"])

    def test_rejects_prompt_and_tag_boundaries(self):
        cases = (
            ({**self.valid_payload(), "text": "x" * 19},
             "Prompt less than 20 characters or more than 100 characters."),
            ({**self.valid_payload(), "text": "x" * 101},
             "Prompt less than 20 characters or more than 100 characters."),
            ({**self.valid_payload(), "tags": []},
             "There must be at least one tag."),
            ({**self.valid_payload(), "tags": ["x"]},
             "Tag less than 2 characters or more than 10 characters."),
            ({**self.valid_payload(), "tags": ["x" * 11]},
             "Tag less than 2 characters or more than 10 characters."),
        )
        for payload, message in cases:
            with self.subTest(message=message, payload=payload):
                response = function_app.create_prompt(self.request(payload))
                self.assertEqual({"result": False, "msg": message}, self.body(response))

        self.prompt_container.create_item.assert_not_called()

    def test_rejects_unsupported_language(self):
        with patch.object(
            function_app,
            "translate_prompt",
            return_value=({"language": "fr", "score": 1.0}, translations()),
        ):
            response = function_app.create_prompt(self.request(self.valid_payload()))

        self.assertEqual(
            {"result": False, "msg": "Unsupported language."},
            self.body(response),
        )
        self.prompt_container.create_item.assert_not_called()

    def test_rejects_low_language_confidence(self):
        with patch.object(
            function_app,
            "translate_prompt",
            return_value=({"language": "en", "score": 0.1}, translations()),
        ):
            response = function_app.create_prompt(self.request(self.valid_payload()))

        self.assertEqual(
            {"result": False, "msg": "Unsupported language."},
            self.body(response),
        )

    def test_rejects_missing_player_before_translation(self):
        self.player_container.query_items.return_value = iter(())
        with patch.object(function_app, "translate_prompt") as translate:
            response = function_app.create_prompt(self.request(self.valid_payload()))

        self.assertEqual(404, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Player not found."},
            self.body(response),
        )
        translate.assert_not_called()

    def test_uses_2026_nmt_translation_request(self):
        service_result = {
            "value": [{
                "detectedLanguage": {"language": "en", "score": 1.0},
                "translations": translations(),
            }]
        }
        with patch.dict(os.environ, ENVIRONMENT), patch.object(
            function_app, "post_json", return_value=service_result
        ) as post:
            detected, translated = function_app.translate_prompt("Hello world")

        self.assertEqual("en", detected["language"])
        self.assertEqual(translations(), translated)
        url, body, headers = post.call_args.args
        self.assertEqual(
            "https://api.cognitive.microsofttranslator.com/translate?api-version=2026-06-06",
            url,
        )
        self.assertEqual("uksouth", headers["Ocp-Apim-Subscription-Region"])
        self.assertEqual(
            [
                {"language": language, "deploymentName": "general"}
                for language in function_app.SUPPORTED_LANGUAGES
            ],
            body["inputs"][0]["targets"],
        )

    def test_post_json_uses_requests(self):
        service_response = Mock()
        service_response.json.return_value = {"ok": True}
        with patch.object(
            function_app.requests,
            "post",
            return_value=service_response,
        ) as post:
            result = function_app.post_json(
                "https://example.com",
                {"text": "hello"},
                {"Authorization": "key"},
            )

        self.assertEqual({"ok": True}, result)
        post.assert_called_once_with(
            "https://example.com",
            headers={"Authorization": "key"},
            json={"text": "hello"},
            timeout=15,
        )
        service_response.raise_for_status.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
