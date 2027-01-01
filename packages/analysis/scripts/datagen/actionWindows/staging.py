"""Standalone unit tests import pure helpers without staging any files."""
import os
from pathlib import Path

output = Path(os.environ["ACTION_STAGE"]) if "ACTION_STAGE" in os.environ else None
