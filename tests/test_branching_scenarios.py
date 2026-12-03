from desktop_client.scenario_core import DIMENSIONS, evaluate_path, load_scenarios


def terminal_paths(scenario, options=()):
    result = evaluate_path(scenario, list(options), require_complete=False)
    if result["complete"]:
        yield options, result
        return
    node = scenario["nodes"][result["current_node"]]
    for choice in node["choices"]:
        yield from terminal_paths(scenario, (*options, choice["id"]))


def test_each_scenario_branches_and_has_distinct_risk_outcomes():
    scenarios = load_scenarios()
    assert len(scenarios) == 5
    for scenario in scenarios.values():
        first = scenario["nodes"][scenario["start"]]
        assert len({choice["next"] for choice in first["choices"]}) == len(first["choices"])

        outcomes = list(terminal_paths(scenario))
        assert len(outcomes) >= 3
        assert len({result["risk"] for _, result in outcomes}) > 1
        assert len({result["score"] for _, result in outcomes}) > 1
        for path, result in outcomes:
            assert result == evaluate_path(scenario, list(path))
            assert len(result["history"]) == len(path)
            assert set(result["dimensions"]) == set(DIMENSIONS)
            assert all(0 <= value <= 100 for value in result["dimensions"].values())
            assert all(step["outcome"] and step["lesson"] for step in result["history"])


def test_replay_rejects_unavailable_choices_and_unfinished_paths():
    scenario = load_scenarios()["canh-giac-lua-dao"]
    for choices in (["not-a-choice"], ["kiem-tra-don", "nhap-thong-tin"], ["kiem-tra-don"]):
        try:
            evaluate_path(scenario, choices)
        except ValueError:
            continue
        raise AssertionError(f"Accepted an invalid path: {choices}")
