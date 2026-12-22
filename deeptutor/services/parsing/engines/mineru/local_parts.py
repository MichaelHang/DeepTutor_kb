"""Parse an oversized PDF with the local MinerU CLI, one page range per process.

The local CLI keeps the whole document's rendered pages and model state alive
in a single process. On a multi-thousand-page manual that state grows until
the machine runs out of memory: on Apple Silicon the MPS allocation climbs past
10 GB and the CLI's server dies, which the client observes as an empty
``httpx.ReadError`` (the exception's ``str()`` is empty, so MinerU's own error
message is a blank line).

Parsing page ranges in separate processes keeps that state bounded, and
merging the per-part artifacts restores one document — so the knowledge base
still lists a single file and page numbers stay absolute.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
import logging
import os
from pathlib import Path
import shutil
import tempfile
import zipfile

from .checkpoints import SliceCheckpoint
from .config import MinerUError
from .local import LocalParseReason, LocalParseResult, parse_document_with_mineru_result
from .slicing import (
    PdfPart,
    merge_part_artifacts,
    pack_part_artifacts,
    pdf_page_count,
    split_pdf,
    unpack_part_artifacts,
    visible_markdown_files,
    write_merged_artifacts,
)

logger = logging.getLogger(__name__)

#: Pages per local CLI invocation. Small enough that the per-process state
#: stays within a comfortable memory budget on Apple Silicon (a 200-page
#: range already reached 8 GB RSS and crashed), large enough that the fixed
#: per-process cost (model load, page-render pool) stays amortized.
LOCAL_PAGES_PER_PART = 64

#: Failures that a CPU retry can plausibly fix. The accelerated backend dies
#: with a non-zero exit when it exhausts accelerator memory, so the crash-like
#: reasons qualify; a missing CLI, a cancelled run, an exceeded deadline or a
#: wedged teardown would repeat identically on the CPU.
_CPU_RETRYABLE_REASONS = frozenset(
    {
        LocalParseReason.NONZERO_EXIT,
        LocalParseReason.EXCEPTION,
        LocalParseReason.NO_ARTIFACTS,
    }
)


def parse_pdf_in_parts(
    source_path: str | Path,
    output_base: str | Path,
    *,
    cli_command: str | None = None,
    extra_env: dict[str, str] | None = None,
    cli_options: Sequence[str] = (),
    on_output: Callable[[str], None] | None = None,
    pages_per_part: int = LOCAL_PAGES_PER_PART,
    parse_one: Callable[..., LocalParseResult] | None = None,
    checkpoint_job: Path | None = None,
) -> LocalParseResult:
    """Parse a PDF in page-range parts and merge the results into one document.

    The merged working dir has the same shape as a single-file parse (one
    ``*.md`` + ``*_content_list.json`` + ``images/``), with ``page_idx``
    rewritten to absolute source page numbers.

    ``parse_one`` runs a single file through the CLI; it is injectable so the
    caller keeps control of which implementation performs the parse.

    ``checkpoint_job`` enables per-range resume: a range that was parsed
    before is restored from its archive instead of being parsed again, so an
    interrupted run of a multi-thousand-page manual continues where it
    stopped instead of starting over.
    """
    run_one = parse_one or parse_document_with_mineru_result
    source_file = Path(source_path).resolve()
    base_dir = Path(output_base)
    base_dir.mkdir(parents=True, exist_ok=True)
    source_name = source_file.stem
    output_dir = base_dir / source_name

    page_count = pdf_page_count(source_file)
    if page_count is None:
        logger.warning(
            "Could not count pages of %s; parsing it as a single document", source_file.name
        )
        return _parse_single(
            source_file,
            base_dir,
            cli_command=cli_command,
            extra_env=extra_env,
            cli_options=cli_options,
            on_output=on_output,
            run_one=run_one,
        )

    if page_count <= max(1, pages_per_part):
        return _parse_single(
            source_file,
            base_dir,
            cli_command=cli_command,
            extra_env=extra_env,
            cli_options=cli_options,
            on_output=on_output,
            run_one=run_one,
        )

    def report(message: str) -> None:
        if on_output is None:
            return
        try:
            on_output(message)
        except Exception:
            logger.debug("on_output callback failed", exc_info=True)

    report(
        f"MinerU local: {source_file.name} has {page_count} pages; parsing it in "
        f"page ranges of at most {pages_per_part} pages to bound memory usage"
    )

    markdown_chunks: list[str] = []
    content_items: list = []
    has_content_list = False

    with tempfile.TemporaryDirectory(prefix="mineru-local-slices-") as tmp:
        work_dir = Path(tmp)
        parts = split_pdf(source_file, max(1, pages_per_part), work_dir)
        for index, part in enumerate(parts, start=1):
            part_base = work_dir / f"part{index:02d}"
            checkpoint = (
                SliceCheckpoint(checkpoint_job, part.start, part.end) if checkpoint_job else None
            )
            restored = checkpoint.load() if checkpoint is not None else None
            if restored is not None:
                report(
                    f"MinerU local: reusing completed part {index}/{len(parts)} "
                    f"(pages {part.start + 1}-{part.end})"
                )
                unpack_part_artifacts(restored, part_base / part.path.stem)
            else:
                report(
                    f"MinerU local: parsing part {index}/{len(parts)} "
                    f"(pages {part.start + 1}-{part.end})"
                )
                part_result = run_one(
                    str(part.path),
                    str(part_base),
                    on_output=report,
                    cli_command=cli_command,
                    extra_env=extra_env,
                    cli_options=cli_options,
                )
                if not part_result.ok:
                    # The accelerated backend can still run out of memory on pages
                    # with dense vector artwork (the CLI's server dies and the
                    # client sees an empty httpx.ReadError). CPU inference needs no
                    # accelerator memory, so one retry on the CPU finishes the
                    # document instead of failing it.
                    retry = _retry_part_on_cpu(
                        part,
                        failure=part_result,
                        index=index,
                        total=len(parts),
                        work_dir=work_dir,
                        run_one=run_one,
                        cli_command=cli_command,
                        extra_env=extra_env,
                        cli_options=cli_options,
                        report=report,
                    )
                    if retry is None or not retry.ok:
                        detail = retry.detail if retry is not None else part_result.detail
                        return LocalParseResult.failure(
                            (retry.reason if retry is not None else part_result.reason)
                            or LocalParseReason.EXCEPTION,
                            f"part {index}/{len(parts)} (pages {part.start + 1}-{part.end}) failed: "
                            f"{detail}",
                        )
                    part_result = retry
            report(f"MinerU local: merging part {index}/{len(parts)}")
            part_dir = _locate_part_output(part_base, part.path)
            if checkpoint is not None and restored is None:
                _save_part_checkpoint(checkpoint, part_dir, index=index)
            merge_part_artifacts(
                part_dir,
                output_dir,
                markdown_chunks=markdown_chunks,
                content_items=content_items,
                part_index=index,
                page_offset=part.start,
                page_count=part.end - part.start,
            )
            has_content_list = True

    write_merged_artifacts(
        output_dir,
        source_name,
        markdown_chunks=markdown_chunks,
        content_items=content_items,
        has_content_list=has_content_list,
    )
    logger.info(
        "MinerU local parse complete (%d parts): %s → %s", len(parts), source_file.name, output_dir
    )
    return LocalParseResult.success()


def _parse_single(
    source_file: Path,
    base_dir: Path,
    *,
    cli_command: str | None,
    extra_env: dict[str, str] | None,
    cli_options: Sequence[str],
    on_output: Callable[[str], None] | None,
    run_one: Callable[..., LocalParseResult],
) -> LocalParseResult:
    return run_one(
        str(source_file),
        str(base_dir),
        on_output=on_output,
        cli_command=cli_command,
        extra_env=extra_env,
        cli_options=cli_options,
    )


def _retry_part_on_cpu(
    part: PdfPart,
    *,
    failure: LocalParseResult,
    index: int,
    total: int,
    work_dir: Path,
    run_one: Callable[..., LocalParseResult],
    cli_command: str | None,
    extra_env: dict[str, str] | None,
    cli_options: Sequence[str],
    report: Callable[[str], None],
) -> LocalParseResult | None:
    """Re-run one part with CPU inference; ``None`` when the retry does not apply.

    Only a runtime failure of the accelerated backend is retried: a missing
    CLI, a cancelled run or an exceeded deadline would fail the same way on
    the CPU, so retrying them just doubles the wait.
    """
    if failure.reason not in _CPU_RETRYABLE_REASONS:
        return None
    # A pinned device (explicit override or the operator's own environment)
    # is a decision, not an accident: do not silently switch it.
    device = (extra_env or {}).get("MINERU_DEVICE_MODE") or os.environ.get("MINERU_DEVICE_MODE", "")
    if device:
        return None
    report(
        f"MinerU local: part {index}/{total} (pages {part.start + 1}-{part.end}) failed; "
        "retrying it on the CPU"
    )
    part_base = work_dir / f"part{index:02d}"
    _clear_failed_attempts(part_base)
    cpu_env = {**(extra_env or {}), "MINERU_DEVICE_MODE": "cpu"}
    return run_one(
        str(part.path),
        str(part_base),
        on_output=report,
        cli_command=cli_command,
        extra_env=cpu_env,
        cli_options=cli_options,
    )


def _save_part_checkpoint(checkpoint: SliceCheckpoint, part_dir: Path, *, index: int) -> None:
    """Archive one parsed range so an interrupted run can resume with it."""
    try:
        checkpoint.save(pack_part_artifacts(part_dir))
    except (OSError, MinerUError, zipfile.BadZipFile) as exc:
        logger.warning("Could not save the checkpoint of part %d: %s", index, exc)


def _clear_failed_attempts(part_base: Path) -> None:
    """Drop the attempt directories a failed run kept for diagnosis.

    The retry writes into the same part directory; a leftover attempt holds a
    partial markdown, which would otherwise be picked up instead of the
    retry's published artifacts.
    """
    if not part_base.is_dir():
        return
    for attempt in part_base.glob(".mineru-attempt-*"):
        if attempt.is_dir():
            shutil.rmtree(attempt, ignore_errors=True)


def _locate_part_output(part_base: Path, part_path: Path) -> Path:
    """Find the directory holding one part's markdown + content list."""
    candidates = [part_base / part_path.stem, part_base]
    for candidate in candidates:
        if candidate.is_dir() and visible_markdown_files(candidate):
            return candidate
    raise MinerUError(f"MinerU part {part_path.name} produced no markdown output")


__all__ = ["LOCAL_PAGES_PER_PART", "parse_pdf_in_parts"]
