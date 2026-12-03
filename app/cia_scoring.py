"""CIA Triad (Confidentiality, Integrity, Availability) & Security Hygiene scoring engine."""

from __future__ import annotations

from collections.abc import Iterable

DIMENSIONS = ("confidentiality", "integrity", "availability", "hygiene")

DIMENSION_LABELS = {
    "confidentiality": "Bảo mật (C)",
    "integrity": "Toàn vẹn (I)",
    "availability": "Sẵn sàng (A)",
    "hygiene": "Vệ sinh an toàn số",
}

# Base pillar emphasis per campaign: (confidentiality, integrity, availability, hygiene)
CAMPAIGN_WEIGHTS: dict[str, tuple[float, float, float, float]] = {
    "canh-giac-lua-dao": (1.35, 0.85, 0.55, 1.25),
    "tai-khoan-xac-thuc": (1.30, 0.90, 0.65, 1.15),
    "thiet-bi-mang": (0.95, 1.30, 0.75, 1.00),
    "du-lieu-rieng-tu": (1.35, 0.70, 0.90, 1.05),
    "lam-viec-an-toan": (0.90, 0.95, 1.05, 1.10),
}

HIGH_RISK_KEYWORDS = (
    "nhập mật khẩu", "mã otp", "đọc số", "chuyển khoản ngay", "cài đặt", ".apk",
    "cấp quyền", "tắt phần mềm diệt", "bấm ngay", "gửi mật khẩu", "công khai",
    "trả tiền chuộc", "xóa nhật ký", "giấu", "dùng chung mật khẩu",
)
MILD_RISK_KEYWORDS = (
    "hỏi lại", "để sau", "tạm thời", "chờ", "xóa email", "bỏ qua thông báo",
    "nhắn tin hỏi", "hỏi đồng nghiệp",
)

CONFIDENTIALITY_KEYWORDS = (
    "mật khẩu", "otp", "cccd", "tài khoản", "đăng nhập", "riêng tư", "bí mật",
    "rò rỉ", "công khai", "ai ", "chatgpt", "khách hàng", "dữ liệu cá nhân", "nghe lén",
)
INTEGRITY_KEYWORDS = (
    "apk", "mã độc", "virus", "usb", "cài", "chỉnh sửa", "giả mạo", "cập nhật",
    "vá lỗi", "phần mềm", "tệp đính kèm", ".exe", "macro", "chữ ký",
)
AVAILABILITY_KEYWORDS = (
    "khóa tài khoản", "sao lưu", "backup", "ransomware", "tống tiền", "mã hóa",
    "gián đoạn", "mất dữ liệu", "sập", "khôi phục", "ngắt mạng", "sự cố",
)
HYGIENE_KEYWORDS = (
    "chuyển tiếp", "báo cáo", "khóa màn hình", "wi-fi", "wifi", "kiểm tra",
    "xác minh", "thói quen", "quy trình", "mượn", "ghi chú dán", "2fa", "mfa",
)


def zero_costs() -> dict[str, int]:
    return dict.fromkeys(DIMENSIONS, 0)


def normalise_costs(raw: dict | None) -> dict[str, int] | None:
    if not isinstance(raw, dict):
        return None
    if not all(key in raw for key in DIMENSIONS):
        return None
    try:
        return {key: max(0, min(100, int(raw[key]))) for key in DIMENSIONS}
    except (TypeError, ValueError):
        return None


def infer_default_risk_points(choice_text: str, is_correct: bool, order_no: int = 1) -> int:
    if is_correct:
        return 0
    lowered = (choice_text or "").casefold()
    if any(kw in lowered for kw in HIGH_RISK_KEYWORDS):
        return 85
    if any(kw in lowered for kw in MILD_RISK_KEYWORDS):
        return 35
    fallback_tiers = (55, 70, 45, 80)
    return fallback_tiers[(max(1, order_no) - 1) % len(fallback_tiers)]


def infer_default_consequence(
    campaign_code: str, choice_text: str, is_correct: bool, risk_points: int,
) -> str:
    if is_correct:
        return "Hành động đúng chuẩn an toàn thông tin, giữ vững các trụ cột CIA và thói quen bảo mật."
    if risk_points >= 75:
        return "Quyết định này tạo lỗ hổng nghiêm trọng, dễ dẫn đến lộ thông tin nhạy cảm hoặc mất quyền kiểm soát."
    if risk_points >= 45:
        return "Hành động tiềm ẩn rủi ro bảo mật và làm suy giảm hàng rào phòng vệ an toàn thông tin."
    return "Cách xử lý chưa triệt để, làm giảm điểm vệ sinh an toàn số (Security Hygiene) và còn kẽ hở rủi ro."


