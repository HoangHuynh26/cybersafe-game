from app.cia_scoring import DIMENSIONS, evaluate_attempt_cia, resolve_answer_telemetry


def test_safe_choices_preserve_full_cia_and_hygiene():
    step = resolve_answer_telemetry(
        campaign_code="canh-giac-lua-dao",
        prompt="Email khóa tài khoản ngân hàng",
        context="Yêu cầu nhập mật khẩu và OTP",
        choice_text="Tự mở ứng dụng chính thức để kiểm tra",
        is_correct=True,
        risk_points=0,
    )
    assert step["risk_points"] == 0
    assert step["dimension_costs"] == dict.fromkeys(DIMENSIONS, 0)

    summary = evaluate_attempt_cia([(step["risk_points"], step["dimension_costs"])] * 6)
    assert summary["score"] == 100
    assert summary["cia_score"] == 100
    assert summary["hygiene_score"] == 100
    assert summary["risk_score"] == 0
    assert summary["risk_posture"]["level"] == "Rất thấp"
    assert summary["hygiene_posture"]["level"] == "Chuẩn mực"


def test_cia_score_reflects_severity_not_merely_percent_correct():
    safe = resolve_answer_telemetry(
        campaign_code="canh-giac-lua-dao",
        prompt="Kiểm tra đường dẫn",
        context="",
        choice_text="Báo cáo cho bộ phận IT",
        is_correct=True,
        risk_points=0,
    )
    mild_slip = resolve_answer_telemetry(
        campaign_code="canh-giac-lua-dao",
        prompt="Email lạ",
        context="",
        choice_text="Trả lời lại email để hỏi xác nhận",
        is_correct=False,
        risk_points=25,
    )
    severe_breach = resolve_answer_telemetry(
        campaign_code="canh-giac-lua-dao",
        prompt="Email giả mạo ngân hàng",
        context="",
        choice_text="Bấm link và nhập mật khẩu cùng mã OTP",
        is_correct=False,
        risk_points=100,
    )

    # Both runs have identical 5/6 (83.3%) correct ratio, but different CIA & Hygiene outcomes!
    mild_run = evaluate_attempt_cia(
        [(safe["risk_points"], safe["dimension_costs"])] * 5
        + [(mild_slip["risk_points"], mild_slip["dimension_costs"])]
    )
    severe_run = evaluate_attempt_cia(
        [(safe["risk_points"], safe["dimension_costs"])] * 5
        + [(severe_breach["risk_points"], severe_breach["dimension_costs"])]
    )

    assert mild_run["score"] > severe_run["score"]
    assert mild_run["dimensions"]["confidentiality"] > severe_run["dimensions"]["confidentiality"]
    assert mild_run["hygiene_score"] > severe_run["hygiene_score"]
    assert severe_run["risk_score"] == 100
