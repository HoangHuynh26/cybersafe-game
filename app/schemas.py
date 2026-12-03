from typing import Annotated, Literal, Optional
from pydantic import BaseModel, Field, StringConstraints, field_validator


class RegisterInput(BaseModel):
    email: str = Field(min_length=5, max_length=255)
    display_name: str = Field(min_length=2, max_length=80)
    password: str = Field(min_length=8, max_length=128)

    @field_validator("email")
    @classmethod
    def normalise_email(cls, value: str) -> str:
        value = value.strip().lower()
        if "@" not in value or "." not in value.rsplit("@", 1)[-1]:
            raise ValueError("Email chưa đúng định dạng.")
        return value

    @field_validator("display_name")
    @classmethod
    def normalise_name(cls, value: str) -> str:
        return " ".join(value.split())


class LoginInput(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=128)


class UserRoleInput(BaseModel):
    role: Literal["player", "admin", "super_admin"]


class AdminCreateUserInput(BaseModel):
    email: str = Field(min_length=5, max_length=255)
    display_name: str = Field(min_length=2, max_length=80)
    password: str = Field(min_length=8, max_length=128)
    role: Literal["admin", "super_admin"] = "admin"

    @field_validator("email")
    @classmethod
    def normalise_email(cls, value: str) -> str:
        value = value.strip().lower()
        if "@" not in value or "." not in value.rsplit("@", 1)[-1]:
            raise ValueError("Email chưa đúng định dạng.")
        return value

    @field_validator("display_name")
    @classmethod
    def normalise_name(cls, value: str) -> str:
        return " ".join(value.split())


class AdminUpdateUserInput(BaseModel):
    display_name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    password: Optional[str] = Field(default=None, min_length=8, max_length=128)
    role: Optional[Literal["player", "admin", "super_admin"]] = None

    @field_validator("display_name")
    @classmethod
    def normalise_optional_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = " ".join(value.split())
        if len(cleaned) < 2:
            raise ValueError("Tên hiển thị cần ít nhất 2 ký tự.")
        return cleaned


class ChoiceEffectInput(BaseModel):
    consequence: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1500)] = ""
    risk_points: int | None = Field(default=None, ge=0, le=100, strict=True)

    @field_validator("consequence")
    @classmethod
    def validate_consequence(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Hậu quả chứa ký tự không hợp lệ.")
        return value


class QuestionInput(BaseModel):
    question: str = Field(min_length=5, max_length=1600)
    context: str = Field(default="", max_length=3000)
    choices: list[str] = Field(min_length=4, max_length=4)
    choice_effects: list[ChoiceEffectInput] | None = Field(default=None, min_length=4, max_length=4)
    correct_index: int = Field(ge=0, le=3)
    explanation: str = Field(min_length=5, max_length=2000)
    difficulty: str = Field(default="Cơ bản", max_length=30)

    @field_validator("choices")
    @classmethod
    def validate_choices(cls, values: list[str]) -> list[str]:
        values = [" ".join(v.split()) for v in values]
        if any(len(v) < 1 or len(v) > 600 for v in values):
            raise ValueError("Mỗi đáp án cần có từ 1 đến 600 ký tự.")
        if len({v.casefold() for v in values}) != 4:
            raise ValueError("Bốn đáp án phải khác nhau.")
        return values


class DraftPayload(BaseModel):
    title: str = Field(min_length=3, max_length=180)
    campaign_code: str = Field(default="canh-giac-lua-dao", max_length=80)
    category: str = Field(default="Do người chơi tạo", max_length=120)
    description: str = Field(default="", max_length=2000)
    questions: list[QuestionInput] = Field(min_length=1, max_length=50)

    @field_validator("title", "category", "campaign_code")
    @classmethod
    def trim_text(cls, value: str) -> str:
        return " ".join(value.split())


class AdminQuizInput(DraftPayload):
    is_published: bool = True


class QuizPublishStatusInput(BaseModel):
    is_published: bool


class AttemptSelection(BaseModel):
    question_id: int
    answer_id: Optional[int] = None


class AttemptInput(BaseModel):
    quiz_id: int
    answers: list[AttemptSelection]
    elapsed_seconds: int = Field(default=0, ge=0, le=86400)
    branching: bool = False


FeedbackDifficulty = Literal["easy", "medium", "hard"]


class QuizFeedbackInput(BaseModel):
    difficulty: FeedbackDifficulty
    comment: Annotated[str, StringConstraints(strip_whitespace=True, max_length=1000)] = ""

    @field_validator("comment")
    @classmethod
    def validate_comment(cls, value: str) -> str:
        if "\x00" in value:
            raise ValueError("Góp ý chứa ký tự không hợp lệ.")
        return value


class RejectInput(BaseModel):
    reason: str = Field(min_length=3, max_length=1000)


class AnswerCheckInput(BaseModel):
    question_id: int
    answer_id: int


class MistakeReviewInput(BaseModel):
    reviewed: bool = Field(strict=True)
