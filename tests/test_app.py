"""Tests for AskBot's server. Gemini is replaced by a fake, so no API key or internet is needed.

Run with:  python -m pytest
"""

import json
from types import SimpleNamespace

import pytest
from google.genai import errors

import app as askbot


def chunk(text):
    return SimpleNamespace(text=text)


def api_error(code):
    return errors.APIError(code, {"error": {"code": code, "message": "fake", "status": "FAKE"}})


class FakeModels:
    """Stands in for client.models. `plan` maps model name -> list of texts, or an exception."""

    def __init__(self, plan):
        self.plan = plan
        self.calls = []

    def generate_content_stream(self, model, contents, config):
        self.calls.append({"model": model, "contents": contents, "config": config})
        result = self.plan[model]
        if isinstance(result, Exception):
            def failing():
                raise result
                yield  # makes this a generator, like the real SDK's lazy stream
            return failing()
        return (chunk(t) for t in result)


@pytest.fixture
def client():
    askbot.app.config["TESTING"] = True
    askbot._hits.clear()
    return askbot.app.test_client()


@pytest.fixture
def fake(monkeypatch):
    def install(plan):
        models = FakeModels(plan)
        monkeypatch.setattr(askbot, "get_client", lambda: SimpleNamespace(models=models))
        return models
    return install


def post(client, *messages):
    msgs = [{"role": r, "content": c} for r, c in messages]
    return client.post("/api/chat", json={"messages": msgs})


def events(response):
    return [json.loads(line) for line in response.get_data(as_text=True).splitlines() if line]


# ---------- happy path ----------

def test_home_page_loads(client):
    res = client.get("/")
    assert res.status_code == 200
    assert b"AskBot" in res.data


def test_streams_reply(client, fake):
    fake({askbot.MODEL: ["Hello", " there!"]})
    res = post(client, ("user", "Hi"))
    assert res.status_code == 200
    assert res.mimetype == "application/x-ndjson"
    assert events(res) == [{"delta": "Hello"}, {"delta": " there!"}, {"done": True}]


def test_sends_system_prompt_and_history(client, fake):
    models = fake({askbot.MODEL: ["ok"]})
    post(client, ("user", "My name is Om"), ("assistant", "Hi Om!"), ("user", "What is my name?"))
    call = models.calls[0]
    assert [c.role for c in call["contents"]] == ["user", "model", "user"]
    assert "AskBot" in call["config"].system_instruction


def test_only_recent_history_is_sent(client, fake):
    models = fake({askbot.MODEL: ["ok"]})
    msgs = [("user" if i % 2 == 0 else "assistant", f"m{i}") for i in range(31)]
    post(client, *msgs)
    assert len(models.calls[0]["contents"]) == askbot.MAX_HISTORY


# ---------- input checks ----------

@pytest.mark.parametrize("body", [{}, {"messages": []}, {"messages": "hi"},
                                  {"messages": [{"role": "user", "content": "   "}]},
                                  {"messages": [{"role": "assistant", "content": "hi"}]}])
def test_rejects_bad_input(client, body):
    res = client.post("/api/chat", json=body)
    assert res.status_code == 400
    assert "error" in res.get_json()


# ---------- errors and backup model ----------

def test_falls_back_when_main_model_busy(client, fake):
    models = fake({askbot.MODEL: api_error(503), askbot.FALLBACK_MODEL: ["From backup"]})
    res = post(client, ("user", "Hi"))
    assert events(res)[0] == {"delta": "From backup"}
    assert [c["model"] for c in models.calls] == [askbot.MODEL, askbot.FALLBACK_MODEL]


def test_both_models_busy_gives_friendly_error(client, fake):
    fake({askbot.MODEL: api_error(503), askbot.FALLBACK_MODEL: api_error(503)})
    res = post(client, ("user", "Hi"))
    assert res.status_code == 502
    assert "busy" in res.get_json()["error"]


def test_bad_key_is_not_retried(client, fake):
    models = fake({askbot.MODEL: api_error(403), askbot.FALLBACK_MODEL: ["never used"]})
    res = post(client, ("user", "Hi"))
    assert "API key" in res.get_json()["error"]
    assert len(models.calls) == 1


def test_missing_key(client, monkeypatch):
    def no_key():
        raise askbot.MissingKeyError()
    monkeypatch.setattr(askbot, "get_client", no_key)
    res = post(client, ("user", "Hi"))
    assert res.status_code == 500
    assert "no API key" in res.get_json()["error"]


def test_empty_reply(client, fake):
    fake({askbot.MODEL: ["", ""]})
    assert "error" in events(post(client, ("user", "Hi")))[-1]


# ---------- rate limiting ----------

def test_rate_limit(client, fake, monkeypatch):
    monkeypatch.setattr(askbot, "RATE_LIMIT", 3)
    fake({askbot.MODEL: ["ok"]})
    codes = [post(client, ("user", "Hi")).status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]
