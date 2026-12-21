from pydantic import BaseModel, Field, ConfigDict


class RegistrationInput(BaseModel):
    username: str = Field(min_length=5, max_length=12)
    password: str = Field(min_length=8, max_length=128, repr=False)


class Player(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str
    username: str = Field(min_length=5, max_length=12)
    normalized_username: str | None = None
    password_hash: str = Field(repr=False)
    games_played: int = Field(default=0, ge=0)
    total_score: int = Field(default=0, ge=0)
    registration_operation_id: str | None = None
