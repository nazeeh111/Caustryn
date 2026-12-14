# SPDX-License-Identifier: MIT
"""Simulation, blind solve, experiment design and portable exports."""

import argparse
import sys
from .io import encoded, read_json, write_new


def _sweep_demo(challenge, save_held):
    """A first calculation from the wheel, without hardware, a server or a checkout."""
    from .resources import resource_root
    from .server import analyze

    examples = resource_root() / "examples" / "coherent"
    training = read_json(examples / "mirror.training.json")
    held = read_json(examples / "mirror.validation.json")
    if challenge:
        # Illustrative held-only perturbation. Keep every training value fixed.
        values = held["iq"]["real"][1][1]
        shift = 6 * training["noise_std_per_component"]
        held["iq"]["real"][1][1] = [x + shift for x in values]
    result = analyze("sweep-evaluate", {"training": training, "validation": held})
    if save_held:
        write_new(save_held, encoded(held) + b"\n")
    checks = result["validation"]
    summary = {
        "example": "Synthetic coplanar mirror. No hardware or physical calibration.",
        "change": "Held position 2, pair 1, real component shifted by 6 stated noise SD." if challenge else None,
        "training_sha256": checks["training_sha256"],
        "training_status": result["fit"]["status"],
        "held_status": checks["status"],
        "scored_candidate_count": checks["scored_candidate_count"],
        "excluded_candidate_count": checks["excluded_candidate_count"],
        "candidates": [{key: value for key, value in candidate.items() if key != "predicted_iq"}
                       for candidate in checks["candidates"]],
        "indexing": checks["indexing"],
        "acceptance_policy": checks["acceptance_policy"],
        "noise_policy": checks["noise_policy"],
        "saved_held_packet": save_held,
    }
    sys.stdout.buffer.write(encoded(summary) + b"\n")


def main(argv=None):
    parser = argparse.ArgumentParser(
        prog="phaseglass",
        description="Simulated radio observability. No hardware or pose claims.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    studio = commands.add_parser("studio", help="Open loopback experiment studio")
    studio.add_argument("--port", type=int, default=6365)
    demo = commands.add_parser("sweep-demo", help="Check two mirror modes against a packaged synthetic sweep")
    demo.add_argument("--challenge", action="store_true", help="Introduce one localized held-only error")
    demo.add_argument("--save-held", metavar="FILE", help="Write the exact held packet to a new JSON file")
    for name, help_text in (
        ("sweep-plan", "Rank allowed positions using only the training sweep"),
        ("sweep-solve", "Fit the training sweep without held IQ"),
        ("sweep-evaluate", "Predict every held position for every retained training mode"),
        ("sweep-export", "Bundle inputs, fresh results, optional plan and source for replay"),
    ):
        command = commands.add_parser(name, help=help_text)
        command.add_argument("input", help="Blind training sweep JSON")
        if name in {"sweep-evaluate", "sweep-export"}:
            command.add_argument("--validation", help="Separate held-position JSON", required=name == "sweep-evaluate")
        command.add_argument("--output", help="New output file; never overwritten", required=name == "sweep-export")
        if name in {"sweep-plan", "sweep-export"}:
            command.add_argument("--allowed-poses", required=name == "sweep-plan", help="JSON list of allowed receiver configurations")
        if name == "sweep-export":
            command.add_argument("--context", help="Optional unverified JSON context, never inverse input")
    for name in ("simulate", "solve", "intervention", "export"):
        command = commands.add_parser(name)
        command.add_argument(
            "input", help="Scene JSON for simulate; blind measurement JSON otherwise"
        )
        command.add_argument(
            "--output",
            help="New output file; existing files are never overwritten",
            required=name == "export",
        )
        if name == "intervention":
            command.add_argument(
                "--result",
                required=True,
                help="Result JSON from solving the same measurement",
            )
    args = parser.parse_args(argv)
    try:
        if args.command == "studio":
            if not 0 <= args.port <= 65535:
                raise ValueError("Port must lie within 0..65535")
            from .server import serve

            serve(args.port)
            return 0
        if args.command == "sweep-demo":
            _sweep_demo(args.challenge, args.save_held)
            return 0
        source = read_json(args.input)
        from .server import analyze

        payload = {"training" if args.command.startswith("sweep-") else "scene" if args.command == "simulate" else "measurement": source}
        if args.command.startswith("sweep-"):
            if getattr(args, "allowed_poses", None):
                payload["allowed_poses_m"] = read_json(args.allowed_poses)
            if getattr(args, "validation", None):
                payload["validation"] = read_json(args.validation)
            if args.command == "sweep-export" and args.context:
                payload["context"] = read_json(args.context)
        if args.command == "intervention":
            payload["result"] = read_json(args.result)
        result = analyze(args.command, payload)
        if args.command in {"export", "sweep-export"}:
            import base64

            data = base64.b64decode(result["zip_base64"], validate=True)
        else:
            data = encoded(result) + b"\n"
        if args.output:
            write_new(args.output, data)
        else:
            sys.stdout.buffer.write(data)
        return 0
    except (ValueError, TypeError, KeyError, OSError) as exc:
        print("phaseglass: " + str(exc), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
