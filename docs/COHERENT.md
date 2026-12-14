# Coherent receiver sweeps

A single receiver configuration cannot identify a point when its complex hardware response is independently unknown at every antenna pair and frequency. A coherent sweep adds known receiver positions while requiring that response to remain fixed across them. PhaseGlass fits the location by eliminating those response coefficients analytically, then predicts separate held receiver configurations without refitting or choosing a mode from their IQ.

This is a **single-point simulation and inverse-design tool**. Receiver geometry, hardware indexing, stable response and the stationary point model are trusted assumptions. Good training and held residuals cannot certify those assumptions. No real CSI collection, hardware calibration, room reconstruction, physical precision or global uniqueness is established.

## Packet contract

Training uses `blind-coherent-point-sweep-v1`: `name`, `tx_m`, `rx_poses_m`, `frequencies_hz`, `iq`, `noise_std_per_component`, `bounds_m`, `grid_step_m`, `model`, `minimum_antenna_distance_m`, and `gain_assumption`. IQ real/imag arrays are indexed `[receiver configuration][TX × RX pair][frequency]`; receiver configurations contain known XYZ antenna coordinates in meters. Transmitter-major pair order follows the existing point model. The exact gain assumption is `unknown complex response per pair/frequency constant across all positions`.

Held observations use `held-coherent-point-sweep-v1`: `training_sha256`, `rx_poses_m`, and `iq`. The SHA256 refers to canonical sorted compact finite JSON of the training packet, with integral floats normalized to integers and negative zero to zero. Thus Python `0.0` and browser `0` have the same identity; changed nonintegral values still change the digest. Held configurations must be distinct from each other and from training. The same indexed hardware, frequencies and component noise level are assumed. Truth, generator seed and gain fields are forbidden in both measurement packets.

`validate_sweep_inputs(training, validation=None)` validates without fitting. `solve_sweep(training)` reads training only. `evaluate_sweep(training, validation)` freshly solves that same training, then returns separate predictions for **every retained candidate using its own training-fitted gain**. It never refits gain/location or removes/selects a mode using held IQ.

For each candidate location, the response is

`g[p,f] = Σₖ conj(H[k,p,f]) y[k,p,f] / Σₖ |H[k,p,f]|²`.

The fit uses a finite grid and up to 48 local seeds. Bounds: 1–8 distinct training configurations, 1–4 TX and RX antennas, 1–128 frequencies, 20,000 grid points, 8,000,000 coarse channel evaluations and 160 optimizer-reported function evaluations per seed. Numerical Jacobian probes are additional to that counter (up to three per optimizer Jacobian evaluation), plus six local rank probes per found mode. Held configurations also number 1–8; output is bounded to 65,536 predicted complex values, refusing rather than silently dropping modes. The enclosing studio worker adds its existing time bound. Local rank is a numerical diagnostic, not a global uniqueness certificate.

## Examples and refusal

`examples/coherent/index.json` contains nine original generated cases with separate training, validation and generator-truth objects. Separate packet files are included for replay. The generator is `tools/generate_coherent_examples.py`; fitting does not call it or read truth.

- Stable arbitrary frequency response and a stable delay counterfeit demonstrate information gained from known receiver motion. An independently generated second point and a single-frequency sweep test the same solver.
- One configuration retains an unidentifiable family and selects no point. Coplanar motion preserves both reflected modes.
- Random response drift during training causes a mismatch refusal. Drift confined to held configurations causes a prediction refusal.
- An exact position-dependent response can impersonate a different point and **pass both training and held prediction while wrong**. It is an intentional falsifier of calibration claims, not an estimate to trust.

Found modes are retained around the best weighted residual, with delta 16.27 under stated noise or `max(1,dof) × 1e-4` at the numerical residual scale under zero stated noise. This delta always includes the best found mode and is not calibrated uncertainty coverage. Training reduced residual above 3, or noiseless relative residual above 1e-6, refuses under diagnostic heuristics; search failure can also explain refusal. Held noise scaling propagates training gain-estimation noise at the fixed fitted point, but does not calibrate fitted-position uncertainty or confidence coverage. Compatibility remains conditional on the model. Every retained prediction stays visible even when another predicts better.

## Joint and position checks

