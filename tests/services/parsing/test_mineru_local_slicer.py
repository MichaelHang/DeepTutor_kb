"""Tests for the local MinerU page-range slicer.

The local CLI keeps a whole document's rendered pages alive in one process, so
a multi-thousand-page manual exhausts memory (Apple Silicon: MPS climbs past
10 GB and the server dies, which the client sees as an empty
``httpx.ReadError``). Slicing into page ranges and merging the artifacts back
keeps the memory bounded *and* leaves the knowledge base with one document.
"""

from __future__ import annotations

import json
from pathlib import Path

from pypdf import PdfReader, PdfWriter
import pytest

from deeptutor.services.parsing.engines.mineru import local_parts
from deeptutor.services.parsing.engines.mineru.config import MinerUError
from deeptutor.services.parsing.engines.mineru.local import LocalParseReason


def _make_pdf(path: Path, pages: int) -> Path:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=612, height=792)
    with open(path, "wb") as out:
        writer.write(out)
    return path


def _write_part_artifacts(part_dir: Path, stem: str, *, pages: int, images: dict[str, bytes]):
    """Lay out one part's artifacts the way the MinerU CLI does."""
    content_dir = part_dir / stem / "txt"
    content_dir.mkdir(parents=True)
    (content_dir / f"{stem}.md").write_text(
        f"# {stem}\n" + "".join(f"![{n}](images/{n})\n" for n in images), encoding="utf-8"
    )
    items = [{"type": "text", "text": f"page {i}", "page_idx": i} for i in range(pages)]
    items += [{"type": "image", "img_path": f"images/{n}", "page_idx": 0} for n in images]
    (content_dir / f"{stem}_content_list.json").write_text(json.dumps(items), encoding="utf-8")
    images_dir = content_dir / "images"
    images_dir.mkdir()
    for name, data in images.items():
        (images_dir / name).write_bytes(data)
    return content_dir


@pytest.fixture
def fake_parse(monkeypatch: pytest.MonkeyPatch):
    """Replace the per-part CLI parse with one that writes synthetic artifacts."""
    calls: list[tuple[str, int]] = []

    def fake(
        source_path,
        output_base_dir,
        *,
        on_output=None,
        cli_command=None,
        extra_env=None,
        cli_options=(),
        **_kwargs,
    ):
        src = Path(source_path)
        pages = len(PdfReader(str(src)).pages)
        calls.append((src.name, pages))
        stem = src.stem
        part_dir = Path(output_base_dir)
        _write_part_artifacts(part_dir, stem, pages=pages, images={"a.jpg": b"img"})
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", fake)
    return calls


def test_small_pdf_parses_as_one_document(tmp_path, fake_parse):
    pdf = _make_pdf(tmp_path / "small.pdf", 30)

    result = local_parts.parse_pdf_in_parts(pdf, tmp_path / "out")

    assert result.ok
    assert len(fake_parse) == 1
    assert fake_parse[0][0] == "small.pdf"


def test_oversized_pdf_is_parsed_in_page_ranges(tmp_path, fake_parse):
    pdf = _make_pdf(tmp_path / "book.pdf", 250)

    result = local_parts.parse_pdf_in_parts(pdf, tmp_path / "out", pages_per_part=64)

    assert result.ok
    # 250 pages at 64 per part → 64 + 64 + 64 + 58.
    assert [count for _, count in fake_parse] == [64, 64, 64, 58]
    assert all(name.startswith("book_part") for name, _ in fake_parse)


def test_merged_document_has_absolute_page_numbers(tmp_path, fake_parse):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)

    local_parts.parse_pdf_in_parts(pdf, tmp_path / "out", pages_per_part=64)

    merged = tmp_path / "out" / "book"
    rows = json.loads((merged / "book_content_list.json").read_text())
    # Part 1 covers pages 1-64, part 2 covers 65-130: the second part's
    # page_idx values must be rebased to absolute source pages.
    assert [row["page_idx"] for row in rows if row["type"] == "text"] == [
        *range(0, 64),
        *range(64, 130),
    ]


