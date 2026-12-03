import json
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from sqlalchemy import case, delete, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from starlette.types import Scope

from .campaign_ranking import create_campaign_ranking_router
from .cia_scoring import (
    DIMENSIONS,
    evaluate_attempt_cia,
    evaluate_hygiene_posture,
    evaluate_risk_posture,
    normalise_costs,
    resolve_answer_telemetry,
    zero_costs,
)
from .database import PROJECT_ROOT, SessionLocal, engine, get_db
from .models import (
    ADMIN_ROLES, ROLE_ADMIN, ROLE_PLAYER, ROLE_SUPER_ADMIN, Base, User, Quiz, Question, Answer,
    Attempt, AttemptAnswer, Draft, QuizFeedback, QuizMistakeReview, utcnow,
)
from .quiz_branching import next_branch, validate_branch_path
from .schemas import (
    RegisterInput, LoginInput, DraftPayload, AdminQuizInput, QuizPublishStatusInput,
    AttemptInput, RejectInput, AnswerCheckInput, MistakeReviewInput, UserRoleInput,
    AdminCreateUserInput, AdminUpdateUserInput,
    FeedbackDifficulty, QuizFeedbackInput,
)
from .security import hash_password, verify_password, make_token, current_user, admin_user, super_admin_user
from .scenario_routes import router as scenario_router

STATIC_DIR = Path(__file__).resolve().parent / "static"
SEED_PATH = Path(__file__).resolve().parent / "data" / "seed_quizzes.json"

CAMPAIGNS = [
    {
        "code": "canh-giac-lua-dao",
        "title": "Nhận diện lừa đảo",
        "topic": "Phishing • giả mạo • social engineering",
        "icon": "🎣",
        "description": "Phát hiện email, đường dẫn, cuộc gọi mạo danh và kịch bản lừa đảo tài chính.",
    },
    {
        "code": "tai-khoan-xac-thuc",
        "title": "Tài khoản & xác thực",
        "topic": "Mật khẩu • MFA • quyền ứng dụng",
        "icon": "🔐",
        "description": "Thiết lập mật khẩu mạnh, xác thực đa yếu tố và kiểm soát quyền truy cập ứng dụng.",
    },
    {
        "code": "thiet-bi-mang",
        "title": "Thiết bị & kết nối",
        "topic": "Wi-Fi • USB • mã độc • cập nhật",
        "icon": "💻",
        "description": "Phòng tránh rủi ro từ Wi-Fi công cộng, thiết bị ngoại vi lạ và phần mềm độc hại.",
    },
    {
        "code": "du-lieu-rieng-tu",
        "title": "Dữ liệu & quyền riêng tư",
        "topic": "Sao lưu • dữ liệu • AI • chia sẻ",
        "icon": "🛡️",
        "description": "Bảo vệ dữ liệu cá nhân, sao lưu định kỳ và cân nhắc thông tin khi dùng công cụ số.",
    },
    {
        "code": "lam-viec-an-toan",
        "title": "Làm việc an toàn",
        "topic": "Bảo mật nơi làm việc • ứng phó sự cố",
        "icon": "🚦",
        "description": "Tuân thủ quy trình bảo mật nội bộ và phản ứng bình tĩnh khi phát hiện sự cố.",
    },
]
CAMPAIGN_MAP = {item["code"]: item for item in CAMPAIGNS}
CAMPAIGN_ORDER = {item["code"]: idx for idx, item in enumerate(CAMPAIGNS)}
DRAFT_PENDING_ADMIN_REVIEW = "pending_admin_review"
EDITABLE_DRAFT_STATUSES = {"draft", "rejected"}


def resolve_campaign_code(campaign_code: str | None, code: str | None = None, category: str = "") -> str:
    if campaign_code and campaign_code in CAMPAIGN_MAP:
        return campaign_code
    if code and code in CAMPAIGN_MAP:
        return code
    lowered = (category or "").casefold()
    if any(k in lowered for k in ("mật khẩu", "mfa", "xác thực", "tài khoản", "otp")):
        return "tai-khoan-xac-thuc"
    if any(k in lowered for k in ("wi-fi", "wifi", "usb", "thiết bị", "mã độc", "mạng")):
        return "thiet-bi-mang"
    if any(k in lowered for k in ("riêng tư", "dữ liệu", "sao lưu", "chia sẻ")):
        return "du-lieu-rieng-tu"
    if any(k in lowered for k in ("làm việc", "sự cố", "nội bộ", "văn phòng")):
        return "lam-viec-an-toan"
    return "canh-giac-lua-dao"


def campaign_meta(quiz: Quiz) -> dict:
    c_code = resolve_campaign_code(quiz.campaign_code, quiz.code, quiz.category)
    return CAMPAIGN_MAP[c_code]