def compute_dimension_costs(
    campaign_code: str,
    prompt: str,
    context: str,
    choice_text: str,
    is_correct: bool,
    risk_points: int,
    explicit_costs: dict | None = None,
) -> dict[str, int]:
    if is_correct or risk_points <= 0:
        return zero_costs()
    valid_explicit = normalise_costs(explicit_costs)
    if valid_explicit is not None and any(valid_explicit.values()):
        return valid_explicit

    wc, wi, wa, wh = CAMPAIGN_WEIGHTS.get(campaign_code, (1.1, 0.95, 0.85, 1.1))
    combined = f"{prompt or ''} {context or ''} {choice_text or ''}".casefold()

    if any(kw in combined for kw in CONFIDENTIALITY_KEYWORDS):
        wc += 0.35
    if any(kw in combined for kw in INTEGRITY_KEYWORDS):
        wi += 0.35
    if any(kw in combined for kw in AVAILABILITY_KEYWORDS):
        wa += 0.40
    if any(kw in combined for kw in HYGIENE_KEYWORDS):
        wh += 0.25

    mean_weight = (wc + wi + wa + wh) / 4.0
    # Calibrate per-step average loss (~6 pts for risk=25, ~13 pts for risk=55, ~23 pts for risk=100)
    base_loss = max(4.0, risk_points * 0.23)
    raw_weights = {
        "confidentiality": wc / mean_weight,
        "integrity": wi / mean_weight,
        "availability": wa / mean_weight,
        "hygiene": wh / mean_weight,
    }
    return {
        key: max(1, min(45, round(base_loss * factor)))
        for key, factor in raw_weights.items()
    }


def resolve_answer_telemetry(
    campaign_code: str,
    prompt: str,
    context: str,
    choice_text: str,
    is_correct: bool,
    order_no: int = 1,
    risk_points: int | None = None,
    consequence: str | None = None,
    dimension_costs: dict | None = None,
) -> dict:
    effective_risk = 0 if is_correct else (
        int(risk_points) if risk_points is not None else infer_default_risk_points(choice_text, is_correct, order_no)
    )
    effective_consequence = (consequence or "").strip() or infer_default_consequence(
        campaign_code, choice_text, is_correct, effective_risk,
    )
    costs = compute_dimension_costs(
        campaign_code=campaign_code,
        prompt=prompt,
        context=context,
        choice_text=choice_text,
        is_correct=is_correct,
        risk_points=effective_risk,
        explicit_costs=dimension_costs,
    )
    return {
        "risk_points": effective_risk,
        "consequence": effective_consequence,
        "dimension_costs": costs,
    }


def evaluate_risk_posture(risk_total: int, dimensions: dict[str, int]) -> dict[str, str]:
    """Evaluate risk directly from accumulated risk_points and CIA pillar drops (not % correct)."""
    cia_min = min(dimensions["confidentiality"], dimensions["integrity"], dimensions["availability"])
    if risk_total == 0 and cia_min >= 95:
        return {"level": "Rất thấp", "tone": "excellent", "detail": "Không phát sinh điểm rủi ro trong toàn bộ lộ trình."}
    if risk_total <= 45 and cia_min >= 80:
        return {"level": "Thấp", "tone": "good", "detail": f"Tích lũy {risk_total} điểm rủi ro nhỏ, trụ cột CIA vẫn an toàn."}
    if risk_total <= 120 and cia_min >= 55:
        return {"level": "Trung bình", "tone": "warn", "detail": f"Tích lũy {risk_total} điểm rủi ro; cần củng cố khâu xác minh."}
    return {"level": "Cao", "tone": "danger", "detail": f"Tích lũy {risk_total} điểm rủi ro, trụ cột bảo vệ suy giảm mạnh."}


def evaluate_hygiene_posture(hygiene_score: int) -> dict[str, str]:
    """Evaluate Security Hygiene directly from the hygiene dimension (0..100)."""
    if hygiene_score >= 90:
        return {"level": "Chuẩn mực", "tone": "excellent", "detail": "Thói quen kiểm chứng, báo cáo và phòng vệ số rất vững vàng."}
    if hygiene_score >= 75:
        return {"level": "Tốt", "tone": "good", "detail": "Thói quen an toàn tốt, chỉ còn vài sơ suất nhỏ trong quy trình."}
    if hygiene_score >= 55:
        return {"level": "Cần củng cố", "tone": "warn", "detail": "Còn phản xạ vội vàng trước liên kết, thiết bị hoặc yêu cầu lạ."}
    return {"level": "Yếu / Dễ tổn thương", "tone": "danger", "detail": "Cần rèn lại thói quen xác thực đa kênh và vệ sinh thiết bị."}


def evaluate_attempt_cia(step_impacts: Iterable[tuple[int, dict[str, int]]]) -> dict:
    """Calculate CIA + Security Hygiene scores and Composite Score from step impacts."""
    dimensions = dict.fromkeys(DIMENSIONS, 100)
    risk_total = 0
    for step_risk, step_costs in step_impacts:
        risk_total += max(0, int(step_risk or 0))
        normalised = normalise_costs(step_costs) or zero_costs()
        for key in DIMENSIONS:
            dimensions[key] = max(0, dimensions[key] - normalised[key])

    cia_score = round(
        (dimensions["confidentiality"] + dimensions["integrity"] + dimensions["availability"]) / 3
    )
    hygiene_score = dimensions["hygiene"]
    composite_score = round(sum(dimensions.values()) / len(DIMENSIONS))
    risk_posture = evaluate_risk_posture(risk_total, dimensions)
    hygiene_posture = evaluate_hygiene_posture(hygiene_score)

    return {
        "score": composite_score,
        "cia_score": cia_score,
        "hygiene_score": hygiene_score,
        "risk_score": risk_total,
        "dimensions": dimensions,
        "risk_posture": risk_posture,
        "hygiene_posture": hygiene_posture,
    }
