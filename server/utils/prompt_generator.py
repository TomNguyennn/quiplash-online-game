import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.request import Request, urlopen


def generate_prompts(count):
    endpoint = os.environ["AZURE_OPENAI_ENDPOINT"].rstrip("/")
    deployment = os.environ["AZURE_OPENAI_DEPLOYMENT"]
    version = os.environ.get("AZURE_OPENAI_API_VERSION", "2024-10-21")
    request = Request(
        f"{endpoint}/openai/deployments/{deployment}/chat/completions?api-version={version}",
        data=json.dumps({
            "response_format": {"type": "json_object"},
            "messages": [{"role": "user", "content": f"Create {count} clean, funny Quiplash question prompts, each 20-100 characters. Return JSON {{\"prompts\":[...]}}."}],
        }).encode(),
        headers={"Content-Type": "application/json", "api-key": os.environ["AZURE_OPENAI_KEY"]},
        method="POST",
    )
    with urlopen(request, timeout=30) as response:
        result = json.loads(response.read())
    prompts = json.loads(result["choices"][0]["message"]["content"])["prompts"]
    prompts = [text.strip() for text in prompts if isinstance(text, str) and 20 <= len(text.strip()) <= 100]
    if not prompts:
        raise ValueError("Azure OpenAI returned no valid prompts")
    return prompts


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/prompts":
            self.send_error(404)
            return
        try:
            count = max(1, min(20, int(json.loads(self.rfile.read(int(self.headers["Content-Length"]))).get("count", 9))))
            body = {"prompts": generate_prompts(count)}
            self.send_response(200)
        except Exception as error:
            body = {"error": str(error)}
            self.send_response(502)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(body).encode())