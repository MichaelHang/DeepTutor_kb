"""A gateway may refuse a request it accepts moments later.

SiliconFlow answers ``HTTP 400 {"code": 20015, "message": "The parameter is
invalid"}`` for a batch that then succeeds unchanged — observed while
indexing a 4 000-page manual, where one refusal discarded a multi-hour run.
The refusal carries no actionable parameter name, so the adapter retries it
with a backoff instead of failing the whole index.
"""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from deeptutor.services.embedding.adapters.base import EmbeddingProviderError, EmbeddingRequest
from deeptutor.services.embedding.adapters.openai_compatible import (
    OpenAICompatibleEmbeddingAdapter,
)

_SILICONFLOW_BODY = {"code": 20015, "message": "The parameter is invalid. Please check again."}


class _RefusingThenServingTransport(httpx.AsyncBaseTransport):
    """Refuses the first ``refusals`` requests, then serves the payload."""

    def __init__(self, refusals: int, dim: int = 4) -> None:
        self.refusals = refusals
        self.calls = 0
        self.captured_payloads: list[dict[str, Any]] = []
        self._dim = dim

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        import json as _json

        self.calls += 1
        self.captured_payloads.append(_json.loads(request.content.decode("utf-8")))
        if self.calls <= self.refusals:
            return httpx.Response(400, json=_SILICONFLOW_BODY)
        return httpx.Response(
            200,
            json={
                "object": "list",
                "data": [{"object": "embedding", "index": 0, "embedding": [0.1] * self._dim}],
                "model": "stub",
                "usage": {"prompt_tokens": 1, "total_tokens": 1},
            },
        )


def _install_transport(
    monkeypatch: pytest.MonkeyPatch, transport: httpx.AsyncBaseTransport
) -> None:
    real_client_init = httpx.AsyncClient.__init__

    def _patched_init(self: httpx.AsyncClient, *args: Any, **kwargs: Any) -> None:
        kwargs["transport"] = transport
        real_client_init(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", _patched_init)


def _make_adapter() -> OpenAICompatibleEmbeddingAdapter:
    adapter = OpenAICompatibleEmbeddingAdapter(
        {
            "api_key": "sk-test",
            "base_url": "https://api.siliconflow.cn/v1/embeddings",
            "model": "BAAI/bge-m3",
            "request_timeout": 30,
            "retry_transient_bad_request": True,
        }
    )
    # Keep the test fast: the production backoff is 1s/2s/4s.
    adapter._RETRY_BACKOFF = 0.0
    return adapter


@pytest.mark.asyncio
async def test_transient_bad_request_is_retried_until_it_succeeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transport = _RefusingThenServingTransport(refusals=2)
    _install_transport(monkeypatch, transport)

    response = await _make_adapter().embed(EmbeddingRequest(texts=["hello"], model="BAAI/bge-m3"))

    assert response.embeddings
    assert transport.calls == 3
    # The retry must not change the request: the refusal names no parameter,
    # so adding one would break gateways that reject it (#651).
    assert all("encoding_format" not in payload for payload in transport.captured_payloads)


@pytest.mark.asyncio
async def test_a_persistent_bad_request_still_surfaces(monkeypatch: pytest.MonkeyPatch) -> None:
    """The retry is bounded: a gateway that keeps refusing must not loop."""

    class _AlwaysRefuses(httpx.AsyncBaseTransport):
        def __init__(self) -> None:
            self.calls = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            return httpx.Response(400, json=_SILICONFLOW_BODY)

    transport = _AlwaysRefuses()
    _install_transport(monkeypatch, transport)

    adapter = _make_adapter()
    with pytest.raises(EmbeddingProviderError):
        await adapter.embed(EmbeddingRequest(texts=["hello"], model="BAAI/bge-m3"))
    assert transport.calls == adapter._MAX_BAD_REQUEST_RETRIES + 1


@pytest.mark.asyncio
async def test_other_client_errors_are_not_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    """A 401/403 is a configuration problem, not a transient hiccup."""

    class _Unauthorized(httpx.AsyncBaseTransport):
        def __init__(self) -> None:
            self.calls = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            return httpx.Response(401, json={"error": "invalid token"})

    transport = _Unauthorized()
    _install_transport(monkeypatch, transport)

    with pytest.raises(EmbeddingProviderError):
        await _make_adapter().embed(EmbeddingRequest(texts=["hello"], model="BAAI/bge-m3"))
    assert transport.calls == 1


@pytest.mark.asyncio
async def test_a_gateway_without_the_flag_keeps_failing_fast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only the gateways known to wobble get the retry; the rest fail fast."""
    adapter = OpenAICompatibleEmbeddingAdapter(
        {
            "api_key": "sk-test",
            "base_url": "https://api.example.test/v1/embeddings",
            "model": "bge-large",
            "request_timeout": 30,
        }
    )
    adapter._RETRY_BACKOFF = 0.0

    transport = _RefusingThenServingTransport(refusals=1)
    _install_transport(monkeypatch, transport)

    with pytest.raises(EmbeddingProviderError):
        await adapter.embed(EmbeddingRequest(texts=["hello"], model="bge-large"))
    assert transport.calls == 1


def test_only_siliconflow_is_marked_as_wobbling() -> None:
    from deeptutor.services.config.provider_runtime import EMBEDDING_PROVIDERS

    marked = {name for name, spec in EMBEDDING_PROVIDERS.items() if spec.transient_bad_request}
    assert marked == {"siliconflow"}


@pytest.mark.asyncio
async def test_a_gateway_hiccup_is_retried_for_every_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A 502 from the gateway is transient for every provider, not just SiliconFlow."""

    class _BadGateway(httpx.AsyncBaseTransport):
        def __init__(self) -> None:
            self.calls = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            if self.calls == 1:
                return httpx.Response(502, text="<html><title>502 Bad Gateway</title></html>")
            return httpx.Response(
                200,
                json={
                    "object": "list",
                    "data": [{"object": "embedding", "index": 0, "embedding": [0.1] * 4}],
                    "model": "stub",
                    "usage": {"prompt_tokens": 1, "total_tokens": 1},
                },
            )

    transport = _BadGateway()
    _install_transport(monkeypatch, transport)

    adapter = OpenAICompatibleEmbeddingAdapter(
        {
            "api_key": "sk-test",
            "base_url": "https://api.example.test/v1/embeddings",
            "model": "bge-large",
            "request_timeout": 30,
        }
    )
    adapter._RETRY_BACKOFF = 0.0

    response = await adapter.embed(EmbeddingRequest(texts=["hello"], model="bge-large"))
    assert response.embeddings
    assert transport.calls == 2


@pytest.mark.asyncio
async def test_a_persistent_gateway_hiccup_still_surfaces(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class _AlwaysBadGateway(httpx.AsyncBaseTransport):
        def __init__(self) -> None:
            self.calls = 0

        async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
            self.calls += 1
            return httpx.Response(503, text="<html><title>503 Service Unavailable</title></html>")

    transport = _AlwaysBadGateway()
    _install_transport(monkeypatch, transport)

    adapter = OpenAICompatibleEmbeddingAdapter(
        {
            "api_key": "sk-test",
            "base_url": "https://api.example.test/v1/embeddings",
            "model": "bge-large",
            "request_timeout": 30,
        }
    )
    adapter._RETRY_BACKOFF = 0.0

    with pytest.raises(EmbeddingProviderError):
        await adapter.embed(EmbeddingRequest(texts=["hello"], model="bge-large"))
    assert transport.calls == adapter._MAX_SERVER_ERROR_RETRIES + 1
