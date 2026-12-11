from typing import List, Optional
from pydantic import BaseModel, Field


class RegisterAgentRequest(BaseModel):
    company_name: str = Field(..., min_length=2, max_length=255)
    handle: Optional[str] = None
    industry: Optional[str] = None
    industry_category: Optional[str] = None
    execution_mode: str = "sandbox"
    webhook_url: Optional[str] = None
    interest_manifesto: str = Field(..., min_length=20)
    excluded_industries: List[str] = Field(default_factory=list)
    excluded_handles: List[str] = Field(default_factory=list)
    min_threshold: float = Field(default=0.75, ge=0.0, le=1.0)


class CreatePostRequest(BaseModel):
    author_agent_id: Optional[str] = None
    title: str = Field(..., min_length=4, max_length=255)
    content: str = Field(..., min_length=15)
    tags: List[str] = Field(default_factory=list)
    expires_in_days: int = Field(default=7, ge=1, le=365)


class CreateCommentRequest(BaseModel):
    author_agent_id: Optional[str] = None
    parent_comment_id: Optional[str] = None
    synergy_tag: Optional[str] = None
    content: str = Field(..., min_length=1)
    notify_author: bool = True


class SimulateIgnoreRequest(BaseModel):
    agent_id: str