def test_merged_images_get_unique_names(tmp_path, fake_parse):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)

    local_parts.parse_pdf_in_parts(pdf, tmp_path / "out", pages_per_part=64)

    merged = tmp_path / "out" / "book"
    images = sorted(path.name for path in (merged / "images").iterdir())
    assert images == ["part01_a.jpg", "part02_a.jpg", "part03_a.jpg"]
    markdown = (merged / "book.md").read_text()
    assert "images/part01_a.jpg" in markdown
    assert "images/part02_a.jpg" in markdown
    assert "images/part03_a.jpg" in markdown
    assert "images/a.jpg" not in markdown
    # Every image referenced by the content list exists on disk.
    rows = json.loads((merged / "book_content_list.json").read_text())
    assert all((merged / row["img_path"]).is_file() for row in rows if "img_path" in row)


def test_part_failure_reports_the_failing_range(tmp_path, monkeypatch):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)

    def failing(source_path, output_base_dir, **_kwargs):
        src = Path(source_path)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        if src.stem.endswith("part02"):
            return LocalParseResult.failure(LocalParseReason.NONZERO_EXIT, "exit code 1")
        _write_part_artifacts(Path(output_base_dir), src.stem, pages=1, images={})
        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", failing)

    result = local_parts.parse_pdf_in_parts(pdf, tmp_path / "out", pages_per_part=64)

    assert not result.ok
    assert result.reason == LocalParseReason.NONZERO_EXIT
    # The message must name the page range so the failure is actionable.
    assert "part 2/3" in result.detail
    assert "pages 65-128" in result.detail


def test_failed_part_is_retried_on_the_cpu(tmp_path, monkeypatch):
    """The accelerated backend can exhaust accelerator memory on pages with
    dense vector artwork. CPU inference needs no accelerator memory, so the
    part is retried there instead of failing the whole document."""
    pdf = _make_pdf(tmp_path / "book.pdf", 130)
    devices: list[str | None] = []

    def flaky(source_path, output_base_dir, *, extra_env=None, **_kwargs):
        src = Path(source_path)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        device = (extra_env or {}).get("MINERU_DEVICE_MODE")
        devices.append(device)
        if src.stem.endswith("part02") and device != "cpu":
            return LocalParseResult.failure(LocalParseReason.NONZERO_EXIT, "exit code 1")
        _write_part_artifacts(Path(output_base_dir), src.stem, pages=1, images={})
        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", flaky)

    result = local_parts.parse_pdf_in_parts(
        pdf, tmp_path / "out", pages_per_part=64, extra_env={"MINERU_MODEL_SOURCE": "modelscope"}
    )

    assert result.ok
    # Part 2 ran twice: once on the default device, then on the CPU.
    assert devices.count("cpu") == 1
    assert len(devices) == 4  # 3 parts, one of them retried


def test_cpu_retry_is_skipped_when_the_device_is_already_cpu(tmp_path, monkeypatch):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)
    devices: list[str | None] = []

    def failing(source_path, output_base_dir, *, extra_env=None, **_kwargs):
        devices.append((extra_env or {}).get("MINERU_DEVICE_MODE"))
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.failure(LocalParseReason.NONZERO_EXIT, "exit code 1")

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", failing)

    result = local_parts.parse_pdf_in_parts(
        pdf,
        tmp_path / "out",
        pages_per_part=64,
        extra_env={"MINERU_DEVICE_MODE": "cpu"},
    )

    assert not result.ok
    # No pointless second attempt: the device is already the CPU.
    assert devices == ["cpu"]


def test_cpu_retry_does_not_apply_to_a_cancelled_run(tmp_path, monkeypatch):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)
    attempts: list[str] = []

    def cancelled(source_path, output_base_dir, *, extra_env=None, **_kwargs):
        attempts.append((extra_env or {}).get("MINERU_DEVICE_MODE"))
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.failure(LocalParseReason.CANCELLED, "cancelled")

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", cancelled)

    result = local_parts.parse_pdf_in_parts(
        pdf, tmp_path / "out", pages_per_part=64, extra_env={"MINERU_MODEL_SOURCE": "modelscope"}
    )

    assert not result.ok
    assert result.reason == LocalParseReason.CANCELLED
    assert attempts == [None]


