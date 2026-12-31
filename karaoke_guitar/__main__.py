"""Cho phép chạy bằng `python -m karaoke_guitar`."""

import sys

from karaoke_guitar.cli import main

if __name__ == "__main__":
    sys.exit(main())
