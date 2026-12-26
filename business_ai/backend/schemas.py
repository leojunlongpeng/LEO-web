from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


class AuthRequest(BaseModel):
    passcode: str = Field(..., min_length=1, max_length=128)


class ChatRequest(BaseModel):
    message: str = Field(..., min_length=1, max_length=8000)
    session_id: Optional[str] = None
    scenario: str = Field(default="auto", max_length=40)
    enable_thinking: Optional[bool] = None
    red_team_mode: Optional[bool] = None
    high_privacy_lock: bool = False
    confirm_non_zdr_fallback: bool = False


class DistillSkillRequest(BaseModel):
    title: str = Field(..., min_length=2, max_length=80)
    trigger: str = Field(..., min_length=2, max_length=400)
    steps: List[str] = Field(..., min_length=1, max_length=6)
    pitfall: str = Field(..., min_length=2, max_length=400)
    counterexample: str = Field(..., min_length=2, max_length=600)
    scenario: str = Field(default="negotiation", max_length=40)
    source_excerpt: Optional[str] = None