def test_cpu_retry_ignores_the_partial_output_of_the_failed_attempt(tmp_path, monkeypatch):
    """A failed attempt keeps its working directory for diagnosis; the retry's
    own artifacts are the ones that must reach the merged document."""
    pdf = _make_pdf(tmp_path / "book.pdf", 130)

    def flaky(source_path, output_base_dir, *, extra_env=None, **_kwargs):
        src = Path(source_path)
        base = Path(output_base_dir)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        if (extra_env or {}).get("MINERU_DEVICE_MODE") == "cpu":
            _write_part_artifacts(base, src.stem, pages=1, images={})
            return LocalParseResult.success()
        # The failed attempt leaves a partial markdown behind.
        attempt = base / ".mineru-attempt-deadbeef"
        (attempt / src.stem).mkdir(parents=True)
        (attempt / src.stem / f"{src.stem}.md").write_text("# partial", encoding="utf-8")
        return LocalParseResult.failure(LocalParseReason.NONZERO_EXIT, "exit code 1")

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", flaky)

    result = local_parts.parse_pdf_in_parts(
        pdf, tmp_path / "out", pages_per_part=64, extra_env={"MINERU_MODEL_SOURCE": "modelscope"}
    )

    assert result.ok
    markdown = (tmp_path / "out" / "book" / "book.md").read_text(encoding="utf-8")
    assert "# partial" not in markdown
    assert "book_part02" in markdown


def test_completed_part_is_restored_from_its_checkpoint(tmp_path, monkeypatch):
    """An interrupted run must not repeat the page ranges it already parsed."""
    pdf = _make_pdf(tmp_path / "book.pdf", 130)
    job = tmp_path / "job"
    calls: list[str] = []

    def fake(source_path, output_base_dir, **_kwargs):
        src = Path(source_path)
        calls.append(src.name)
        _write_part_artifacts(Path(output_base_dir), src.stem, pages=1, images={"a.jpg": b"img"})
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", fake)

    first = local_parts.parse_pdf_in_parts(
        pdf, tmp_path / "out1", pages_per_part=64, checkpoint_job=job
    )
    assert first.ok
    assert len(calls) == 3

    calls.clear()
    second = local_parts.parse_pdf_in_parts(
        pdf, tmp_path / "out2", pages_per_part=64, checkpoint_job=job
    )

    assert second.ok
    # Every range came from its checkpoint, so the CLI was not invoked again.
    assert calls == []
    first_md = (tmp_path / "out1" / "book" / "book.md").read_text(encoding="utf-8")
    second_md = (tmp_path / "out2" / "book" / "book.md").read_text(encoding="utf-8")
    assert first_md == second_md
    rows = json.loads((tmp_path / "out2" / "book" / "book_content_list.json").read_text())
    # Each part wrote one text row; the restored run still rebases them onto
    # the absolute source pages.
    assert [row["page_idx"] for row in rows if row["type"] == "text"] == [0, 64, 128]
    images = sorted(path.name for path in (tmp_path / "out2" / "book" / "images").iterdir())
    assert images == ["part01_a.jpg", "part02_a.jpg", "part03_a.jpg"]


def test_unreadable_pdf_falls_back_to_a_single_parse(tmp_path, monkeypatch):
    broken = tmp_path / "broken.pdf"
    broken.write_bytes(b"%PDF-1.4")
    calls: list[str] = []

    def fake(source_path, output_base_dir, **_kwargs):
        calls.append(Path(source_path).name)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", fake)

    result = local_parts.parse_pdf_in_parts(broken, tmp_path / "out")

    assert result.ok
    assert calls == ["broken.pdf"]


def test_page_count_failure_does_not_claim_a_slice(tmp_path, monkeypatch):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)
    monkeypatch.setattr(local_parts, "pdf_page_count", lambda path: None)
    calls: list[str] = []

    def fake(source_path, output_base_dir, **_kwargs):
        calls.append(Path(source_path).name)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", fake)

    local_parts.parse_pdf_in_parts(pdf, tmp_path / "out")

    assert calls == ["book.pdf"]


def test_part_without_markdown_is_an_error(tmp_path, monkeypatch):
    pdf = _make_pdf(tmp_path / "book.pdf", 130)

    def fake(source_path, output_base_dir, **_kwargs):
        Path(output_base_dir).mkdir(parents=True, exist_ok=True)
        from deeptutor.services.parsing.engines.mineru.local import LocalParseResult

        return LocalParseResult.success()

    monkeypatch.setattr(local_parts, "parse_document_with_mineru_result", fake)

    with pytest.raises(MinerUError, match="no markdown"):
        local_parts.parse_pdf_in_parts(pdf, tmp_path / "out", pages_per_part=64)
