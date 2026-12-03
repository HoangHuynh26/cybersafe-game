from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_ai_generation_is_removed_from_project():
    main = (ROOT / "app" / "main.py").read_text(encoding="utf-8")
    schemas = (ROOT / "app" / "schemas.py").read_text(encoding="utf-8")
    js = (ROOT / "app" / "static" / "app.js").read_text(encoding="utf-8")
    env_example = (ROOT / ".env.example").read_text(encoding="utf-8")
    requirements = (ROOT / "requirements.txt").read_text(encoding="utf-8")

    assert "/api/ai/generate" not in main
    assert "AIRequest" not in schemas
    assert "generateAI" not in js
    assert "AI_API_KEY" not in env_example
    assert "httpx" not in requirements.lower()


def test_admin_drafts_have_a_separate_senior_review_queue():
    main = (ROOT / "app" / "main.py").read_text(encoding="utf-8")

    assert '@app.get("/api/admin/quizzes")' in main
    assert 'DRAFT_PENDING_ADMIN_REVIEW = "pending_admin_review"' in main
    assert '@app.post("/api/drafts/{draft_id}/submit")' in main
    owner_submit = main.split("def submit_draft(", 1)[1].split("@app.", 1)[0]
    assert "Depends(admin_user)" in owner_submit
    assert "user.role != ROLE_ADMIN" in owner_submit
    assert "draft.status = DRAFT_PENDING_ADMIN_REVIEW" in owner_submit

    for name in ("admin_inbox", "approve_submission", "reject_submission", "publish_admin_draft"):
        reviewer_route = main.split(f"def {name}(", 1)[1].split("@app.", 1)[0]
        assert "Depends(quiz_reviewer)" in reviewer_route


def test_admin_password_minimum_is_eight_characters():
    main = (ROOT / "app" / "main.py").read_text(encoding="utf-8")
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    assert "if len(password) < 8:" in main
    assert "Mật khẩu admin tối thiểu 8 ký tự" in readme
