from datetime import datetime, timezone
from sqlalchemy import (
    Boolean, CheckConstraint, DateTime, ForeignKey, Integer, String, Text, JSON, Index, func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


ROLE_PLAYER = "player"
ROLE_ADMIN = "admin"
ROLE_SUPER_ADMIN = "super_admin"
ADMIN_ROLES = frozenset({ROLE_ADMIN, ROLE_SUPER_ADMIN})


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "cs_users"
    __table_args__ = (CheckConstraint("role IN ('player', 'admin', 'super_admin')", name="ck_cs_users_role"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True)
    display_name: Mapped[str] = mapped_column(String(80))
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default=ROLE_PLAYER, server_default=ROLE_PLAYER, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Quiz(Base):
    __tablename__ = "cs_quizzes"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str | None] = mapped_column(String(80), unique=True, nullable=True)
    campaign_code: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(180))
    category: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text, default="")
    is_published: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("cs_users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Question(Base):
    __tablename__ = "cs_questions"
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    quiz_id: Mapped[int] = mapped_column(ForeignKey("cs_quizzes.id", ondelete="CASCADE"), index=True)
    prompt: Mapped[str] = mapped_column(Text)
    context: Mapped[str] = mapped_column(Text, default="")
    explanation: Mapped[str] = mapped_column(Text, default="")
    difficulty: Mapped[str] = mapped_column(String(30), default="Cơ bản")
    order_no: Mapped[int] = mapped_column(Integer, default=1)


class Answer(Base):
    __tablename__ = "cs_answers"
    __table_args__ = (
        CheckConstraint("risk_points BETWEEN 0 AND 100", name="ck_cs_answers_risk_points"),
    )
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    question_id: Mapped[int] = mapped_column(ForeignKey("cs_questions.id", ondelete="CASCADE"), index=True)
    text: Mapped[str] = mapped_column(Text)
    is_correct: Mapped[bool] = mapped_column(Boolean, default=False)
    order_no: Mapped[int] = mapped_column(Integer, default=1)
    consequence: Mapped[str | None] = mapped_column(Text)
    risk_points: Mapped[int | None] = mapped_column(Integer)
    dimension_costs: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class Attempt(Base):
    __tablename__ = "cs_attempts"
    __table_args__ = (Index("ix_cs_attempts_user_created", "user_id", "created_at"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("cs_users.id", ondelete="CASCADE"), index=True)
    quiz_id: Mapped[int] = mapped_column(ForeignKey("cs_quizzes.id", ondelete="CASCADE"), index=True)
    correct_count: Mapped[int] = mapped_column(Integer, default=0)
    total_count: Mapped[int] = mapped_column(Integer, default=0)
    score: Mapped[int] = mapped_column(Integer, default=0)
    risk_score: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    dimensions: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    is_branching: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true")
    elapsed_seconds: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class QuizFeedback(Base):
    __tablename__ = "cs_quiz_feedback"
    __table_args__ = (
        CheckConstraint("difficulty IN ('easy', 'medium', 'hard')", name="ck_cs_quiz_feedback_difficulty"),
        CheckConstraint("char_length(comment) <= 1000", name="ck_cs_quiz_feedback_comment"),
        Index("ix_cs_quiz_feedback_updated_attempt", "updated_at", "attempt_id"),
    )
    attempt_id: Mapped[int] = mapped_column(
        ForeignKey("cs_attempts.id", ondelete="CASCADE"), primary_key=True
    )
    difficulty: Mapped[str] = mapped_column(String(10))
    comment: Mapped[str] = mapped_column(Text, server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AttemptAnswer(Base):
    __tablename__ = "cs_attempt_answers"
    __table_args__ = (
        CheckConstraint("risk_points BETWEEN 0 AND 100", name="ck_cs_attempt_answers_risk_points"),
    )
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    attempt_id: Mapped[int] = mapped_column(ForeignKey("cs_attempts.id", ondelete="CASCADE"), index=True)
    question_id: Mapped[int] = mapped_column(ForeignKey("cs_questions.id", ondelete="CASCADE"), index=True)
    selected_answer_id: Mapped[int | None] = mapped_column(ForeignKey("cs_answers.id", ondelete="SET NULL"), nullable=True)
    is_correct: Mapped[bool] = mapped_column(Boolean, default=False)
    step_order: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    selected_answer_text: Mapped[str | None] = mapped_column(Text)
    consequence: Mapped[str | None] = mapped_column(Text)
    risk_points: Mapped[int | None] = mapped_column(Integer)
    dimension_costs: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class QuizMistakeReview(Base):
    __tablename__ = "cs_mistake_reviews"
    user_id: Mapped[int] = mapped_column(ForeignKey("cs_users.id", ondelete="CASCADE"), primary_key=True)
    question_id: Mapped[int] = mapped_column(ForeignKey("cs_questions.id", ondelete="CASCADE"), primary_key=True)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, server_default=func.now())


class Draft(Base):
    __tablename__ = "cs_drafts"
    __table_args__ = (Index("ix_cs_drafts_status_created", "status", "created_at"),)
    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("cs_users.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(180))
    status: Mapped[str] = mapped_column(String(20), default="draft", index=True)
    payload: Mapped[dict] = mapped_column(JSON)
    moderation_note: Mapped[str] = mapped_column(Text, default="")
    approved_quiz_id: Mapped[int | None] = mapped_column(ForeignKey("cs_quizzes.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
