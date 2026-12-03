"""Shared rules for the CyberSafe Chibi branching campaigns."""

import json
from collections.abc import Sequence
from pathlib import Path


DIMENSIONS = ("confidentiality", "integrity", "availability", "hygiene")
MAX_CHOICES = 20


def load_scenarios() -> dict[str, dict]:
    """Load the same campaign definitions in the game and in FastAPI."""
    data_path = Path(__file__).with_name("scenarios.json")
    definitions = json.loads(data_path.read_text(encoding="utf-8"))["scenarios"]
    scenarios = {scenario["code"]: scenario for scenario in definitions}
    if len(scenarios) != len(definitions):
        raise ValueError("Mã chiến dịch bị trùng trong dữ liệu.")
    return scenarios


def evaluate_path(
    scenario: dict, choices: Sequence[str], require_complete: bool = True
) -> dict:
    """Replay choices in order and calculate the score from the authored path."""
    if not isinstance(choices, Sequence) or isinstance(choices, (str, bytes)) or len(choices) > MAX_CHOICES:
        raise ValueError("Danh sách lựa chọn không hợp lệ hoặc quá dài.")

    nodes = scenario["nodes"]
    current_node = scenario["start"]
    dimensions = dict.fromkeys(DIMENSIONS, 100)
    history = []
    risk = 0

    for choice_id in choices:
        if current_node is None:
            raise ValueError("Có lựa chọn được gửi sau khi tình huống đã kết thúc.")
        node = nodes[current_node]
        choice = next((item for item in node["choices"] if item["id"] == choice_id), None)
        if choice is None:
            raise ValueError("Lựa chọn không thuộc màn hiện tại của tình huống.")

        costs = {key: choice["costs"][key] for key in DIMENSIONS}
        for key, deduction in costs.items():
            dimensions[key] = max(0, dimensions[key] - deduction)
        risk += choice["risk"]
        history.append({
            "node_id": current_node,
            "node_title": node["title"],
            "choice_id": choice_id,
            "choice_label": choice["label"],
            "outcome": choice["outcome"],
            "lesson": choice["lesson"],
            "risk": choice["risk"],
            "costs": costs,
        })
        current_node = choice["next"]

    complete = current_node is None
    if require_complete and not complete:
        raise ValueError("Cần hoàn thành tình huống trước khi lưu kết quả.")

    return {
        "complete": complete,
        "current_node": current_node,
        "score": round(sum(dimensions.values()) / len(DIMENSIONS)),
        "risk": risk,
        "dimensions": dimensions,
        "history": history,
    }
