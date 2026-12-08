"""One non-streaming request to a selected OpenAI-compatible endpoint."""
import json
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from .models import load

OPENROUTER = "https://openrouter.ai/api/v1/chat/completions"


def endpoint_url(endpoint):
    try:
        url = urlsplit(endpoint)
        valid = url.scheme == "https" and url.hostname and not any((url.username, url.password, url.query, url.fragment))
        _ = url.port
        if not valid or any(char.isspace() or char in "\\?#" for char in endpoint):
            raise ValueError
    except ValueError:
        raise ValueError("Use an HTTPS chat completions URL without credentials, query or fragment") from None
    return endpoint


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def classify(status):
    if status in (401, 403):
        return "auth"
    if status == 429:
        return "rate_limit"
    if status >= 500:
        return "server"
    return f"http_{status}"


def request(endpoint, key, model, frozen, sampling, timeout):
    body = dict(model=model, messages=[{"role": "user", "content": frozen.rendered_prompt}],
                stream=False, **sampling)
    if frozen.output_format == "api_structured_json":
        body["response_format"] = load("prompts")["api_response_format"]
    req = Request(endpoint_url(endpoint), data=json.dumps(body).encode(), headers={
        "Authorization": f"Bearer {key}", "Content-Type": "application/json"}, method="POST")
    try:
        with build_opener(NoRedirect).open(req, timeout=timeout) as response:
            data = json.load(response)
        choice = data["choices"][0]
        raw = choice["message"].get("content")
        truncated = choice.get("finish_reason") == "length"
        if not isinstance(raw, str):
            return "", None, "truncated" if truncated else "invalid_response"
        reported = data.get("model")
        return raw.replace(key, "[已移除密钥]"), reported.replace(key, "[已移除密钥]") if isinstance(reported, str) else None, "truncated" if truncated else None
    except HTTPError as error:
        error.close()
        return "", None, classify(error.code)
    except TimeoutError:
        return "", None, "timeout"
    except (URLError, OSError):
        return "", None, "network"
    except (KeyError, IndexError, TypeError, ValueError):
        return "", None, "invalid_response"