def user_payload(user: User) -> dict:
    return {
        "id": user.id,
        "email": user.email,
        "display_name": user.display_name,
        "role": user.role,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def auth_payload(user: User) -> dict:
    return {"access_token": make_token(user), "token_type": "bearer", "user": user_payload(user)}


def feedback_payload(feedback: QuizFeedback) -> dict:
    return {
        "difficulty": feedback.difficulty,
        "comment": feedback.comment,
        "created_at": feedback.created_at.isoformat(),
        "updated_at": feedback.updated_at.isoformat(),
    }


def choice_effect(item: dict, choice_index: int, campaign_code: str = "canh-giac-lua-dao") -> dict:
    effects = item.get("choice_effects")
    raw_effect = effects[choice_index] if effects is not None else {}
    is_right = choice_index == item["correct_index"]
    return resolve_answer_telemetry(
        campaign_code=campaign_code,
        prompt=item.get("question", ""),
        context=item.get("context", ""),
        choice_text=item["choices"][choice_index],
        is_correct=is_right,
        order_no=choice_index + 1,
        risk_points=raw_effect.get("risk_points") if isinstance(raw_effect, dict) else None,
        consequence=raw_effect.get("consequence") if isinstance(raw_effect, dict) else None,
        dimension_costs=raw_effect.get("dimension_costs") if isinstance(raw_effect, dict) else None,
    )


def create_quiz(
    db: Session,
    payload: dict,
    created_by: int | None,
    code: str | None = None,
    is_published: bool = True,
) -> Quiz:
    c_code = resolve_campaign_code(payload.get("campaign_code"), code, payload.get("category", ""))
    default_topic = CAMPAIGN_MAP[c_code]["topic"]
    quiz = Quiz(
        code=code,
        campaign_code=c_code,
        title=payload["title"],
        category=payload.get("category") or default_topic,
        description=payload.get("description", ""),
        is_published=is_published,
        created_by=created_by,
    )
    db.add(quiz)
    db.flush()
    for order, item in enumerate(payload["questions"], start=1):
        question = Question(
            quiz_id=quiz.id,
            prompt=item["question"],
            context=item.get("context", ""),
            explanation=item.get("explanation", ""),
            difficulty=item.get("difficulty", "Cơ bản"),
            order_no=order,
        )
        db.add(question)
        db.flush()
        for answer_order, answer_text in enumerate(item["choices"], start=1):
            db.add(Answer(
                question_id=question.id,
                text=answer_text,
                is_correct=(answer_order - 1) == item["correct_index"],
                order_no=answer_order,
                **choice_effect(item, answer_order - 1, c_code),
            ))
    return quiz


def sync_quiz_questions(db: Session, quiz: Quiz, questions_data: list[dict]) -> None:
    c_code = resolve_campaign_code(quiz.campaign_code, quiz.code, quiz.category)
    existing_questions = db.scalars(
        select(Question).where(Question.quiz_id == quiz.id).order_by(Question.order_no.asc(), Question.id.asc())
    ).all()
    for order, item in enumerate(questions_data, start=1):
        if order <= len(existing_questions):
            question = existing_questions[order - 1]
            same_situation = question.prompt == item["question"] and question.context == item.get("context", "")
            question.prompt = item["question"]
            question.context = item.get("context", "")
            question.explanation = item.get("explanation", "")
            question.difficulty = item.get("difficulty", "Cơ bản")
            question.order_no = order
            existing_answers = db.scalars(
                select(Answer).where(Answer.question_id == question.id).order_by(Answer.order_no.asc(), Answer.id.asc())
            ).all()
            for answer_order, answer_text in enumerate(item["choices"], start=1):
                is_right = (answer_order - 1) == item["correct_index"]
                effect = choice_effect(item, answer_order - 1, c_code)
                if answer_order <= len(existing_answers):
                    ans = existing_answers[answer_order - 1]
                    same_choice = same_situation and ans.text == answer_text and ans.is_correct == is_right
                    if item.get("choice_effects") is not None or not same_choice or ans.dimension_costs is None:
                        ans.consequence = effect["consequence"]
                        ans.risk_points = effect["risk_points"]
                        ans.dimension_costs = effect["dimension_costs"]
                    ans.text = answer_text
                    ans.is_correct = is_right
                    ans.order_no = answer_order
                else:
                    db.add(Answer(
                        question_id=question.id,
                        text=answer_text,
                        is_correct=is_right,
                        order_no=answer_order,
                        **effect,
                    ))
            for extra_ans in existing_answers[len(item["choices"]):]:
                db.delete(extra_ans)
        else:
            question = Question(
                quiz_id=quiz.id,
                prompt=item["question"],
                context=item.get("context", ""),
                explanation=item.get("explanation", ""),
                difficulty=item.get("difficulty", "Cơ bản"),
                order_no=order,
            )
            db.add(question)
            db.flush()
            for answer_order, answer_text in enumerate(item["choices"], start=1):
                db.add(Answer(
                    question_id=question.id,
                    text=answer_text,
                    is_correct=(answer_order - 1) == item["correct_index"],
                    order_no=answer_order,
                    **choice_effect(item, answer_order - 1, c_code),
                ))
    for extra_question in existing_questions[len(questions_data):]:
        db.delete(extra_question)


def ensure_schema_upgrades() -> None:
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cs_quizzes ADD COLUMN IF NOT EXISTS campaign_code VARCHAR(80)"))
        connection.execute(text("CREATE INDEX IF NOT EXISTS ix_cs_quizzes_campaign_code ON cs_quizzes (campaign_code)"))
        connection.execute(text("""
            ALTER TABLE cs_answers
                ADD COLUMN IF NOT EXISTS consequence TEXT,
                ADD COLUMN IF NOT EXISTS risk_points INTEGER
                    CONSTRAINT ck_cs_answers_risk_points CHECK (risk_points BETWEEN 0 AND 100),
                ADD COLUMN IF NOT EXISTS dimension_costs JSON
        """))
        connection.execute(text("""
            ALTER TABLE cs_attempts
                ADD COLUMN IF NOT EXISTS risk_score INTEGER DEFAULT 0 NOT NULL,
                ADD COLUMN IF NOT EXISTS dimensions JSON,
                ADD COLUMN IF NOT EXISTS is_branching BOOLEAN DEFAULT true NOT NULL
        """))
        connection.execute(text("""
            ALTER TABLE cs_attempt_answers
                ADD COLUMN IF NOT EXISTS step_order INTEGER DEFAULT 1 NOT NULL,
                ADD COLUMN IF NOT EXISTS selected_answer_text TEXT,
                ADD COLUMN IF NOT EXISTS consequence TEXT,
                ADD COLUMN IF NOT EXISTS risk_points INTEGER
                    CONSTRAINT ck_cs_attempt_answers_risk_points CHECK (risk_points BETWEEN 0 AND 100),
                ADD COLUMN IF NOT EXISTS dimension_costs JSON
        """))
        connection.execute(text("""
            CREATE TABLE IF NOT EXISTS cs_mistake_reviews (
                user_id INTEGER NOT NULL REFERENCES cs_users (id) ON DELETE CASCADE,
                question_id INTEGER NOT NULL REFERENCES cs_questions (id) ON DELETE CASCADE,
                reviewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                PRIMARY KEY (user_id, question_id)
            )
        """))


def seed_choice_key(
    campaign_code: str, prompt: str, context: str, choice: str, is_correct: bool,
) -> tuple[str, str, str, str, bool]:
    return (
        campaign_code,
        " ".join(prompt.split()),
        " ".join(context.split()),
        " ".join(choice.split()),
        is_correct,
    )


def backfill_seed_choice_effects(db: Session, payload: list[dict]) -> None:
    seed_effects = {}
    ambiguous = set()
    for quiz in payload:
        for question in quiz["questions"]:
            for index, effect in enumerate(question.get("choice_effects") or []):
                key = seed_choice_key(
                    quiz["code"], question["question"], question.get("context", ""),
                    question["choices"][index], index == question["correct_index"],
                )
                if key in seed_effects and seed_effects[key] != effect:
                    ambiguous.add(key)
                seed_effects[key] = effect

    rows = db.execute(
        select(Quiz.campaign_code, Quiz.code, Quiz.category, Question.prompt, Question.context, Answer)
        .select_from(Quiz)
        .join(Question, Question.quiz_id == Quiz.id)
        .join(Answer, Answer.question_id == Question.id)
        .where(or_(Answer.consequence.is_(None), Answer.risk_points.is_(None), Answer.dimension_costs.is_(None)))
        .order_by(Question.id, Answer.id)
    ).all()
    for campaign_code, code, category, prompt, context, answer in rows:
        c_code = resolve_campaign_code(campaign_code, code, category)
        key = seed_choice_key(c_code, prompt, context, answer.text, answer.is_correct)
        effect = seed_effects.get(key) if key not in ambiguous else None
        telemetry = resolve_answer_telemetry(
            campaign_code=c_code,
            prompt=prompt,
            context=context,
            choice_text=answer.text,
            is_correct=answer.is_correct,
            order_no=answer.order_no,
            risk_points=answer.risk_points if answer.risk_points is not None else (effect["risk_points"] if effect else None),
            consequence=answer.consequence or (effect["consequence"] if effect else None),
            dimension_costs=answer.dimension_costs,
        )
        answer.consequence = telemetry["consequence"]
        answer.risk_points = telemetry["risk_points"]
        answer.dimension_costs = telemetry["dimension_costs"]


def backfill_attempt_cia_metrics(db: Session) -> None:
    missing_attempts = db.scalars(select(Attempt).where(Attempt.dimensions.is_(None))).all()
    if not missing_attempts:
        return
    attempt_ids = [item.id for item in missing_attempts]
    rows = db.execute(
        select(AttemptAnswer, Question, Quiz, Answer)
        .join(Question, Question.id == AttemptAnswer.question_id)
        .join(Quiz, Quiz.id == Question.quiz_id)
        .outerjoin(Answer, Answer.id == AttemptAnswer.selected_answer_id)
        .where(AttemptAnswer.attempt_id.in_(attempt_ids))
        .order_by(AttemptAnswer.attempt_id.asc(), AttemptAnswer.id.asc())
    ).all()
    grouped: dict[int, list] = {}
    for aa, question, quiz, answer in rows:
        c_code = resolve_campaign_code(quiz.campaign_code, quiz.code, quiz.category)
        telemetry = resolve_answer_telemetry(
            campaign_code=c_code,
            prompt=question.prompt,
            context=question.context,
            choice_text=aa.selected_answer_text or (answer.text if answer else ""),
            is_correct=aa.is_correct,
            order_no=answer.order_no if answer else 1,
            risk_points=aa.risk_points if aa.risk_points is not None else (answer.risk_points if answer else None),
            consequence=aa.consequence or (answer.consequence if answer else None),
            dimension_costs=aa.dimension_costs or (answer.dimension_costs if answer else None),
        )
        aa.consequence = telemetry["consequence"]
        aa.risk_points = telemetry["risk_points"]
        aa.dimension_costs = telemetry["dimension_costs"]
        grouped.setdefault(aa.attempt_id, []).append((aa, telemetry))

    for attempt in missing_attempts:
        items = grouped.get(attempt.id, [])
        for idx, (aa, _) in enumerate(items, start=1):
            aa.step_order = idx
        cia_eval = evaluate_attempt_cia((t["risk_points"], t["dimension_costs"]) for _, t in items)
        if items:
            attempt.score = cia_eval["score"]
        attempt.dimensions = cia_eval["dimensions"]
        attempt.risk_score = cia_eval["risk_score"]
        attempt.is_branching = attempt.total_count < 10


def seed_database(db: Session) -> None:
    payload = json.loads(SEED_PATH.read_text(encoding="utf-8"))
    if db.scalar(select(Quiz.id).limit(1)) is None:
        for item in payload:
            create_quiz(db, item, created_by=None, code=item["code"])
    else:
        backfill_seed_choice_effects(db, payload)
    orphan_quizzes = db.scalars(select(Quiz).where(Quiz.campaign_code.is_(None))).all()
    for quiz in orphan_quizzes:
        quiz.campaign_code = resolve_campaign_code(None, quiz.code, quiz.category)
    backfill_attempt_cia_metrics(db)
    db.commit()


def ensure_admin(db: Session) -> None:
    email = os.getenv("ADMIN_EMAIL", "").strip().lower()
    password = os.getenv("ADMIN_PASSWORD", "")
    if not email or not password:
        return
    if len(password) < 8:
        raise RuntimeError("ADMIN_PASSWORD must be at least 8 characters when bootstrapping the admin account.")
    account = select(User).where(User.email == email).with_for_update()
    user = db.scalar(account)
    if user is None:
        db.execute(
            insert(User)
            .values(
                email=email,
                display_name=os.getenv("ADMIN_DISPLAY_NAME", "Quản trị viên cấp cao"),
                password_hash=hash_password(password),
                role=ROLE_SUPER_ADMIN,
            )
            .on_conflict_do_nothing(index_elements=[User.email])
        )
        user = db.execute(account).scalar_one()
    if user.role == ROLE_PLAYER and not verify_password(password, user.password_hash):
        raise RuntimeError("ADMIN_EMAIL already belongs to a player. ADMIN_PASSWORD must match that account to promote it.")
    user.role = ROLE_SUPER_ADMIN
    if not user.password_hash:
        user.password_hash = hash_password(password)
    db.commit()


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_schema_upgrades()
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
    with SessionLocal() as db:
        seed_database(db)
        ensure_admin(db)
    yield


app = FastAPI(
    title="CyberSafe Chibi",
    version="4.3.0",
    description="Game trắc nghiệm giáo dục an toàn thông tin, dùng Neon PostgreSQL; không tích hợp AI tạo đề.",
    lifespan=lifespan,
)
class AppStaticFiles(StaticFiles):
    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if path in {"index.html", "app.js", "style.css"}:
            response.headers["Cache-Control"] = "no-cache"
        return response


app.mount("/static", AppStaticFiles(directory=STATIC_DIR), name="static")
app.include_router(scenario_router)
app.include_router(create_campaign_ranking_router(CAMPAIGN_MAP))


@app.get("/", include_in_schema=False)
def homepage():
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    db.execute(text("SELECT 1"))
    return {
        "success": True,
        "data": {
            "status": "healthy",
            "database": "neon-postgresql",
            "quiz_count": db.scalar(select(func.count(Quiz.id)).where(Quiz.is_published.is_(True))) or 0,
        },
    }


@app.get("/api/campaigns")
def list_campaigns():
    return {"success": True, "data": CAMPAIGNS}


# ------------------------------- Authentication -------------------------------

@app.post("/api/auth/register", status_code=201)
def register(data: RegisterInput, db: Session = Depends(get_db)):
    if db.scalar(select(User).where(User.email == data.email)):
        raise HTTPException(409, "Email này đã được sử dụng.")
    user = User(
        email=data.email,
        display_name=data.display_name,
        password_hash=hash_password(data.password),
        role=ROLE_PLAYER,
    )
    db.add(user)
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Email này đã được sử dụng.")
    return {
        "success": True,
        "message": "Đăng ký tài khoản thành công. Vui lòng đăng nhập để tiếp tục.",
        "data": {"user": user_payload(user)},
    }


@app.post("/api/auth/login")
def login(data: LoginInput, db: Session = Depends(get_db)):
    email = data.email.strip().lower()
    user = db.scalar(select(User).where(User.email == email))
    if not user or not verify_password(data.password, user.password_hash):
        raise HTTPException(401, "Email hoặc mật khẩu chưa chính xác.")
    return {"success": True, "message": "Đăng nhập thành công.", "data": auth_payload(user)}


@app.get("/api/auth/me")
def me(user: User = Depends(current_user)):
    return {"success": True, "data": user_payload(user)}


# ---------------------------------- Quizzes ----------------------------------

@app.get("/api/quizzes")
def list_quizzes(db: Session = Depends(get_db), user: User = Depends(current_user)):
    quizzes = db.scalars(
        select(Quiz).where(Quiz.is_published.is_(True)).order_by(Quiz.id.asc())
    ).all()
    quiz_ids = [quiz.id for quiz in quizzes]
    question_counts = dict(db.execute(
        select(Question.quiz_id, func.count(Question.id))
        .where(Question.quiz_id.in_(quiz_ids))
        .group_by(Question.quiz_id)
    ).all()) if quiz_ids else {}
    attempt_stats = {
        row[0]: {"count": int(row[1]), "best_score": int(row[2] or 0)}
        for row in db.execute(
            select(Attempt.quiz_id, func.count(Attempt.id), func.max(Attempt.score))
            .where(Attempt.user_id == user.id, Attempt.quiz_id.in_(quiz_ids))
            .group_by(Attempt.quiz_id)
        ).all()
    } if quiz_ids else {}

    ordered = sorted(
        quizzes,
        key=lambda q: (
            CAMPAIGN_ORDER.get(resolve_campaign_code(q.campaign_code, q.code, q.category), 99),
            0 if q.code is not None else 1,
            q.id,
        ),
    )
    return {"success": True, "data": [{
        "id": quiz.id,
        "code": quiz.code,
        "campaign_code": campaign_meta(quiz)["code"],
        "campaign_title": campaign_meta(quiz)["title"],
        "campaign_icon": campaign_meta(quiz)["icon"],
        "campaign_topic": campaign_meta(quiz)["topic"],
        "title": quiz.title,
        "category": quiz.category,
        "description": quiz.description,
        "question_count": question_counts.get(quiz.id, 0),
        "attempt_count": attempt_stats.get(quiz.id, {}).get("count", 0),
        "best_score": attempt_stats.get(quiz.id, {}).get("best_score"),
        "is_community": quiz.code is None,
    } for quiz in ordered]}


def attempt_cia_payload(attempt: Attempt) -> dict:
    dims = normalise_costs(attempt.dimensions)
    if dims is None:
        fallback_val = max(0, min(100, int(attempt.score or 0)))
        dims = dict.fromkeys(DIMENSIONS, fallback_val)
    risk_total = max(0, int(attempt.risk_score or 0))
    cia_score = round((dims["confidentiality"] + dims["integrity"] + dims["availability"]) / 3)
    hygiene_score = dims["hygiene"]
    return {
        "dimensions": dims,
        "cia_score": cia_score,
        "hygiene_score": hygiene_score,
        "risk_score": risk_total,
        "risk_posture": evaluate_risk_posture(risk_total, dims),
        "hygiene_posture": evaluate_hygiene_posture(hygiene_score),
        "is_branching": bool(attempt.is_branching),
    }


@app.get("/api/quizzes/{quiz_id}")
def quiz_detail(quiz_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.execute(
        select(Quiz, Question, Answer)
        .join(Question, Question.quiz_id == Quiz.id)
        .join(Answer, Answer.question_id == Question.id)
        .where(Quiz.id == quiz_id, Quiz.is_published.is_(True))
        .order_by(Question.order_no, Question.id, Answer.order_no, Answer.id)
    ).all()
    if not rows:
        raise HTTPException(404, "Không tìm thấy chiến dịch này.")
    quiz = rows[0][0]
    meta = campaign_meta(quiz)
    grouped: dict[int, dict] = {}
    for _, question, answer in rows:
        item = grouped.setdefault(question.id, {
            "id": question.id,
            "prompt": question.prompt,
            "context": question.context,
            "difficulty": question.difficulty,
            "choices": [],
        })
        item["choices"].append({"id": answer.id, "text": answer.text})
    question_ids = list(grouped.keys())
    questions_out = []
    for idx, q_id in enumerate(question_ids, start=1):
        q_item = grouped[q_id]
        safe_next_id, safe_kind = next_branch(question_ids, q_id, True)
        risky_next_id, risky_kind = next_branch(question_ids, q_id, False)
        questions_out.append({
            **q_item,
            "order_no": idx,
            "safe_next_id": safe_next_id,
            "safe_kind": safe_kind,
            "risky_next_id": risky_next_id,
            "risky_kind": risky_kind,
        })
    return {"success": True, "data": {
        "id": quiz.id,
        "code": quiz.code,
        "campaign_code": meta["code"],
        "campaign_title": meta["title"],
        "campaign_icon": meta["icon"],
        "title": quiz.title,
        "category": quiz.category,
        "description": quiz.description,
        "questions": questions_out,
    }}


@app.post("/api/quiz/check")
def check_answer(data: AnswerCheckInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.execute(
        select(Question, Quiz, Answer)
        .join(Quiz, Quiz.id == Question.quiz_id)
        .join(Answer, Answer.question_id == Question.id)
        .where(Question.id == data.question_id, Quiz.is_published.is_(True))
        .order_by(Answer.order_no, Answer.id)
    ).all()
    if not rows:
        raise HTTPException(404, "Không tìm thấy câu hỏi.")
    question, quiz, _ = rows[0]
    c_code = campaign_meta(quiz)["code"]
    answers = [row[2] for row in rows]
    selected = next((item for item in answers if item.id == data.answer_id), None)
    if not selected:
        raise HTTPException(422, "Đáp án không thuộc câu hỏi này.")
    correct = next((item for item in answers if item.is_correct), None)
    question_ids = db.scalars(
        select(Question.id)
        .where(
            Question.quiz_id == quiz.id,
            select(Answer.id).where(Answer.question_id == Question.id).exists(),
        )
        .order_by(Question.order_no, Question.id)
    ).all()
    try:
        next_question_id, branch_kind = next_branch(question_ids, question.id, selected.is_correct)
    except ValueError as error:
        raise HTTPException(409, "Bộ đề vừa được cập nhật. Hãy mở lại bộ đề để chơi tiếp.") from error
    telemetry = resolve_answer_telemetry(
        campaign_code=c_code,
        prompt=question.prompt,
        context=question.context,
        choice_text=selected.text,
        is_correct=bool(selected.is_correct),
        order_no=selected.order_no,
        risk_points=selected.risk_points,
        consequence=selected.consequence,
        dimension_costs=selected.dimension_costs,
    )
    return {"success": True, "data": {
        "is_correct": bool(selected.is_correct),
        "correct_id": correct.id if correct else None,
        "correct_answer": correct.text if correct else "",
        "selected_answer": selected.text,
        "consequence": telemetry["consequence"],
        "risk_points": telemetry["risk_points"],
        "dimension_costs": telemetry["dimension_costs"],
        "explanation": question.explanation,
        "next_question_id": next_question_id,
        "branch_kind": branch_kind,
    }}


# ---------------------------------- Gameplay ----------------------------------

@app.post("/api/attempts", status_code=201)
def save_attempt(data: AttemptInput, db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.execute(
        select(Quiz, Question, Answer)
        .join(Question, Question.quiz_id == Quiz.id)
        .join(Answer, Answer.question_id == Question.id)
        .where(Quiz.id == data.quiz_id, Quiz.is_published.is_(True))
        .order_by(Question.order_no, Question.id, Answer.order_no, Answer.id)
    ).all()
    if not rows:
        raise HTTPException(404, "Chiến dịch không còn khả dụng.")
    quiz = rows[0][0]
    c_code = campaign_meta(quiz)["code"]
    question_map: dict[int, dict] = {}
    for _, question, answer in rows:
        item = question_map.setdefault(question.id, {"question": question, "answers": []})
        item["answers"].append(answer)

    selections = {item.question_id: item.answer_id for item in data.answers}
    if len(selections) != len(data.answers):
        raise HTTPException(422, "Danh sách câu trả lời bị trùng câu hỏi.")
    if data.branching:
        if not set(selections).issubset(question_map):
            raise HTTPException(422, "Câu hỏi không thuộc bộ đề này.")
        if any(answer_id is None for answer_id in selections.values()):
            raise HTTPException(422, "Hãy chọn một đáp án cho mỗi tình huống bạn đi qua.")
        ordered_selections = [(item.question_id, item.answer_id) for item in data.answers]
    else:
        if set(selections) != set(question_map):
            raise HTTPException(422, "Kết quả gửi lên không khớp với bộ câu hỏi.")
        ordered_selections = [(question_id, selections[question_id]) for question_id in question_map]

    evaluated = []
    correct_count = 0
    for question_id, selected_id in ordered_selections:
        item = question_map[question_id]
        valid_answers = item["answers"]
        selected = next((a for a in valid_answers if a.id == selected_id), None)
        if selected_id is not None and selected is None:
            raise HTTPException(422, "Một đáp án không thuộc câu hỏi tương ứng.")
        is_correct = bool(selected and selected.is_correct)
        correct_count += int(is_correct)
        telemetry = resolve_answer_telemetry(
            campaign_code=c_code,
            prompt=item["question"].prompt,
            context=item["question"].context,
            choice_text=selected.text if selected else "",
            is_correct=is_correct,
            order_no=selected.order_no if selected else 1,
            risk_points=selected.risk_points if selected else 60,
            consequence=selected.consequence if selected else None,
            dimension_costs=selected.dimension_costs if selected else None,
        )
        evaluated.append((item["question"], selected, is_correct, telemetry))

    if data.branching:
        try:
            validate_branch_path(
                tuple(question_map), ((question.id, is_correct) for question, _, is_correct, _ in evaluated),
            )
        except ValueError as error:
            raise HTTPException(422, str(error)) from error

    total = len(evaluated)
    cia_eval = evaluate_attempt_cia(
        (telemetry["risk_points"], telemetry["dimension_costs"])
        for _, _, _, telemetry in evaluated
    )
    score = cia_eval["score"] if total else 0
    attempt = Attempt(
        user_id=user.id,
        quiz_id=quiz.id,
        correct_count=correct_count,
        total_count=total,
        score=score,
        risk_score=cia_eval["risk_score"],
        dimensions=cia_eval["dimensions"],
        is_branching=bool(data.branching),
        elapsed_seconds=data.elapsed_seconds,
    )
    db.add(attempt)
    db.flush()
    for step_idx, (question, selected, is_correct, telemetry) in enumerate(evaluated, start=1):
        db.add(AttemptAnswer(
            attempt_id=attempt.id,
            question_id=question.id,
            selected_answer_id=selected.id if selected else None,
            is_correct=is_correct,
            step_order=step_idx,
            selected_answer_text=selected.text if selected else None,
            consequence=telemetry["consequence"],
            risk_points=telemetry["risk_points"],
            dimension_costs=telemetry["dimension_costs"],
        ))
    db.commit()
    return {"success": True, "data": {
        "attempt_id": attempt.id,
        "score": score,
        "cia_score": cia_eval["cia_score"],
        "hygiene_score": cia_eval["hygiene_score"],
        "risk_score": cia_eval["risk_score"],
        "dimensions": cia_eval["dimensions"],
        "correct_count": correct_count,
        "total_count": total,
    }}


@app.get("/api/results")
def list_results(db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.execute(
        select(Attempt, Quiz, QuizFeedback)
        .join(Quiz, Quiz.id == Attempt.quiz_id)
        .outerjoin(QuizFeedback, QuizFeedback.attempt_id == Attempt.id)
        .where(Attempt.user_id == user.id)
        .order_by(Attempt.created_at.desc(), Attempt.id.desc())
        .limit(100)
    ).all()
    return {"success": True, "data": [{
        "id": attempt.id,
        "quiz_id": quiz.id,
        "quiz_title": quiz.title,
        "quiz_category": quiz.category,
        "campaign_code": campaign_meta(quiz)["code"],
        "campaign_title": campaign_meta(quiz)["title"],
        "campaign_icon": campaign_meta(quiz)["icon"],
        "score": attempt.score,
        "correct_count": attempt.correct_count,
        "total_count": attempt.total_count,
        "elapsed_seconds": attempt.elapsed_seconds,
        "created_at": attempt.created_at.isoformat(),
        **attempt_cia_payload(attempt),
        "feedback": feedback_payload(feedback) if feedback else None,
    } for attempt, quiz, feedback in rows]}


@app.get("/api/results/{attempt_id}")
def result_detail(attempt_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    base = db.execute(
        select(Attempt, Quiz, QuizFeedback)
        .join(Quiz, Quiz.id == Attempt.quiz_id)
        .outerjoin(QuizFeedback, QuizFeedback.attempt_id == Attempt.id)
        .where(Attempt.id == attempt_id, Attempt.user_id == user.id)
    ).first()
    if not base:
        raise HTTPException(404, "Không tìm thấy kết quả của bạn.")
    attempt, quiz, feedback = base
    meta = campaign_meta(quiz)

    quiz_questions = db.scalars(
        select(Question)
        .where(
            Question.quiz_id == quiz.id,
            select(Answer.id).where(Answer.question_id == Question.id).exists(),
        )
        .order_by(Question.order_no, Question.id)
    ).all()
    quiz_q_ids = [q.id for q in quiz_questions]
    node_order_map = {q.id: idx for idx, q in enumerate(quiz_questions, start=1)}
    all_nodes = []
    for idx, q in enumerate(quiz_questions, start=1):
        safe_next_id, safe_kind = next_branch(quiz_q_ids, q.id, True)
        risky_next_id, risky_kind = next_branch(quiz_q_ids, q.id, False)
        all_nodes.append({
            "id": q.id,
            "order_no": idx,
            "prompt": q.prompt,
            "safe_next_id": safe_next_id,
            "safe_kind": safe_kind,
            "risky_next_id": risky_next_id,
            "risky_kind": risky_kind,
        })

    rows = db.execute(
        select(Question, AttemptAnswer, Answer)
        .join(AttemptAnswer, AttemptAnswer.question_id == Question.id)
        .join(Answer, Answer.question_id == Question.id)
        .where(AttemptAnswer.attempt_id == attempt.id)
        .order_by(AttemptAnswer.step_order, AttemptAnswer.id, Answer.order_no, Answer.id)
    ).all()

    review_map = {
        r.question_id: r.reviewed_at
        for r in db.scalars(
            select(QuizMistakeReview).where(QuizMistakeReview.user_id == user.id)
        ).all()
    }
    latest_wrong_map = dict(db.execute(
        select(AttemptAnswer.question_id, func.max(Attempt.created_at))
        .join(Attempt, Attempt.id == AttemptAnswer.attempt_id)
        .where(Attempt.user_id == user.id, AttemptAnswer.is_correct.is_(False))
        .group_by(AttemptAnswer.question_id)
    ).all())

    grouped: dict[int, dict] = {}
    for question, chosen, answer in rows:
        item = grouped.setdefault(question.id, {
            "question_id": question.id,
            "node_order": node_order_map.get(question.id, question.order_no),
            "question": question.prompt,
            "context": question.context,
            "explanation": question.explanation,
            "difficulty": question.difficulty,
            "selected_answer_id": chosen.selected_answer_id,
            "selected_answer_text": chosen.selected_answer_text,
            "consequence": chosen.consequence or "",
            "risk_points": chosen.risk_points,
            "dimension_costs": normalise_costs(chosen.dimension_costs) or zero_costs(),
            "is_correct": chosen.is_correct,
            "choices": [],
        })
        item["choices"].append({"id": answer.id, "text": answer.text, "is_correct": answer.is_correct})
    detail = []
    for item in grouped.values():
        selected = next((a for a in item["choices"] if a["id"] == item["selected_answer_id"]), None)
        correct = next((a for a in item["choices"] if a["is_correct"]), None)
        q_id = item["question_id"]
        rev_at = review_map.get(q_id)
        last_wrong_at = latest_wrong_map.get(q_id)
        is_reviewed = bool(rev_at and last_wrong_at and rev_at >= last_wrong_at)
        detail.append({
            "question_id": q_id,
            "node_order": item["node_order"],
            "question": item["question"],
            "context": item["context"],
            "explanation": item["explanation"],
            "difficulty": item["difficulty"],
            "selected_answer": item["selected_answer_text"] or (selected["text"] if selected else "Chưa chọn đáp án"),
            "consequence": item["consequence"],
            "risk_points": item["risk_points"],
            "dimension_costs": item["dimension_costs"],
            "correct_answer": correct["text"] if correct else "Chưa có đáp án chuẩn",
            "is_correct": item["is_correct"],
            "reviewed": is_reviewed,
            "choices": [{"text": a["text"], "is_correct": a["is_correct"]} for a in item["choices"]],
        })
    return {"success": True, "data": {
        "id": attempt.id,
        "quiz_id": quiz.id,
        "quiz_title": quiz.title,
        "quiz_category": quiz.category,
        "campaign_code": meta["code"],
        "campaign_title": meta["title"],
        "campaign_icon": meta["icon"],
        "score": attempt.score,
        "correct_count": attempt.correct_count,
        "total_count": attempt.total_count,
        "quiz_question_count": len(all_nodes),
        "elapsed_seconds": attempt.elapsed_seconds,
        "created_at": attempt.created_at.isoformat(),
        **attempt_cia_payload(attempt),
        "all_nodes": all_nodes,
        "questions": detail,
        "feedback": feedback_payload(feedback) if feedback else None,
    }}


@app.get("/api/mistakes")
def list_mistakes(db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Unified mistake collection across all campaigns with persistent reviewed state."""
    rows = db.execute(
        select(AttemptAnswer, Attempt, Question, Quiz)
        .join(Attempt, Attempt.id == AttemptAnswer.attempt_id)
        .join(Question, Question.id == AttemptAnswer.question_id)
        .join(Quiz, Quiz.id == Question.quiz_id)
        .where(Attempt.user_id == user.id, Attempt.total_count > 0)
        .order_by(Attempt.created_at.desc(), Attempt.id.desc(), AttemptAnswer.id.desc())
    ).all()
    if not rows:
        return {"success": True, "data": {"items": [], "summary": {"total": 0, "reviewed": 0, "unreviewed": 0}}}

    aggregated: dict[int, dict] = {}
    for aa, attempt, question, quiz in rows:
        q_id = question.id
        bucket = aggregated.get(q_id)
        if bucket is None:
            bucket = {
                "question_id": q_id,
                "quiz_id": quiz.id,
                "quiz_title": quiz.title,
                "quiz_is_published": quiz.is_published,
                "campaign_code": campaign_meta(quiz)["code"],
                "campaign_title": campaign_meta(quiz)["title"],
                "campaign_icon": campaign_meta(quiz)["icon"],
                "question": question.prompt,
                "context": question.context,
                "explanation": question.explanation,
                "difficulty": question.difficulty,
                "wrong_count": 0,
                "latest_is_correct": bool(aa.is_correct),
                "last_wrong_at": None,
                "last_selected_answer": "",
                "consequence": "",
                "risk_points": 0,
                "dimension_costs": zero_costs(),
            }
            aggregated[q_id] = bucket
        if not aa.is_correct:
            bucket["wrong_count"] += 1
            if bucket["last_wrong_at"] is None:
                c_code = bucket["campaign_code"]
                telemetry = resolve_answer_telemetry(
                    campaign_code=c_code,
                    prompt=question.prompt,
                    context=question.context,
                    choice_text=aa.selected_answer_text or "",
                    is_correct=False,
                    order_no=1,
                    risk_points=aa.risk_points,
                    consequence=aa.consequence,
                    dimension_costs=aa.dimension_costs,
                )
                bucket["last_wrong_at"] = attempt.created_at
                bucket["last_selected_answer"] = aa.selected_answer_text or "Phương án rủi ro đã chọn"
                bucket["consequence"] = telemetry["consequence"]
                bucket["risk_points"] = telemetry["risk_points"]
                bucket["dimension_costs"] = telemetry["dimension_costs"]

    mistake_q_ids = [q_id for q_id, b in aggregated.items() if b["wrong_count"] > 0]
    if not mistake_q_ids:
        return {"success": True, "data": {"items": [], "summary": {"total": 0, "reviewed": 0, "unreviewed": 0}}}

    correct_answers = dict(db.execute(
        select(Answer.question_id, Answer.text)
        .where(Answer.question_id.in_(mistake_q_ids), Answer.is_correct.is_(True))
    ).all())
    review_map = {
        r.question_id: r.reviewed_at
        for r in db.scalars(
            select(QuizMistakeReview).where(
                QuizMistakeReview.user_id == user.id,
                QuizMistakeReview.question_id.in_(mistake_q_ids),
            )
        ).all()
    }

    items = []
    reviewed_count = 0
    for q_id in mistake_q_ids:
        b = aggregated[q_id]
        rev_at = review_map.get(q_id)
        last_wrong_at = b["last_wrong_at"]
        is_reviewed = bool(rev_at is not None and last_wrong_at is not None and rev_at >= last_wrong_at)
        if is_reviewed:
            reviewed_count += 1
        items.append({
            "question_id": q_id,
            "quiz_id": b["quiz_id"] if b["quiz_is_published"] else None,
            "quiz_title": b["quiz_title"],
            "campaign_code": b["campaign_code"],
            "campaign_title": b["campaign_title"],
            "campaign_icon": b["campaign_icon"],
            "question": b["question"],
            "context": b["context"],
            "explanation": b["explanation"],
            "difficulty": b["difficulty"],
            "wrong_count": b["wrong_count"],
            "fixed_later": b["latest_is_correct"],
            "last_wrong_at": last_wrong_at.isoformat() if last_wrong_at else None,
            "selected_answer": b["last_selected_answer"],
            "correct_answer": correct_answers.get(q_id, "Thực hiện xác minh qua kênh chính thức."),
            "consequence": b["consequence"],
            "risk_points": b["risk_points"],
            "dimension_costs": b["dimension_costs"],
            "reviewed": is_reviewed,
            "reviewed_at": rev_at.isoformat() if (is_reviewed and rev_at) else None,
        })

    # Unreviewed mistakes first, ordered by severity and repeat count (preserving newest-first order)
    items.sort(key=lambda x: (1 if x["reviewed"] else 0, -(x["risk_points"] or 0), -x["wrong_count"]))

    total_mistakes = len(items)
    return {"success": True, "data": {
        "items": items,
        "summary": {
            "total": total_mistakes,
            "reviewed": reviewed_count,
            "unreviewed": total_mistakes - reviewed_count,
        },
    }}


@app.put("/api/mistakes/{question_id}")
def set_mistake_review(
    question_id: int,
    data: MistakeReviewInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    has_mistake = db.scalar(
        select(AttemptAnswer.id)
        .join(Attempt, Attempt.id == AttemptAnswer.attempt_id)
        .where(
            Attempt.user_id == user.id,
            AttemptAnswer.question_id == question_id,
            AttemptAnswer.is_correct.is_(False),
        )
        .limit(1)
    )
    if has_mistake is None:
        raise HTTPException(404, "Không tìm thấy lỗi này trong lịch sử làm bài của bạn.")

    now = utcnow()
    if data.reviewed:
        stmt = insert(QuizMistakeReview).values(
            user_id=user.id,
            question_id=question_id,
            reviewed_at=now,
        ).on_conflict_do_update(
            index_elements=[QuizMistakeReview.user_id, QuizMistakeReview.question_id],
            set_={"reviewed_at": now},
        )
        db.execute(stmt)
    else:
        db.execute(
            delete(QuizMistakeReview).where(
                QuizMistakeReview.user_id == user.id,
                QuizMistakeReview.question_id == question_id,
            )
        )
    db.commit()
    return {"success": True, "data": {
        "question_id": question_id,
        "reviewed": data.reviewed,
        "reviewed_at": now.isoformat() if data.reviewed else None,
    }}


@app.put("/api/results/{attempt_id}/feedback")
def save_feedback(
    attempt_id: int,
    data: QuizFeedbackInput,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
):
    completed_attempt = db.scalar(
        select(Attempt.id)
        .where(Attempt.id == attempt_id, Attempt.user_id == user.id, Attempt.total_count > 0)
        .with_for_update(read=True, key_share=True)
    )
    if completed_attempt is None:
        raise HTTPException(404, "Không tìm thấy lượt làm bài đã hoàn thành của bạn.")

    row = insert(QuizFeedback).values(
        attempt_id=attempt_id,
        difficulty=data.difficulty,
        comment=data.comment,
    )
    feedback = db.scalar(
        row.on_conflict_do_nothing(index_elements=[QuizFeedback.attempt_id]).returning(QuizFeedback)
    )
    if feedback is None:
        raise HTTPException(409, "Bạn đã gửi đánh giá cho lượt làm bài này rồi và không thể chỉnh sửa lại.")
    db.commit()
    return {"success": True, "data": feedback_payload(feedback)}


# ---------------------------------- Draft studio ----------------------------------

def quiz_reviewer(user: User = Depends(current_user)) -> User:
    if user.role != ROLE_SUPER_ADMIN:
        raise HTTPException(
            403,
            "Chỉ quản trị viên cấp cao được duyệt và quản lý bộ đề chính thức. "
            "Quản trị viên thường gửi duyệt từ mục Bộ đề của tôi.",
        )
    return user


def owned_draft_for_update(db: Session, draft_id: int, owner_id: int) -> Draft:
    draft = db.scalar(
        select(Draft).where(Draft.id == draft_id, Draft.user_id == owner_id).with_for_update()
    )
    if draft is None:
        raise HTTPException(404, "Không tìm thấy bản nháp.")
    return draft


def validate_publishable_draft(draft: Draft) -> DraftPayload:
    try:
        validated = DraftPayload.model_validate(draft.payload)
    except ValidationError as error:
        raise HTTPException(422, "Bộ đề có nội dung chưa hợp lệ. Hãy kiểm tra lại câu hỏi và đáp án.") from error
    if len(validated.questions) < 3:
        raise HTTPException(422, "Bộ đề cần có ít nhất 3 câu hỏi để gửi duyệt hoặc mở đề.")
    return validated


@app.get("/api/drafts")
def list_drafts(db: Session = Depends(get_db), user: User = Depends(current_user)):
    drafts = db.scalars(select(Draft).where(Draft.user_id == user.id).order_by(Draft.updated_at.desc())).all()
    return {"success": True, "data": [{
        "id": item.id,
        "title": item.title,
        "campaign_code": resolve_campaign_code(item.payload.get("campaign_code"), None, item.payload.get("category", "")),
        "status": item.status,
        "question_count": len(item.payload.get("questions", [])),
        "moderation_note": item.moderation_note,
        "updated_at": item.updated_at.isoformat(),
        "approved_quiz_id": item.approved_quiz_id,
    } for item in drafts]}


@app.post("/api/drafts", status_code=201)
def create_draft(data: DraftPayload, db: Session = Depends(get_db), user: User = Depends(admin_user)):
    payload = data.model_dump()
    payload["campaign_code"] = resolve_campaign_code(payload.get("campaign_code"), None, payload.get("category", ""))
    draft = Draft(user_id=user.id, title=payload["title"], status="draft", payload=payload)
    db.add(draft)
    db.commit()
    db.refresh(draft)
    return {"success": True, "message": "Bản nháp đã được lưu.", "data": {"id": draft.id, "status": draft.status}}


@app.put("/api/drafts/{draft_id}")
def update_draft(draft_id: int, data: DraftPayload, db: Session = Depends(get_db), user: User = Depends(admin_user)):
    draft = owned_draft_for_update(db, draft_id, user.id)
    if draft.status not in EDITABLE_DRAFT_STATUSES:
        raise HTTPException(409, "Chỉ có thể sửa bản nháp hoặc bộ đề được trả về.")
    payload = data.model_dump()
    for previous, current in zip(draft.payload.get("questions", []), payload["questions"]):
        if current["choice_effects"] is None and previous.get("choice_effects") is not None:
            same_choices = all(
                previous.get(field, "") == current[field]
                for field in ("question", "context", "choices", "correct_index")
            )
            if same_choices:
                current["choice_effects"] = previous["choice_effects"]
    payload["campaign_code"] = resolve_campaign_code(payload.get("campaign_code"), None, payload.get("category", ""))
    draft.title = payload["title"]
    draft.payload = payload
    draft.status = "draft"
    draft.moderation_note = ""
    draft.submitted_at = None
    draft.updated_at = utcnow()
    db.commit()
    return {"success": True, "message": "Đã cập nhật bản nháp."}


@app.get("/api/drafts/{draft_id}")
def get_draft(draft_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    draft = db.get(Draft, draft_id)
    if not draft or draft.user_id != user.id:
        raise HTTPException(404, "Không tìm thấy bản nháp.")
    return {"success": True, "data": {
        "id": draft.id,
        "status": draft.status,
        "payload": draft.payload,
        "moderation_note": draft.moderation_note,
        "approved_quiz_id": draft.approved_quiz_id,
    }}


@app.delete("/api/drafts/{draft_id}")
def delete_draft(draft_id: int, db: Session = Depends(get_db), user: User = Depends(admin_user)):
    draft = owned_draft_for_update(db, draft_id, user.id)
    if draft.status not in EDITABLE_DRAFT_STATUSES:
        raise HTTPException(409, "Chỉ có thể xóa bản nháp hoặc bộ đề được trả về.")
    db.delete(draft)
    db.commit()
    return {"success": True, "message": "Đã xóa bản nháp."}


@app.post("/api/drafts/{draft_id}/submit")
def submit_draft(draft_id: int, db: Session = Depends(get_db), user: User = Depends(admin_user)):
    if user.role != ROLE_ADMIN:
        raise HTTPException(403, "Mục gửi duyệt dành cho quản trị viên thường.")
    draft = owned_draft_for_update(db, draft_id, user.id)
    if draft.status == DRAFT_PENDING_ADMIN_REVIEW:
        return {"success": True, "message": "Bộ đề đang chờ quản trị viên cấp cao duyệt.",
                "data": {"id": draft.id, "status": draft.status}}
    if draft.status not in EDITABLE_DRAFT_STATUSES:
        raise HTTPException(409, "Bộ đề này không còn ở trạng thái có thể gửi duyệt.")
    validate_publishable_draft(draft)
    draft.status = DRAFT_PENDING_ADMIN_REVIEW
    draft.submitted_at = utcnow()
    draft.moderation_note = ""
    db.commit()
    return {"success": True, "message": "Đã gửi bộ đề cho quản trị viên cấp cao.",
            "data": {"id": draft.id, "status": draft.status}}


# ---------------------------------- Admin quiz & campaign library ----------------------------------

@app.get("/api/admin/quizzes")
def admin_quizzes(db: Session = Depends(get_db), admin: User = Depends(admin_user)):
    """Return own drafts and reserve official exam sets and statistics for reviewers."""
    is_reviewer = admin.role == ROLE_SUPER_ADMIN
    draft_statuses = EDITABLE_DRAFT_STATUSES if is_reviewer else (
        EDITABLE_DRAFT_STATUSES | {DRAFT_PENDING_ADMIN_REVIEW, "approved"}
    )
    drafts = db.scalars(
        select(Draft)
        .where(Draft.user_id == admin.id, Draft.status.in_(draft_statuses))
        .order_by(Draft.updated_at.desc())
    ).all()
    all_quizzes = db.scalars(select(Quiz).order_by(Quiz.id.asc())).all() if is_reviewer else []
    quiz_ids = [quiz.id for quiz in all_quizzes]
    question_counts = dict(db.execute(
        select(Question.quiz_id, func.count(Question.id))
        .where(Question.quiz_id.in_(quiz_ids))
        .group_by(Question.quiz_id)
    ).all()) if quiz_ids else {}
    attempt_metrics = {
        row[0]: {"attempts": int(row[1]), "avg_score": round(float(row[2] or 0))}
        for row in db.execute(
            select(Attempt.quiz_id, func.count(Attempt.id), func.avg(Attempt.score))
            .where(Attempt.quiz_id.in_(quiz_ids))
            .group_by(Attempt.quiz_id)
        ).all()
    } if quiz_ids else {}

    ordered_quizzes = sorted(
        all_quizzes,
        key=lambda q: (
            CAMPAIGN_ORDER.get(resolve_campaign_code(q.campaign_code, q.code, q.category), 99),
            0 if q.code is not None else 1,
            q.id,
        ),
    )

    serialized_quizzes = []
    for quiz in ordered_quizzes:
        meta = campaign_meta(quiz)
        metrics = attempt_metrics.get(quiz.id, {"attempts": 0, "avg_score": 0})
        serialized_quizzes.append({
            "id": quiz.id,
            "code": quiz.code,
            "is_core": quiz.code is not None,
            "campaign_code": meta["code"],
            "campaign_title": meta["title"],
            "campaign_icon": meta["icon"],
            "title": quiz.title,
            "category": quiz.category,
            "description": quiz.description,
            "is_published": quiz.is_published,
            "question_count": question_counts.get(quiz.id, 0),
            "attempt_count": metrics["attempts"],
            "avg_score": metrics["avg_score"],
            "created_at": quiz.created_at.isoformat() if quiz.created_at else None,
        })

    campaign_summaries = []
    for camp in CAMPAIGNS:
        c_quizzes = [q for q in serialized_quizzes if q["campaign_code"] == camp["code"]]
        campaign_summaries.append({
            **camp,
            "quiz_count": len(c_quizzes),
            "published_count": sum(1 for q in c_quizzes if q["is_published"]),
            "question_count": sum(q["question_count"] for q in c_quizzes),
            "attempt_count": sum(q["attempt_count"] for q in c_quizzes),
        })

    return {"success": True, "data": {
        "campaigns": campaign_summaries,
        "quizzes": serialized_quizzes,
        "drafts": [{
            "id": item.id,
            "title": item.title,
            "campaign_code": resolve_campaign_code(item.payload.get("campaign_code"), None, item.payload.get("category", "")),
            "campaign_title": CAMPAIGN_MAP[resolve_campaign_code(item.payload.get("campaign_code"), None, item.payload.get("category", ""))]["title"],
            "category": item.payload.get("category", "Tổng hợp"),
            "question_count": len(item.payload.get("questions", [])),
            "status": item.status,
            "moderation_note": item.moderation_note,
            "updated_at": item.updated_at.isoformat(),
            "submitted_at": item.submitted_at.isoformat() if item.submitted_at else None,
            "approved_quiz_id": item.approved_quiz_id,
        } for item in drafts],
        "published": [q for q in serialized_quizzes if q["is_published"]],
    }}


@app.get("/api/admin/quizzes/{quiz_id}")
def admin_quiz_detail(quiz_id: int, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    quiz = db.get(Quiz, quiz_id)
    if not quiz:
        raise HTTPException(404, "Không tìm thấy bộ đề thi.")
    rows = db.execute(
        select(Question, Answer)
        .join(Answer, Answer.question_id == Question.id)
        .where(Question.quiz_id == quiz.id)
        .order_by(Question.order_no.asc(), Answer.order_no.asc())
    ).all()
    grouped: dict[int, dict] = {}
    for question, answer in rows:
        entry = grouped.setdefault(question.id, {
            "question": question.prompt,
            "context": question.context,
            "explanation": question.explanation,
            "difficulty": question.difficulty or "Cơ bản",
            "choices": [],
            "choice_effects": [],
            "correct_index": 0,
        })
        if answer.is_correct:
            entry["correct_index"] = len(entry["choices"])
        entry["choices"].append(answer.text)
        entry["choice_effects"].append({
            "consequence": answer.consequence or "",
            "risk_points": answer.risk_points,
        })
    meta = campaign_meta(quiz)
    return {"success": True, "data": {
        "id": quiz.id,
        "code": quiz.code,
        "is_core": quiz.code is not None,
        "campaign_code": meta["code"],
        "campaign_title": meta["title"],
        "title": quiz.title,
        "category": quiz.category,
        "description": quiz.description,
        "is_published": quiz.is_published,
        "questions": list(grouped.values()),
    }}


@app.post("/api/admin/quizzes", status_code=201)
def admin_create_quiz(data: AdminQuizInput, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    if data.is_published and len(data.questions) < 3:
        raise HTTPException(422, "Bộ đề xuất bản cần có ít nhất 3 câu hỏi.")
    payload = data.model_dump()
    quiz = create_quiz(db, payload, created_by=admin.id, code=None, is_published=data.is_published)
    db.commit()
    return {
        "success": True,
        "message": "Đã tạo bộ đề thi cho chiến dịch.",
        "data": {"quiz_id": quiz.id, "is_published": quiz.is_published},
    }


@app.put("/api/admin/quizzes/{quiz_id}")
def admin_update_quiz(quiz_id: int, data: AdminQuizInput, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    quiz = db.get(Quiz, quiz_id)
    if not quiz:
        raise HTTPException(404, "Không tìm thấy bộ đề thi.")
    if data.is_published and len(data.questions) < 3:
        raise HTTPException(422, "Bộ đề đang hiển thị cần có ít nhất 3 câu hỏi.")
    c_code = resolve_campaign_code(data.campaign_code, quiz.code, data.category)
    if quiz.code is not None and quiz.code in CAMPAIGN_MAP:
        c_code = quiz.code
    quiz.title = data.title
    quiz.campaign_code = c_code
    quiz.category = data.category or CAMPAIGN_MAP[c_code]["topic"]
    quiz.description = data.description
    quiz.is_published = data.is_published
    sync_quiz_questions(db, quiz, [q.model_dump() for q in data.questions])
    db.commit()
    return {"success": True, "message": "Đã lưu cập nhật bộ đề thi.", "data": {"quiz_id": quiz.id}}


@app.patch("/api/admin/quizzes/{quiz_id}/status")
def admin_toggle_quiz_status(
    quiz_id: int,
    data: QuizPublishStatusInput,
    db: Session = Depends(get_db),
    admin: User = Depends(quiz_reviewer),
):
    quiz = db.get(Quiz, quiz_id)
    if not quiz:
        raise HTTPException(404, "Không tìm thấy bộ đề thi.")
    if data.is_published:
        q_count = db.scalar(select(func.count(Question.id)).where(Question.quiz_id == quiz.id)) or 0
        if q_count < 3:
            raise HTTPException(422, "Bộ đề cần có ít nhất 3 câu hỏi trước khi mở cho người chơi.")
    quiz.is_published = data.is_published
    db.commit()
    return {
        "success": True,
        "message": "Đã mở bộ đề trong Chiến dịch." if quiz.is_published else "Đã tạm ẩn bộ đề khỏi Chiến dịch.",
        "data": {"id": quiz.id, "is_published": quiz.is_published},
    }


@app.post("/api/admin/quizzes/{quiz_id}/duplicate", status_code=201)
def admin_duplicate_quiz(quiz_id: int, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    source_resp = admin_quiz_detail(quiz_id, db, admin)
    source = source_resp["data"]
    clone_payload = {
        "title": f"{source['title']} (Đề mở rộng)"[:180],
        "campaign_code": source["campaign_code"],
        "category": source["category"],
        "description": source["description"],
        "questions": source["questions"],
    }
    cloned = create_quiz(db, clone_payload, created_by=admin.id, code=None, is_published=False)
    db.commit()
    return {
        "success": True,
        "message": "Đã nhân bản bộ đề (đang ở trạng thái Tạm ẩn để bạn chỉnh sửa).",
        "data": {"quiz_id": cloned.id},
    }


@app.delete("/api/admin/quizzes/{quiz_id}")
def admin_delete_quiz(quiz_id: int, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    quiz = db.get(Quiz, quiz_id)
    if not quiz:
        raise HTTPException(404, "Không tìm thấy bộ đề thi.")
    db.delete(quiz)
    db.commit()
    return {"success": True, "message": "Đã xóa bộ đề thi."}


@app.post("/api/admin/drafts/{draft_id}/publish")
def publish_admin_draft(draft_id: int, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    draft = owned_draft_for_update(db, draft_id, admin.id)
    if draft.status not in EDITABLE_DRAFT_STATUSES:
        raise HTTPException(409, "Bản đề này không còn ở trạng thái bản nháp.")
    validated = validate_publishable_draft(draft)
    quiz = create_quiz(db, validated.model_dump(), created_by=admin.id, code=None)
    draft.status = "approved"
    draft.approved_quiz_id = quiz.id
    draft.moderation_note = "Quản trị viên đã đăng bộ đề."
    db.commit()
    return {"success": True, "message": "Đã đăng bộ đề. Người chơi có thể thấy trong Chiến dịch.", "data": {"quiz_id": quiz.id}}


# ---------------------------------- Admin review inbox ----------------------------------

def pending_review_for_update(db: Session, draft_id: int) -> Draft:
    draft = db.scalar(select(Draft).where(Draft.id == draft_id).with_for_update())
    if not draft or draft.status != DRAFT_PENDING_ADMIN_REVIEW:
        raise HTTPException(404, "Không tìm thấy bộ đề đang chờ duyệt.")
    return draft


@app.get("/api/admin/inbox")
def admin_inbox(db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    rows = db.execute(
        select(Draft, User)
        .join(User, User.id == Draft.user_id)
        .where(Draft.status == DRAFT_PENDING_ADMIN_REVIEW)
        .order_by(Draft.submitted_at.asc(), Draft.id.asc())
    ).all()
    items = []
    for draft, author in rows:
        campaign_code = resolve_campaign_code(draft.payload.get("campaign_code"), None, draft.payload.get("category", ""))
        items.append({
            "id": draft.id,
            "title": draft.title,
            "category": draft.payload.get("category", "Tổng hợp"),
            "campaign_code": campaign_code,
            "campaign_title": CAMPAIGN_MAP[campaign_code]["title"],
            "question_count": len(draft.payload.get("questions", [])),
            "author": author.display_name,
            "email": author.email,
            "submitted_at": draft.submitted_at.isoformat() if draft.submitted_at else None,
            "payload": draft.payload,
        })
    return {"success": True, "data": items}


@app.post("/api/admin/inbox/{draft_id}/approve")
def approve_submission(draft_id: int, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    draft = pending_review_for_update(db, draft_id)
    validated = validate_publishable_draft(draft)
    quiz = create_quiz(db, validated.model_dump(), created_by=draft.user_id, code=None, is_published=True)
    draft.status = "approved"
    draft.approved_quiz_id = quiz.id
    draft.moderation_note = "Quản trị viên cấp cao đã duyệt và mở bộ đề."
    db.commit()
    return {"success": True, "message": "Đã duyệt và mở bộ đề trong Chiến dịch.", "data": {"quiz_id": quiz.id}}


@app.post("/api/admin/inbox/{draft_id}/reject")
def reject_submission(draft_id: int, data: RejectInput, db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    reason = data.reason.strip()
    if len(reason) < 3:
        raise HTTPException(422, "Hãy ghi lý do chỉnh sửa có ít nhất 3 ký tự.")
    draft = pending_review_for_update(db, draft_id)
    draft.status = "rejected"
    draft.moderation_note = reason
    db.commit()
    return {"success": True, "message": "Đã trả bộ đề về cho người tạo kèm lý do."}


@app.get("/api/admin/summary")
def admin_summary(db: Session = Depends(get_db), admin: User = Depends(quiz_reviewer)):
    return {"success": True, "data": {
        "pending": db.scalar(
            select(func.count(Draft.id))
            .where(Draft.status == DRAFT_PENDING_ADMIN_REVIEW)
        ) or 0,
        "published": db.scalar(select(func.count(Quiz.id)).where(Quiz.is_published.is_(True))) or 0,
        "total_quizzes": db.scalar(select(func.count(Quiz.id))) or 0,
        "campaigns": len(CAMPAIGNS),
        "players": db.scalar(select(func.count(User.id)).where(User.role == ROLE_PLAYER)) or 0,
        "admins": db.scalar(select(func.count(User.id)).where(User.role.in_(ADMIN_ROLES))) or 0,
    }}


@app.get("/api/admin/feedback")
def admin_feedback(
    db: Session = Depends(get_db),
    admin: User = Depends(admin_user),
    offset: int = Query(default=0, ge=0),
    page_size: int = Query(default=20, ge=1, le=50),
    difficulty: FeedbackDifficulty | None = None,
):
    query = (
        select(QuizFeedback, Quiz.id, Quiz.title, User.display_name)
        .join(Attempt, Attempt.id == QuizFeedback.attempt_id)
        .join(Quiz, Quiz.id == Attempt.quiz_id)
        .join(User, User.id == Attempt.user_id)
        .order_by(QuizFeedback.updated_at.desc(), QuizFeedback.attempt_id.desc())
        .offset(offset)
        .limit(page_size + 1)
    )
    if difficulty is not None:
        query = query.where(QuizFeedback.difficulty == difficulty)
    rows = db.execute(query).all()
    counts = {"easy": 0, "medium": 0, "hard": 0}
    counts.update(db.execute(
        select(QuizFeedback.difficulty, func.count()).group_by(QuizFeedback.difficulty)
    ).tuples().all())
    total_filtered = int(counts[difficulty]) if difficulty is not None else int(sum(counts.values()))
    return {"success": True, "data": {
        "items": [{
            "attempt_id": feedback.attempt_id,
            "quiz_id": quiz_id,
            "quiz_title": quiz_title,
            "display_name": display_name,
            **feedback_payload(feedback),
        } for feedback, quiz_id, quiz_title, display_name in rows[:page_size]],
        "has_more": len(rows) > page_size,
        "total": total_filtered,
        "page_size": page_size,
        "counts": counts,
    }}


# ---------------------------------- Admin team & user management ----------------------------------

@app.get("/api/admin/users")
def list_users(
    db: Session = Depends(get_db),
    admin: User = Depends(admin_user),
    offset: int = Query(default=0, ge=0),
    q: str = Query(default="", max_length=255),
    role_filter: str = Query(default="", max_length=30),
):
    page_size = 20
    role_counts = {ROLE_SUPER_ADMIN: 0, ROLE_ADMIN: 0, ROLE_PLAYER: 0}
    for role_name, count_val in db.execute(select(User.role, func.count(User.id)).group_by(User.role)).all():
        role_counts[role_name] = int(count_val)

    accounts = select(User)
    if role_filter == "admins":
        accounts = accounts.where(User.role.in_([ROLE_SUPER_ADMIN, ROLE_ADMIN]))
    elif role_filter in {ROLE_PLAYER, ROLE_ADMIN, ROLE_SUPER_ADMIN}:
        accounts = accounts.where(User.role == role_filter)

    if keyword := q.strip():
        accounts = accounts.where(or_(
            User.email.icontains(keyword, autoescape=True),
            User.display_name.icontains(keyword, autoescape=True),
        ))

    role_rank = case(
        (User.role == ROLE_SUPER_ADMIN, 0),
        (User.role == ROLE_ADMIN, 1),
        else_=2,
    )
    accounts = accounts.order_by(role_rank.asc(), User.id.asc()).offset(offset).limit(page_size + 1)
    users = db.scalars(accounts).all()
    return {"success": True, "data": {
        "items": [user_payload(user) for user in users[:page_size]],
        "has_more": len(users) > page_size,
        "counts": role_counts,
        "can_manage": admin.role == ROLE_SUPER_ADMIN,
    }}


@app.post("/api/admin/users", status_code=201)
def create_admin_account(
    data: AdminCreateUserInput,
    db: Session = Depends(get_db),
    admin: User = Depends(super_admin_user),
):
    existing = db.scalar(select(User).where(User.email == data.email))
    if existing:
        if existing.role == ROLE_PLAYER:
            raise HTTPException(
                409,
                "Email này đã thuộc về một tài khoản người chơi. Hãy chuyển sang tab Người chơi và cấp quyền quản trị cho tài khoản đó.",
            )
        raise HTTPException(409, "Email này đã thuộc về một quản trị viên khác.")
    new_admin = User(
        email=data.email,
        display_name=data.display_name,
        password_hash=hash_password(data.password),
        role=data.role,
    )
    db.add(new_admin)
    try:
        db.commit()
        db.refresh(new_admin)
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Email này đã được sử dụng.")
    return {"success": True, "message": "Đã tạo tài khoản quản trị viên mới.", "data": user_payload(new_admin)}


@app.patch("/api/admin/users/{user_id}")
def update_admin_account(
    user_id: int,
    data: AdminUpdateUserInput,
    db: Session = Depends(get_db),
    admin: User = Depends(super_admin_user),
):
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if not user:
        raise HTTPException(404, "Không tìm thấy tài khoản.")
    if data.role is not None and data.role != user.role:
        if user.id == admin.id and data.role != ROLE_SUPER_ADMIN:
            raise HTTPException(400, "Bạn không thể tự hạ quyền của tài khoản đang đăng nhập.")
        if user.role == ROLE_SUPER_ADMIN and data.role != ROLE_SUPER_ADMIN:
            super_count = db.scalar(select(func.count(User.id)).where(User.role == ROLE_SUPER_ADMIN)) or 0
            if super_count <= 1:
                raise HTTPException(409, "Hệ thống cần giữ ít nhất một Quản trị viên cấp cao.")
        user.role = data.role
    if data.display_name is not None:
        user.display_name = data.display_name
    if data.password is not None:
        user.password_hash = hash_password(data.password)
    db.commit()
    return {"success": True, "message": "Đã cập nhật thông tin tài khoản.", "data": user_payload(user)}


@app.patch("/api/admin/users/{user_id}/role")
def change_user_role(
    user_id: int,
    data: UserRoleInput,
    db: Session = Depends(get_db),
    admin: User = Depends(super_admin_user),
):
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if not user:
        raise HTTPException(404, "Không tìm thấy tài khoản.")
    if user.id == admin.id and data.role != ROLE_SUPER_ADMIN:
        raise HTTPException(400, "Bạn không thể tự hạ quyền của tài khoản đang đăng nhập.")
    if user.role == ROLE_SUPER_ADMIN and data.role != ROLE_SUPER_ADMIN:
        super_count = db.scalar(select(func.count(User.id)).where(User.role == ROLE_SUPER_ADMIN)) or 0
        if super_count <= 1:
            raise HTTPException(409, "Hệ thống cần giữ ít nhất một Quản trị viên cấp cao.")
    user.role = data.role
    db.commit()
    return {"success": True, "message": "Đã cập nhật vai trò.", "data": user_payload(user)}


@app.delete("/api/admin/users/{user_id}")
def delete_admin_account(
    user_id: int,
    db: Session = Depends(get_db),
    admin: User = Depends(super_admin_user),
):
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if not user:
        raise HTTPException(404, "Không tìm thấy tài khoản.")
    if user.id == admin.id:
        raise HTTPException(400, "Không thể xóa tài khoản đang đăng nhập.")
    if user.role == ROLE_PLAYER:
        raise HTTPException(403, "Không hỗ trợ xóa tài khoản người chơi.")
    if user.role == ROLE_SUPER_ADMIN:
        raise HTTPException(403, "Hãy chuyển vai trò về Quản trị viên thường trước khi xóa.")
    db.delete(user)
    db.commit()
    return {"success": True, "message": "Đã xóa tài khoản quản trị viên."}
