import json
from pathlib import Path


def test_seed_quizzes_are_diverse_and_complete():
    path = Path(__file__).resolve().parents[1] / "app" / "data" / "seed_quizzes.json"
    quizzes = json.loads(path.read_text(encoding="utf-8"))
    assert len(quizzes) == 5
    assert sum(len(quiz["questions"]) for quiz in quizzes) == 50
    for quiz in quizzes:
        assert len(quiz["questions"]) == 10
        for question in quiz["questions"]:
            assert len(question["choices"]) == 4
            assert 0 <= question["correct_index"] <= 3
            assert len(set(question["choices"])) == 4
            assert question["explanation"].strip()
