from collections.abc import Iterable
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import Numeric, cast, func, select
from sqlalchemy.orm import Session

from .database import get_db
from .models import ROLE_PLAYER, Attempt, Quiz, User
from .security import current_user


def create_campaign_ranking_router(campaign_codes: Iterable[str]) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["Chiến dịch"])
    codes = tuple(campaign_codes)

    @router.get("/leaderboard")
    def campaign_leaderboard(
        user: User = Depends(current_user),
        db: Session = Depends(get_db),
        campaign: str = Query(default="all", max_length=80),
        metric: Literal["avg", "best"] = Query(default="avg"),
        limit: int = Query(default=50, ge=1, le=100),
    ):
        """Rank players overall by average score or within a specific campaign."""
        campaign_col = func.coalesce(Quiz.campaign_code, Quiz.code)
        selected_campaign = campaign.strip() if campaign else "all"
        if selected_campaign not in ("", "all") and selected_campaign not in codes:
            raise HTTPException(404, "Không tìm thấy chiến dịch xếp hạng này.")

        filters = [
            campaign_col.in_(codes),
            Attempt.total_count > 0,
            Attempt.score.between(0, 100),
        ]
        is_single_campaign = selected_campaign not in ("", "all")
        if is_single_campaign:
            filters.append(campaign_col == selected_campaign)

        avg_expr = func.round(cast(func.avg(Attempt.score), Numeric), 1)
        best_expr = func.max(Attempt.score)
        attempts_expr = func.count(Attempt.id)
        campaigns_expr = func.count(func.distinct(campaign_col))
        quizzes_expr = func.count(func.distinct(Attempt.quiz_id))
        correct_expr = func.coalesce(func.sum(Attempt.correct_count), 0)
        total_q_expr = func.coalesce(func.sum(Attempt.total_count), 0)
        elapsed_expr = func.round(cast(func.avg(Attempt.elapsed_seconds), Numeric), 0)

        aggregated = (
            select(
                Attempt.user_id.label("user_id"),
                avg_expr.label("avg_score"),
                best_expr.label("best_score"),
                attempts_expr.label("attempt_count"),
                campaigns_expr.label("campaigns_played"),
                quizzes_expr.label("quizzes_played"),
                correct_expr.label("correct_total"),
                total_q_expr.label("question_total"),
                elapsed_expr.label("avg_elapsed"),
            )
            .select_from(Attempt)
            .join(Quiz, Quiz.id == Attempt.quiz_id)
            .where(*filters)
            .group_by(Attempt.user_id)
            .subquery()
        )

        primary_col = aggregated.c.best_score if (is_single_campaign and metric == "best") else aggregated.c.avg_score
        secondary_col = aggregated.c.avg_score if (is_single_campaign and metric == "best") else aggregated.c.best_score

        rank_order = (
            primary_col.desc(),
            secondary_col.desc(),
            aggregated.c.campaigns_played.desc(),
            aggregated.c.attempt_count.desc(),
            aggregated.c.avg_elapsed.asc(),
        )

        ranked = (
            select(
                func.rank().over(order_by=rank_order).label("rank"),
                User.id.label("user_id"),
                User.display_name.label("display_name"),
                aggregated.c.avg_score,
                aggregated.c.best_score,
                aggregated.c.attempt_count,
                aggregated.c.campaigns_played,
                aggregated.c.quizzes_played,
                aggregated.c.correct_total,
                aggregated.c.question_total,
                aggregated.c.avg_elapsed,
            )
            .select_from(aggregated)
            .join(User, User.id == aggregated.c.user_id)
            .where(User.role == ROLE_PLAYER)
            .order_by(*rank_order, User.id.asc())
            .subquery()
        )

        total_players = db.scalar(select(func.count()).select_from(ranked)) or 0
        top_rows = db.execute(select(ranked).limit(limit)).mappings().all()
        my_row = db.execute(select(ranked).where(ranked.c.user_id == user.id)).mappings().first()

        def serialize(row) -> dict:
            avg_val = float(row["avg_score"] or 0)
            q_total = int(row["question_total"] or 0)
            c_total = int(row["correct_total"] or 0)
            return {
                "rank": int(row["rank"]),
                "user_id": int(row["user_id"]),
                "display_name": row["display_name"],
                "is_me": int(row["user_id"]) == user.id,
                "avg_score": int(avg_val) if avg_val.is_integer() else round(avg_val, 1),
                "best_score": int(row["best_score"] or 0),
                "score": int(row["best_score"] or 0) if (is_single_campaign and metric == "best") else (int(avg_val) if avg_val.is_integer() else round(avg_val, 1)),
                "attempt_count": int(row["attempt_count"] or 0),
                "campaigns_played": int(row["campaigns_played"] or 0),
                "quizzes_played": int(row["quizzes_played"] or 0),
                "accuracy_pct": round((c_total / q_total) * 100) if q_total else 0,
                "avg_elapsed": int(row["avg_elapsed"] or 0),
            }

        return {
            "success": True,
            "data": {
                "scope": selected_campaign if is_single_campaign else "all",
                "metric": metric if is_single_campaign else "avg",
                "total_players": int(total_players),
                "my_rank": serialize(my_row) if my_row else None,
                "items": [serialize(row) for row in top_rows],
            },
        }

    return router
