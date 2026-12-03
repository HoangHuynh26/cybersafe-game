from collections.abc import Iterable, Sequence
from typing import Literal


BranchKind = Literal["advance", "reinforce", "finish"]


def next_branch(
    question_ids: Sequence[int],
    question_id: int,
    is_safe: bool,
) -> tuple[int | None, BranchKind]:
    """Follow a choice through the ordered questions of the same quiz."""
    position = question_ids.index(question_id)
    last_position = len(question_ids) - 1
    if position == last_position:
        return None, "finish"

    step = 2 if is_safe else 1
    target = min(position + step, last_position)
    return question_ids[target], "advance" if is_safe else "reinforce"


def validate_branch_path(
    question_ids: Sequence[int],
    selections: Iterable[tuple[int, bool]],
) -> None:
    """Reject a path that deviates from the graph or stops before its final node."""
    expected = question_ids[0] if question_ids else None
    for question_id, is_safe in selections:
        if expected is None or question_id != expected:
            raise ValueError("Lượt làm bài không đi đúng nhánh của bộ đề.")
        expected, _ = next_branch(question_ids, question_id, is_safe)

    if expected is not None:
        raise ValueError("Bạn chưa đi hết nhánh của bộ đề.")
