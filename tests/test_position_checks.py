# SPDX-License-Identifier: MIT
"""Independent covariance, position-level failures and shared export identity."""
from copy import deepcopy
import io
import json
from pathlib import Path
from unittest.mock import patch
import zipfile

import numpy as np
import pytest

from phaseglass import coherent, coherent_plan
from phaseglass.coherent_export import export_sweep
from phaseglass.model import channels

EXAMPLES = Path(__file__).parents[1] / "examples" / "coherent"


@pytest.mark.parametrize("positions", [1, 2, 8])
def test_scores_match_correlated_complex_covariance(positions):
    rng = np.random.default_rng(4139)
    shape = (positions, 5, 11)
    h = rng.normal(size=shape) + 1j * rng.normal(size=shape)
    residual = rng.normal(size=shape) + 1j * rng.normal(size=shape)
    strength = np.exp(rng.normal(size=shape[1:]))
    sigma = .013
    total, squared = coherent._held_scores(residual, h, strength, sigma)
    expected = 0.
    for pair, frequency in np.ndindex(shape[1:]):
        signal = h[:, pair, frequency]
        r = residual[:, pair, frequency] / sigma
        covariance = np.eye(positions) + np.outer(signal, signal.conj()) / strength[pair, frequency]
        expected += np.vdot(r, np.linalg.solve(covariance, r)).real
        np.testing.assert_allclose(squared[:, pair, frequency], abs(r)**2 / covariance.diagonal().real,
                                   rtol=1e-13)
    assert total == pytest.approx(expected / (2 * residual.size), rel=1e-13)


def test_aligned_high_dynamic_range_avoids_subtracting_nearly_equal_energies():
    h = np.full((8, 1, 1), 30 + 20j)
    strength = np.full((1, 1), 2e-10)
    total, _ = coherent._held_scores(h, h, strength, 1)
    energy = np.sum(abs(h)**2)
    expected = energy * strength.item() / (energy + strength.item()) / (2 * h.size)
    assert total == pytest.approx(expected, abs=0, rel=1e-13)


def test_batched_point_and_pose_order_matches_original_channel_model():
    rng = np.random.default_rng(12)
    points = rng.random((9, 3))
    tx = 2 + rng.random((3, 3))
    poses = 4 + rng.random((8, 4, 3))
    frequencies = np.linspace(2.4e9, 2.5e9, 32)
    expected = np.stack([channels(points, tx, pose, frequencies) for pose in poses], axis=1)
    np.testing.assert_array_equal(coherent._forward(points, tx, poses, frequencies), expected)
    excluded = coherent._forward(poses[3, 2], tx, poses, frequencies)
    assert not np.isfinite(excluded).all()


def test_noiseless_position_can_fail_even_when_the_total_is_small():
    held = np.array([[[1+0j]], [[1e-3j]]])
    errors = np.array([[[0j]], [[2e-9j]]])
    assert np.linalg.norm(errors) / np.linalg.norm(held) < 1e-6
    first, second = coherent._position_checks(errors, held, None)
    assert first["compatible"] and not second["compatible"]
    assert second["reduced_residual"] is None
    assert second["relative_iq_residual"] == pytest.approx(2e-6)


