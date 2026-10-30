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
    "ContentSafetyEndpoint": "https://safety.example.com",
    "ContentSafetyKey": "safety-key",
}

with patch.dict(os.environ, ENVIRONMENT), patch(
    "azure.cosmos.CosmosClient.from_connection_string"
):
    function_app = importlib.import_module("function_app")


def analysis(*severities):
    return {
        "categoriesAnalysis": [
            {"category": category, "severity": severity}
            for category, severity in zip(
                ("Hate", "SelfHarm", "Sexual", "Violence"), severities
            )
        ]
    }


class ModeratePromptTests(unittest.TestCase):
    def setUp(self):
        self.prompt_container = Mock()
        function_app.prompt_container = self.prompt_container

    def request(self, payload):
        return func.HttpRequest(
            method="POST",
            url="http://localhost/prompt/moderate",
            body=json.dumps(payload).encode(),
        )

    def body(self, response):
        return json.loads(response.get_body())

    def test_returns_safe_and_unsafe_averages_and_ignores_missing_ids(self):
        self.prompt_container.query_items.side_effect = (
            iter(({"id": "unsafe", "texts": [{"language": "en", "text": "bad"}]},)),
            iter(({"id": "safe", "texts": [{"language": "en", "text": "fine"}]},)),
            iter(()),
        )
        with patch.object(
            function_app,
            "moderate_text",
            side_effect=(analysis(4, 4, 2, 2), analysis(0, 0, 2, 0)),
        ):
            response = function_app.moderate_prompts(self.request({
                "prompt-ids": ["unsafe", "safe", "missing"]
            }))

        self.assertEqual(200, response.status_code)
        self.assertEqual({"success": [
            {"prompt-id": "unsafe", "outcome": True, "average_severity": 3.0},
            {"prompt-id": "safe", "outcome": False, "average_severity": 0.5},
        ]}, self.body(response))

    def test_rejects_invalid_request(self):
        response = function_app.moderate_prompts(self.request({
            "prompt-ids": [123]
        }))

        self.assertEqual(400, response.status_code)
        self.assertEqual(
            {"result": False, "msg": "Invalid request"},
            self.body(response),
        )

    def test_uses_content_safety_text_api(self):
        with patch.dict(os.environ, ENVIRONMENT), patch.object(
            function_app,
            "post_json",
            return_value=analysis(0, 0, 0, 0),
        ) as post:
            result = function_app.moderate_text("English prompt")

        self.assertEqual(analysis(0, 0, 0, 0), result)
        url, body, headers = post.call_args.args
        self.assertEqual(
            "https://safety.example.com/contentsafety/text:analyze?api-version=2024-09-01",
            url,
        )
        self.assertEqual("FourSeverityLevels", body["outputType"])
        self.assertEqual("safety-key", headers["Ocp-Apim-Subscription-Key"])


if __name__ == "__main__":
    unittest.main()
