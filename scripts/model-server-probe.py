"""Verify local Ollama inference and write Crosscheck's runtime descriptor."""

import json
import sys
import time
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import URLError
from urllib.request import ProxyHandler, Request, build_opener

ORIGIN = "http://127.0.0.1:11434"
MODEL = "qwen3.5:9b"
DEST = Path(__file__).resolve().parents[1] / ".local" / "model-runtime.json"
LOCAL_HTTP = build_opener(ProxyHandler({}))
SCHEMA = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["supported", "contradicted"]},
        "evidenceId": {"type": "string", "enum": ["S1", "S2"]},
    },
    "required": ["verdict", "evidenceId"],
    "additionalProperties": False,
}


def api(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    request = Request(ORIGIN + path, data, {"Content-Type": "application/json"})
    with LOCAL_HTTP.open(request, timeout=180) as response:
        return json.load(response)


def probe(claim, expected):
    prompt = (
        "Use these synthetic reports only. S1: North's 2024 revenue was 15 million. "
        "S2: South's 2024 revenue was 20 million. Return a JSON verdict about "
        f"the claim and the ID of the relevant report. Claim: {claim}"
    )
    start = time.monotonic()
    result = api("/v1/chat/completions", {
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt}],
        "stream": False,
        "temperature": 0,
        "reasoning_effort": "none",
        "max_tokens": 128,
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "evidence_check", "strict": True, "schema": SCHEMA},
        },
    })
    elapsed = round((time.monotonic() - start) * 1000)
    choice = result["choices"][0]
    answer = json.loads(choice["message"]["content"])
    if result["model"] != MODEL or choice["finish_reason"] != "stop" or answer != expected:
        raise ValueError("Returned model, finish reason, or evidence verdict did not match the probe.")
    usage = result["usage"]
    if not all(usage[k] > 0 for k in ("prompt_tokens", "completion_tokens", "total_tokens")):
        raise ValueError("Missing positive token counts")
    print(json.dumps({"answer": answer, "elapsedMs": elapsed, "usage": usage}))


def main():
    probe("South's 2024 revenue was 20 million.", {"verdict": "supported", "evidenceId": "S2"})
    probe("North's 2024 revenue was 10 million.", {"verdict": "contradicted", "evidenceId": "S1"})
    resident = next((m for m in api("/api/ps")["models"] if m["name"] == MODEL), None)
    if not resident or not resident.get("digest") or not resident.get("context_length"):
        raise ValueError("Cannot verify the loaded model digest and context length")
    descriptor = {
        "baseURL": ORIGIN + "/v1",
        "model": MODEL,
        "provider": "ollama",
        "pricingUrl": "https://ollama.com/pricing",
        "apiKeyRequired": False,
        "reasoning_effort": "none",
        "responseFormat": "json_schema",
        "contextLength": resident["context_length"],
        "digest": "sha256:" + resident["digest"].removeprefix("sha256:"),
        "costBasis": "Local inference has no API token charge. Electricity and hardware costs were not measured.",
    }
    DEST.parent.mkdir(exist_ok=True)
    with NamedTemporaryFile("w", dir=DEST.parent, delete=False) as temp:
        temp.write(json.dumps(descriptor, indent=2) + "\n")
    Path(temp.name).replace(DEST)
    print(f"Verified {MODEL}; wrote {DEST}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, URLError, ValueError, KeyError, IndexError) as error:
        sys.exit(f"Local model probe failed: {error}")
