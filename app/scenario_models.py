from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint, DateTime, ForeignKey, Index, Integer, String,
    UniqueConstraint, Uuid, func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base


class ScenarioRun(Base):
    __tablename__ = "cs_scenario_runs"
    __table_args__ = (
        UniqueConstraint("user_id", "client_key", name="uq_cs_scenario_runs_user_client_key"),
        CheckConstraint("score BETWEEN 0 AND 100", name="ck_cs_scenario_runs_score"),
        CheckConstraint("risk >= 0", name="ck_cs_scenario_runs_risk"),
        CheckConstraint(
            "jsonb_typeof(choices) = 'array' AND jsonb_array_length(choices) BETWEEN 1 AND 20",
            name="ck_cs_scenario_runs_choices",
        ),
        CheckConstraint("jsonb_typeof(dimensions) = 'object'", name="ck_cs_scenario_runs_dimensions"),
        CheckConstraint("jsonb_typeof(history) = 'array'", name="ck_cs_scenario_runs_history"),
        Index("ix_cs_scenario_runs_user_created", "user_id", "created_at", "id"),
        Index("ix_cs_scenario_runs_scoreboard", "scenario_code", "user_id", "score"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("cs_users.id", ondelete="CASCADE"))
    client_key: Mapped[UUID] = mapped_column(Uuid)
    scenario_code: Mapped[str] = mapped_column(String(80))
    scenario_title: Mapped[str] = mapped_column(String(180))
    choices: Mapped[list] = mapped_column(JSONB)
    score: Mapped[int] = mapped_column(Integer)
    risk: Mapped[int] = mapped_column(Integer)
    dimensions: Mapped[dict] = mapped_column(JSONB)
    history: Mapped[list] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ScenarioReview(Base):
    __tablename__ = "cs_scenario_reviews"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("cs_users.id", ondelete="CASCADE"), primary_key=True,
    )
    scenario_code: Mapped[str] = mapped_column(String(80), primary_key=True)
    node_id: Mapped[str] = mapped_column(String(80), primary_key=True)
    reviewed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
