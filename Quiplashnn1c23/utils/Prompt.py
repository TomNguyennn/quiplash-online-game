from typing import Annotated

from pydantic import BaseModel, Field, field_validator


PromptText = Annotated[str, Field(min_length=20, max_length=100)]
PromptTag = Annotated[str, Field(min_length=2, max_length=10)]


class PromptCreateInput(BaseModel):
    text: PromptText
    username: str
    tags: list[PromptTag] = Field(min_length=1)

    @field_validator("tags")
    @classmethod
    def deduplicate_tags(cls, tags):
        unique_tags = []
        seen_tags = set()
        for tag in tags:
            normalized_tag = tag.casefold()
            if normalized_tag not in seen_tags:
                seen_tags.add(normalized_tag)
                unique_tags.append(tag)
        return unique_tags


class PromptModerateInput(BaseModel):
    prompt_ids: list[str] = Field(alias="prompt-ids", max_length=100)


class PromptDeleteInput(BaseModel):
    username: str
    prompt_ids: list[str] = Field(alias="prompt-ids", min_length=1, max_length=100)

    @field_validator("prompt_ids")
    @classmethod
    def unique_prompt_ids(cls, prompt_ids):
        if any(not prompt_id.strip() for prompt_id in prompt_ids) or len(set(prompt_ids)) != len(prompt_ids):
            raise ValueError("Prompt IDs must be nonempty and unique")
        return prompt_ids


class PromptFilterInput(BaseModel):
    players: list[str]
    tag_list: list[str]


class TextEntry(BaseModel):
    language: str
    text: str


class Prompt(BaseModel):
    id: str
    username: str
    texts: list[TextEntry]
    tags: list[PromptTag] = Field(min_length=1)
