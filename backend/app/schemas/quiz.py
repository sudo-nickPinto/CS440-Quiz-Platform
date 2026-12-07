from datetime import datetime
from enum import Enum

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    field_validator,
    model_validator,
)

from app.models.quiz import (
    CollaboratorPermission,
    QuestionType,
    QuizStatus,
    QuizVisibility,
)
from app.models.quiz_submission import SubmissionStatus
from app.schemas.pagination import PageInfo


class QuizRequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AnswerChoiceCreate(QuizRequestModel):
    choice_text: str = Field(max_length=500)
    is_correct: bool = False

    @field_validator("choice_text")
    @classmethod
    def choice_text_must_not_be_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Choice text must not be blank.")
        return value


class QuestionCreate(QuizRequestModel):
    question_text: str
    explanation: str | None = Field(default=None, max_length=5000)
    time_limit_seconds: int = Field(default=20, ge=1, le=65_535)
    base_points: int = Field(default=1000, ge=1, le=4_294_967_295)
    choices: list[AnswerChoiceCreate] = Field(min_length=2, max_length=255)

    @field_validator("question_text")
    @classmethod
    def question_text_must_not_be_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Question text must not be blank.")
        return value

    @field_validator("explanation")
    @classmethod
    def normalize_explanation(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def must_have_a_correct_choice(self) -> "QuestionCreate":
        if not any(choice.is_correct for choice in self.choices):
            raise ValueError("Each question must have at least one correct choice.")
        return self


class QuestionUpdate(QuestionCreate):
    expected_revision: int = Field(ge=1, strict=True)


class QuizResultsLockUpdate(QuizRequestModel):
    # StrictBool: "false" or 0 must not lock or unlock by accident.
    locked: StrictBool


class QuizResultsLockResponse(BaseModel):
    quiz_id: int
    class_id: int
    results_locked: bool


class QuizDefaultTimeUpdate(QuizRequestModel):
    time_limit_seconds: int = Field(ge=1, le=65_535)
    question_ids: list[int] = Field(min_length=1, max_length=65_535)

    @field_validator("question_ids")
    @classmethod
    def question_ids_must_be_unique(cls, value: list[int]) -> list[int]:
        if any(question_id < 1 for question_id in value):
            raise ValueError("Question IDs must be positive integers.")
        if len(value) != len(set(value)):
            raise ValueError("Question IDs must be unique.")
        return value


class QuizCreate(QuizRequestModel):
    title: str = Field(max_length=200)
    description: str | None = None
    questions: list[QuestionCreate] = Field(min_length=1, max_length=65_535)

    @field_validator("title")
    @classmethod
    def title_must_not_be_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Quiz title must not be blank.")
        return value

    @field_validator("description")
    @classmethod
    def normalize_description(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None

class QuizUpdate(QuizCreate):
    expected_revision: int = Field(ge=1, strict=True)
    return_submission_id: int | None = Field(default=None, gt=0, strict=True)


class QuizPublish(QuizRequestModel):
    expected_revision: int = Field(ge=1, strict=True)


class QuizCollaboratorCreate(QuizRequestModel):
    email: str = Field(max_length=320)
    permission: CollaboratorPermission = CollaboratorPermission.EDITOR

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        value = value.strip().lower()
        if not value or "@" not in value:
            raise ValueError("A valid email address is required.")
        return value


class CollaboratorSuggestion(BaseModel):
    """Someone in the quiz's class the owner could add as an editor."""

    account_id: int
    email: str
    display_name: str
    # Already an editor of this quiz (shown, but can't be added again).
    is_collaborator: bool


class QuizCollaboratorResponse(BaseModel):
    quiz_id: int
    account_id: int
    email: str
    display_name: str
    permission: CollaboratorPermission
    shared_by_id: int
    created_at: datetime


class AnswerChoiceResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    choice_id: int
    choice_order: int
    choice_text: str
    is_correct: bool


class QuestionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    question_id: int
    question_order: int
    question_type: QuestionType
    question_text: str
    explanation: str | None = None
    time_limit_seconds: int
    base_points: int
    revision: int
    choices: list[AnswerChoiceResponse]


class QuestionUpdateResponse(BaseModel):
    quiz_id: int
    quiz_revision: int
    question: QuestionResponse


class QuizDefaultTimeUpdateResponse(BaseModel):
    quiz_id: int
    quiz_revision: int
    time_limit_seconds: int
    questions: list[QuestionResponse]


class QuizVersionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    quiz_version_id: int
    version_number: int
    title: str
    description: str | None
    created_at: datetime
    # Null while the version is still a draft.
    published_at: datetime | None
    questions: list[QuestionResponse]


class QuizHosting(BaseModel):
    """Whether the caller can host the quiz right now, and if not, why.

    reason is a short code (for example "pending_approval") and message is a
    sentence to show next to the Host button.
    """

    can_host: bool
    reason: str | None = None
    message: str | None = None


class QuizContributor(BaseModel):
    """A name to credit on the quiz page. No email: managing collaborators
    (and seeing their addresses) stays with the owner's collaborators API."""

    account_id: int
    display_name: str


class QuizApprovalFeedback(BaseModel):
    status: SubmissionStatus
    decided_by_name: str | None
    rejection_comment: str | None = None


class QuizResponse(BaseModel):
    quiz_id: int
    author_id: int
    # Attribution for anyone allowed to read the quiz (owner, class
    # organizer, active collaborator).
    author_name: str | None = None
    collaborators: list[QuizContributor] = Field(default_factory=list)
    class_id: int | None
    revision: int
    status: QuizStatus
    visibility: QuizVisibility
    created_at: datetime
    updated_at: datetime
    can_edit: bool
    version: QuizVersionResponse
    hosting: QuizHosting | None = None
    approval_feedback: QuizApprovalFeedback | None = None
    # Locked: players see only their score (services/results_lock.py).
    results_locked: bool = False
    # Class organizers may lock and unlock results.
    can_lock_results: bool = False


class QuizListItem(BaseModel):
    quiz_id: int
    author_id: int
    class_id: int | None
    status: QuizStatus
    title: str
    description: str | None
    question_count: int
    created_at: datetime
    hosting: QuizHosting | None = None


class ClassQuizSort(str, Enum):
    UPDATED_AT = "updated_at"
    CREATED_AT = "created_at"
    TITLE = "title"


class QuizAccess(str, Enum):
    OWNER = "OWNER"
    EDITOR = "EDITOR"


class ClassQuizListItem(QuizListItem):
    author_name: str
    version_number: int
    updated_at: datetime
    # How the caller can work on the quiz; null when an organizer sees a
    # quiz they neither own nor collaborate on.
    my_access: QuizAccess | None
    # The newest published version, and where it stands in this class's
    # approval queue (null if it was never submitted). Only an APPROVED
    # newest version can be hosted.
    published_version_id: int | None = None
    approval_status: SubmissionStatus | None = None
    approval_submission_id: int | None = None
    approval_sent_by_me: bool = False
    rejection_comment: str | None = None
    approval_feedback: QuizApprovalFeedback | None = None
    # Display names of the quiz's active collaborators, A to Z.
    collaborator_names: list[str] = Field(default_factory=list)


class ClassQuizListPage(BaseModel):
    class_id: int
    items: list[ClassQuizListItem]
    pagination: PageInfo
