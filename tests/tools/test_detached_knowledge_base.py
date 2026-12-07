"""A knowledge base that is not attached is a configuration fact, not a fault.

The KB tools stay mounted after the user detaches every knowledge base, so
``tools[]`` (and the provider's prompt cache with it) survives the detach. The
model then calls ``rag`` with the name it remembers, and the tool refuses. That
refusal has to read as "nothing is attached this turn" — a broken knowledge
base is a different thing entirely, and the model used to tell the user so.
"""

from __future__ import annotations

import pytest

from deeptutor.core.context import UnifiedContext
from deeptutor.tools.builtin import RAGTool, _detached_kb_result


class TestDetachedKnowledgeBase:
    """The refusal itself: a failed result, never an exception."""

    def test_a_detached_knowledge_base_is_refused_as_a_result(self) -> None:
        result = _detached_kb_result("高中地理", {"_attached_kb_names": []})

        assert result is not None
        assert result.success is False
        assert result.metadata["error_type"] == "knowledge_base_not_attached"
        assert result.metadata["kb_name"] == "高中地理"
        assert "not attached" in result.content
        # The knowledge base is fine; only this turn has none attached.
        assert "is fine" in result.content

    def test_an_attached_knowledge_base_is_not_refused(self) -> None:
        assert _detached_kb_result("高中地理", {"_attached_kb_names": ["高中地理"]}) is None
        # No list at all: the turn did not scope the tools, so nothing is refused.
        assert _detached_kb_result("高中地理", {}) is None

    def test_a_refusal_names_the_knowledge_bases_that_are_attached(self) -> None:
        result = _detached_kb_result("历史", {"_attached_kb_names": ["高中地理"]})

        assert result is not None
        assert "高中地理" in result.content
        assert "not attached" in result.content

    @pytest.mark.asyncio
    async def test_the_rag_tool_reports_the_refusal_instead_of_raising(self) -> None:
        result = await RAGTool().execute(
            query="热力环流",
            kb_name="高中地理",
            _attached_kb_names=[],
        )

        assert result.success is False
        assert result.metadata["error_type"] == "knowledge_base_not_attached"
        assert "not attached" in result.content


class _Pipeline:
    """Just enough of the chat pipeline to render its knowledge-base note."""

    language = "zh"

    def __init__(self, *, sticky_only: bool, rag_kbs: list[str] | None = None) -> None:
        self._kb_tools_sticky_only = sticky_only
        self._rag_kbs = rag_kbs

    @staticmethod
    def _selected_kbs(context: UnifiedContext) -> list[str]:
        return [kb for kb in context.knowledge_bases if str(kb).strip()]

    def _coexisting_rag_kbs(self, context: UnifiedContext) -> list[str]:
        if self._rag_kbs is not None:
            return self._rag_kbs
        return self._selected_kbs(context)

    @staticmethod
    def _kb_manifest_system_note() -> str:
        return ""

    @staticmethod
    def _pageindex_system_note() -> str:
        return ""


def _note(
    *,
    knowledge_bases: list[str],
    sticky_only: bool,
    language: str = "zh",
    rag_kbs: list[str] | None = None,
) -> str:
    from deeptutor.agents.loop.pipeline import AgenticLoopPipeline

    pipeline = _Pipeline(sticky_only=sticky_only, rag_kbs=rag_kbs)
    pipeline.language = language
    context = UnifiedContext(knowledge_bases=knowledge_bases)
    return AgenticLoopPipeline._kb_system_note(pipeline, context)


class TestKnowledgeBaseSystemNote:
    """What the model is told about the knowledge bases of this turn."""

    def test_a_turn_without_knowledge_bases_says_so(self) -> None:
        note = _note(knowledge_bases=[], sticky_only=True)

        assert "本轮没有挂载任何知识库" in note
        assert "rag" in note

    def test_the_note_does_not_call_the_knowledge_base_broken(self) -> None:
        note = _note(knowledge_bases=[], sticky_only=True)

        assert "故障" in note  # "do not read this as a fault"
        assert "知识库不可用" not in note

    def test_the_english_note_says_the_same_thing(self) -> None:
        note = _note(knowledge_bases=[], sticky_only=True, language="en")

        assert "No knowledge base is attached to this turn" in note
        assert "do not read that as a broken knowledge base" in note

    def test_an_attached_knowledge_base_replaces_the_note(self) -> None:
        note = _note(knowledge_bases=["高中地理"], sticky_only=False)

        assert "用户已挂载知识库：高中地理" in note
        assert "本轮没有挂载任何知识库" not in note

    def test_a_turn_without_the_knowledge_base_tools_says_nothing(self) -> None:
        # The tools are not mounted, so there is nothing to explain.
        assert _note(knowledge_bases=[], sticky_only=False) == ""

    def test_a_knowledge_base_of_its_own_is_not_a_turn_without_one(self) -> None:
        # A PageIndex library is read through its own SDK tools, not rag: the
        # turn still carries a knowledge base.
        note = _note(
            knowledge_bases=["pageindex-kb"],
            sticky_only=True,
            rag_kbs=[],
        )

        assert "本轮没有挂载任何知识库" not in note
