from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import Integer, cast, delete, func, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from desktop_client.scenario_core import evaluate_path, load_scenarios

from .database import get_db
from .models import User
from .scenario_models import ScenarioReview, ScenarioRun
from .security import current_user


router = APIRouter(prefix="/api/scenarios", tags=["Mô phỏng tình huống"])
SCENARIOS = load_scenarios()
Identifier = Annotated[
    str, StringConstraints(min_length=1, max_length=80, pattern=r"^[a-z0-9][a-z0-9_-]*$")
]


class ScenarioRunInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scenario_code: Identifier
    choices: list[Identifier] = Field(min_length=1, max_length=20)
    client_key: UUID


class ScenarioReviewInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reviewed: bool = Field(strict=True)


def run_summary(run: ScenarioRun) -> dict:
    return {
        "id": run.id,
        "scenario_code": run.scenario_code,
        "scenario_title": run.scenario_title,
        "score": run.score,
        "risk": run.risk,
        "dimensions": run.dimensions,
        "created_at": run.created_at.isoformat(),
    }


def saved_run(run: ScenarioRun, data: ScenarioRunInput) -> dict:
    if run.scenario_code != data.scenario_code or run.choices != data.choices:
        raise HTTPException(409, "Mã lượt chơi đã được dùng cho một chuỗi lựa chọn khác.")
    return {
        "success": True,
        "data": {**run_summary(run), "complete": True, "current_node": None, "history": run.history},
    }


@router.get("")
def list_scenarios():
    return {
        "success": True,
        "data": [
            {key: scenario[key] for key in ("code", "title", "theme", "intro")}
            for scenario in SCENARIOS.values()
        ],
    }


