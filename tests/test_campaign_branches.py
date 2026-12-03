from unittest import TestCase

from app.quiz_branching import next_branch, validate_branch_path


def test_safe_and_risky_choices_visit_different_existing_questions():
    positions = (11, 12, 13, 14)
    assert next_branch(positions, 11, True) == (13, "advance")
    assert next_branch(positions, 11, False) == (12, "reinforce")
    assert next_branch(positions, 14, False) == (None, "finish")


def test_saved_branch_must_follow_the_choices_and_finish():
    positions = (11, 12, 13, 14)
    validate_branch_path(positions, [(11, True), (13, False), (14, True)])
    validate_branch_path(positions, [(11, False), (12, True), (14, True)])
    check = TestCase()
    with check.assertRaises(ValueError):
        validate_branch_path(positions, [(11, True), (12, True), (14, False)])
    with check.assertRaises(ValueError):
        validate_branch_path(positions, [(11, True), (13, True)])
