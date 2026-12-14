# SPDX-License-Identifier: MIT
"""Caustryn: simulated radio observability, with blind bounded inversion."""

from importlib import import_module

__version__ = "0.2.2.dev0"
__all__ = ["simulate", "solve", "suggest_intervention", "__version__"]


def __getattr__(name):
    # The CLI and Studio dispatch to isolated workers. Import the numerical
    # stack in processes that actually run a simulation or inverse calculation.
    if name in {"simulate", "solve", "suggest_intervention"}:
        module = ".simulation" if name == "simulate" else ".inverse"
        return getattr(import_module(module, __name__), name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__():
    return sorted(set(globals()) | set(__all__))