@router.post("/runs")
def save_scenario_run(
    data: ScenarioRunInput,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    lookup = select(ScenarioRun).where(
        ScenarioRun.user_id == user.id,
        ScenarioRun.client_key == data.client_key,
    )
    existing = db.scalar(lookup)
    if existing is not None:
        return saved_run(existing, data)

    scenario = SCENARIOS.get(data.scenario_code)
    if scenario is None:
        raise HTTPException(404, "Không tìm thấy tình huống mô phỏng này.")
    try:
        result = evaluate_path(scenario, data.choices, require_complete=True)
    except ValueError:
        raise HTTPException(422, "Chuỗi lựa chọn không hợp lệ hoặc lượt chơi chưa hoàn thành.") from None

    statement = insert(ScenarioRun).values(
        user_id=user.id,
        client_key=data.client_key,
        scenario_code=data.scenario_code,
        scenario_title=scenario["title"],
        choices=data.choices,
        score=result["score"],
        risk=result["risk"],
        dimensions=result["dimensions"],
        history=result["history"],
    ).on_conflict_do_nothing(constraint="uq_cs_scenario_runs_user_client_key")
    inserted = db.scalars(statement.returning(ScenarioRun)).first()
    run = inserted if inserted is not None else db.scalars(lookup).one()
    response = saved_run(run, data)
    db.commit()
    return response


def mistake_entries(user_id: int):
    entries = func.jsonb_array_elements(ScenarioRun.history).table_valued("value").lateral()
    item = entries.c.value
    risk = cast(item.op("->>")("risk"), Integer)
    return (
        select(
            ScenarioRun.id.label("run_id"),
            ScenarioRun.created_at,
            ScenarioRun.scenario_code,
            ScenarioRun.scenario_title,
            item.op("->>")("node_id").label("node_id"),
            item.op("->>")("node_title").label("node_title"),
            item.op("->>")("choice_label").label("choice_label"),
            item.op("->>")("outcome").label("outcome"),
            item.op("->>")("lesson").label("lesson"),
            risk.label("risk"),
        )
        .select_from(ScenarioRun)
        .join(entries, true())
        .where(ScenarioRun.user_id == user_id, risk > 0)
    )


@router.get("/progress")
def scenario_progress(user: User = Depends(current_user), db: Session = Depends(get_db)):
    owner = ScenarioRun.user_id == user.id
    played, average, best = db.execute(
        select(func.count(ScenarioRun.id), func.avg(ScenarioRun.score), func.max(ScenarioRun.score))
        .where(owner)
    ).one()
    per_scenario = db.execute(
        select(ScenarioRun.scenario_code, func.count(ScenarioRun.id), func.max(ScenarioRun.score))
        .where(owner)
        .group_by(ScenarioRun.scenario_code)
    )
    counts = {code: (count, best_score) for code, count, best_score in per_scenario}
    recent = db.scalars(
        select(ScenarioRun)
        .where(owner)
        .order_by(ScenarioRun.created_at.desc(), ScenarioRun.id.desc())
        .limit(10)
    )
    entries = mistake_entries(user.id).subquery()
    distinct_mistakes = select(entries.c.scenario_code, entries.c.node_id).distinct().subquery()
    mistake_count = db.scalar(select(func.count()).select_from(distinct_mistakes))

    return {
        "success": True,
        "data": {
            "played": played,
            "avg_score": round(float(average)) if average is not None else 0,
            "best_score": best if best is not None else 0,
            "recent": [run_summary(run) for run in recent],
            "scenarios": [
                {
                    "code": code,
                    "title": scenario["title"],
                    "played": counts.get(code, (0, 0))[0],
                    "best_score": counts.get(code, (0, 0))[1],
                }
                for code, scenario in SCENARIOS.items()
            ],
            "mistake_count": mistake_count,
        },
    }


@router.get("/mistakes")
def scenario_mistakes(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    offset: int = Query(default=0, ge=0, le=1_000_000),
    limit: int = Query(default=100, ge=1, le=100),
):
    entries = mistake_entries(user.id).subquery()
    partition = (entries.c.scenario_code, entries.c.node_id)
    ranked = select(
        entries,
        func.count().over(partition_by=partition).label("count"),
        func.row_number().over(
            partition_by=partition,
            order_by=(entries.c.created_at.desc(), entries.c.run_id.desc()),
        ).label("position"),
    ).subquery()
    rows = db.execute(
        select(
            ranked.c.scenario_code,
            ranked.c.scenario_title,
            ranked.c.node_id,
            ranked.c.node_title,
            ranked.c.choice_label,
            ranked.c.outcome,
            ranked.c.lesson,
            ranked.c.risk,
            ranked.c.count,
            ScenarioReview.reviewed_at.is_not(None).label("reviewed"),
        )
        .select_from(ranked)
        .outerjoin(
            ScenarioReview,
            (ScenarioReview.user_id == user.id)
            & (ScenarioReview.scenario_code == ranked.c.scenario_code)
            & (ScenarioReview.node_id == ranked.c.node_id),
        )
        .where(ranked.c.position == 1)
        .order_by(ranked.c.created_at.desc(), ranked.c.run_id.desc(), ranked.c.node_id)
        .offset(offset)
        .limit(limit)
    ).mappings()
    return {"success": True, "data": [dict(row) for row in rows]}


@router.put("/mistakes/{scenario_code}/{node_id}")
def set_scenario_review(
    scenario_code: Identifier,
    node_id: Identifier,
    data: ScenarioReviewInput,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    entries = mistake_entries(user.id).subquery()
    matching = select(entries.c.run_id).where(
        entries.c.scenario_code == scenario_code, entries.c.node_id == node_id,
    ).exists()
    if not db.scalar(select(matching)):
        raise HTTPException(404, "Không tìm thấy lỗi này trong các lượt chơi của bạn.")

    key = {"user_id": user.id, "scenario_code": scenario_code, "node_id": node_id}
    if data.reviewed:
        db.execute(insert(ScenarioReview).values(**key).on_conflict_do_nothing())
    else:
        db.execute(delete(ScenarioReview).filter_by(**key))
    db.commit()
    return {"success": True, "data": {"reviewed": data.reviewed}}


@router.get("/leaderboard")
def scenario_leaderboard(
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
    limit: int = Query(default=50, ge=1, le=100),
):
    best = (
        select(
            ScenarioRun.user_id,
            ScenarioRun.scenario_code,
            func.max(ScenarioRun.score).label("best_score"),
        )
        .where(ScenarioRun.scenario_code.in_(SCENARIOS.keys()))
        .group_by(ScenarioRun.user_id, ScenarioRun.scenario_code)
        .subquery()
    )
    totals = (
        select(
            best.c.user_id,
            func.sum(best.c.best_score).label("score"),
            func.count().label("played"),
        )
        .group_by(best.c.user_id)
        .subquery()
    )
    rows = db.execute(
        select(
            func.rank().over(order_by=totals.c.score.desc()).label("rank"),
            User.display_name,
            totals.c.score,
            totals.c.played,
        )
        .join(User, User.id == totals.c.user_id)
        .order_by(totals.c.score.desc(), totals.c.played.desc(), User.id)
        .limit(limit)
    ).mappings()
    return {"success": True, "data": [dict(row) for row in rows]}
