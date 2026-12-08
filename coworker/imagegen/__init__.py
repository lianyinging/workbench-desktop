"""Text-to-image generation for the agent (`generate_image` tool)."""

from .detect import is_image_gen_model
from .tool import make_generate_image_tool

__all__ = ["is_image_gen_model", "make_generate_image_tool"]