A single residual over all observations can conceal a failure in one part
of a design. This is why the [NIST residual analysis guide](https://www.itl.nist.gov/div898/handbook/pmd/section4/pmd44.htm)
recommends examining patterns in addition to summary statistics. The
[held split](https://scikit-learn.org/stable/modules/cross_validation.html)
remains separate from fitting. Every prediction uses its own candidate’s
frozen training gain and location.

For one antenna pair and frequency, let `S` be the sum of squared channel
magnitudes across training configurations. Let `h` collect the modeled
channels at all held positions and let `r` be predicted minus held complex
IQ, divided by the declared per-component noise standard deviation.
At a fixed location the same fitted gain contributes to all predictions.
Their noise covariance factor is `C = I + h h* / S`, where star means
conjugate transpose. This is the [rank-one inverse identity](https://nhigham.com/2020/09/29/what-is-the-sherman-morrison-woodbury-formula/).
The implementation evaluates the quadratic as two nonnegative terms.

```text
u = (h* r) / (S + h* h)
r* C⁻¹ r = ||r − h u||² + S |u|²
position j contribution = |r[j]|² / (1 + |h[j]|² / S)
```

The scalar `u` is only part of the quadratic calculation. Neither the gain
nor the stored prediction changes. Sum over pairs and frequencies, then
divide by twice the number of complex observations in the corresponding
check. The joint score includes correlations and generally differs from
the average of the marginal scores. With zero declared noise, each check
uses the norm of the residual divided by the norm of measured IQ over its
own observations.

A candidate passes when **both** its joint and every position check pass
the existing thresholds of 3 for reduced RSS or 1e-6 for noiseless
relative IQ error. These are heuristic diagnostics. Applying more checks
can reject more valid simulations. Positions share training gains, the
checks are dependent, and no familywise coverage or physical confidence
level has been calibrated. Search failure and other modeling errors are
also possible. The result preserves all candidates regardless of outcome.

- `aggregate_compatible` records the joint decision alone. `compatible`
  includes every marginal check. A newly detected local conflict has
  status `held-position-mismatch`.
- `position_checks` gives zero-based `position_index` and
  `largest_pair_index`. The latter is the first pair with the largest
  sum of squared contributions across frequencies. It identifies where
  to inspect, without establishing a cause. Positions in the Studio start
  at 1, pairs at 0 in transmitter-major order.
- In combined exports `result.json` and `plan.json` share a single fresh
  training fit. `fit_sha256` identifies that exact fit including its recorded
  time. The portable runner recomputes the result on demand, so timings
  can change. The original nine fixture packets and historical public
  replay retain their original scope.

### Reproduce the localized failure

`caustryn sweep-demo --challenge` adds six declared noise standard
deviations to the real component of every frequency at held position 2,
pair 1 of the packaged mirror example. The offset was chosen after
exploring the example to illustrate a disagreement. It is a regression
case with no claim about the prevalence or power of this diagnostic.

From a checkout after [installation](../README.md#install-and-run), use
fresh paths for each output.

```sh
caustryn sweep-demo --challenge --save-held changed-held.json
caustryn sweep-evaluate examples/coherent/mirror.training.json \
  --validation changed-held.json --output positions.json
caustryn sweep-export examples/coherent/mirror.training.json \
  --validation changed-held.json --output positions.zip
```

The [numerical controls](../tests/test_position_checks.py) compare the
joint calculation to independent dense covariance solves, exercise an
extreme aligned case, check the zero-noise branch and verify that held
perturbations leave all training predictions unchanged.

## Prior work

Motion-derived radio apertures are established: [Wi-Vi](https://people.csail.mit.edu/fadel/wivi/design.html), [synthetic-aperture Wi-Fi imaging](https://arxiv.org/abs/1903.03895), and [X-AR](https://www.usenix.org/conference/nsdi23/presentation/boroushaki) use spatial samples or known motion in different hardware/target settings. [Magnitude-based multi-band phase retrieval](https://arxiv.org/abs/1903.02367) addresses hardware phase distortions by another route. This extension is an accessible falsifiable experiment inside PhaseGlass, not an invention of synthetic aperture or an independently validated physical sensing system.

### When a held mode cannot be scored

A held receiver closer than 0.15 m to a retained mode violates the
synthetic model's exclusion radius. The mode remains in the result with
`scored: false`, null compatibility and no predicted IQ or residuals.
`excluded_receivers` lists the zero-based position and receiver indices.
Studio displays both starting from 1. Keep the training packet intact
and replace the held configuration **and** its matching simulated IQ.

If every retained mode is excluded, `held-antenna-exclusion` means no
test could run. With both scored and excluded modes,
`held-partial-comparison` identifies the incomplete comparison.
`scored_candidate_count` and `excluded_candidate_count` account for all
retained modes. Only a scored candidate can pass or fail a residual check.
No branch is removed or preferred as a consequence.