def test_localized_held_error_and_plan_use_one_unchanged_mirror_fit():
    train = json.loads((EXAMPLES / "mirror.training.json").read_text())
    clean = json.loads((EXAMPLES / "mirror.validation.json").read_text())
    changed = deepcopy(clean)
    sigma = train["noise_std_per_component"]
    changed["iq"]["real"][1][1] = [x + 6 * sigma for x in clean["iq"]["real"][1][1]]
    allowed = [[[0, 1, 2.6], [6, 1, .4], [3, 1, 1.3]]]
    request = {"training": train, "validation": changed, "allowed_poses_m": allowed,
               "result": {"fit": {"status": "unverified-client-input"}}}
    with patch.object(coherent, "solve_sweep", wraps=coherent.solve_sweep) as fitting, \
            patch.object(coherent_plan, "solve_sweep", side_effect=AssertionError("Second fit")):
        data = export_sweep(request)
    fitting.assert_called_once_with(train)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        result = json.loads(archive.read("result.json"))
        plan = json.loads(archive.read("plan.json"))
        assert json.loads(archive.read("validation.json")) == changed
    assert plan["fit"] == result["fit"]
    assert plan["fit_sha256"] == coherent.canonical_training_sha256(result["fit"])
    assert plan["status"] == "recommended"
    assert result["validation"]["status"] == "held-position-mismatch"
    assert result["validation"]["compatible_candidate_count"] == 0
    assert not result["validation"]["mode_selected_using_held_iq"]
    assert len(result["validation"]["candidates"]) == 2
    with patch.object(coherent, "solve_sweep", return_value=result["fit"]):
        control = coherent.evaluate_sweep(train, clean)
    for candidate, baseline in zip(result["validation"]["candidates"],
                                   control["validation"]["candidates"], strict=True):
        assert baseline["compatible"]
        assert candidate["predicted_iq"] == baseline["predicted_iq"]
        assert candidate["aggregate_compatible"] and not candidate["compatible"]
        assert candidate["reduced_residual"] == pytest.approx(2.292476, abs=1e-4)
        first, second = candidate["position_checks"]
        assert first == baseline["position_checks"][0]
        assert first["compatible"] and not second["compatible"]
        assert second["position_index"] == 1 and second["largest_pair_index"] == 1
        assert second["reduced_residual"] == pytest.approx(3.555759, abs=1e-4)


def test_cli_help_is_lightweight_and_public_api_still_resolves():
    import subprocess
    import sys

    import phaseglass
    from phaseglass import inverse, simulation

    # A bare interpreter has no NumPy or SciPy. Even the CLI dispatch process
    # needs only the standard library to show how to begin.
    help_text = subprocess.check_output(
        [sys.executable, "-S", "-m", "phaseglass.cli", "--help"],
        cwd=EXAMPLES.parents[1], text=True,
    )
    assert "sweep-demo" in help_text
    assert set(phaseglass.__all__) <= set(dir(phaseglass))
    assert phaseglass.solve is inverse.solve
    assert phaseglass.simulate is simulation.simulate
    assert phaseglass.suggest_intervention is inverse.suggest_intervention


def test_excluded_geometry_is_unscored_and_mixed_results_keep_both_modes():
    train = json.loads((EXAMPLES / "mirror.training.json").read_text())
    clean = json.loads((EXAMPLES / "mirror.validation.json").read_text())
    fit = coherent.solve_sweep(train)
    assert len(fit["candidates"]) == 2
    all_excluded = deepcopy(clean)
    for i, mode in enumerate(fit["candidates"]):
        all_excluded["rx_poses_m"][i][1] = mode["position_m"]
    mixed = deepcopy(all_excluded)
    mixed["rx_poses_m"][1] = clean["rx_poses_m"][1]
    with patch.object(coherent, "solve_sweep", return_value=fit):
        blocked = coherent.evaluate_sweep(train, all_excluded)["validation"]
        partial = coherent.evaluate_sweep(train, mixed)["validation"]
    assert blocked["status"] == "held-antenna-exclusion"
    assert blocked["scored_candidate_count"] == 0 and blocked["excluded_candidate_count"] == 2
    for i, item in enumerate(blocked["candidates"]):
        assert not item["scored"] and item["predicted_iq"] is None
        assert item["compatible"] is item["aggregate_compatible"] is None
        assert item["position_checks"] == []
        assert item["excluded_receivers"] == [{"position_index": i, "receiver_index": 1}]
        assert "0.15 m" in item["recovery"] and "matching simulated IQ" in item["recovery"]
    assert partial["status"] == "held-partial-comparison"
    assert partial["scored_candidate_count"] == partial["excluded_candidate_count"] == 1
    assert partial["candidate_count"] == 2 and not partial["mode_selected_using_held_iq"]
    excluded, scored = partial["candidates"]
    assert not excluded["scored"] and scored["scored"]
    assert scored["predicted_iq"] and len(scored["position_checks"]) == 2
