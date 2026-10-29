from pydantic import BaseModel, field_validator


class Player(BaseModel):
    id: str
    username: str
    password: str
    games_played: int
    total_score: int

    @classmethod
    def from_dict(cls, data: dict):
        return cls(
            id=data.get("id"),
            username=data.get("username"),
            password=data.get("password"),
            games_played=data.get("games_played", 0),
            total_score=data.get("total_score", 0)
        )

    @field_validator('username')
    @classmethod
    def username_validator(cls, v):
        if not v or len(v) < 5 or len(v) > 12:
            raise ValueError('Username must be between 5 and 12 characters long')
        return v

    @field_validator('password')
    @classmethod
    def password_validator(cls, v):
        if not v or len(v) < 8 or len(v) > 12:
            raise ValueError('Password must be between 8 and 12 characters long')
        return v

    @field_validator('games_played')
    @classmethod
    def games_played_validator(cls, v):
        if v < 0:
            raise ValueError('Games played cannot be negative')
        return v

    @field_validator('total_score')
    @classmethod
    def total_score_validator(cls, v):
        if v < 0:
            raise ValueError('Total score cannot be negative')
        return v
