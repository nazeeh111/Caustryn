// Original coherent sweep workflow. MIT. No truth is passed to inference.
import { SceneViewer } from "./viewer.js";
const $ = (id) => document.getElementById(id);
const state = { examples: [], current: null, fit: null, held: null, selected: 0, tracePair: 0, tracePosition: null, revision: 0, busy: false, pending: false, controller: null };
const viewer = new SceneViewer($("sweep-canvas"), (index) => { state.selected = index; render(); });
const format = (value, digits = 3) => Number.isFinite(value) ? value.toFixed(digits) : "not defined";
const status = (text, error = false) => { $("sweep-status").textContent = text; $("sweep-dot").style.background = error ? "#f5ad75" : "#d6f87b"; };
function controls() {
  const usable = !!state.current && !state.pending && !state.busy;
  $("fit-button").disabled = !usable;
  $("predict-button").disabled = !usable || !state.fit || !state.current.validation;
  $("plan-button").disabled = !usable || !state.fit;
  $("allowed-poses").disabled = state.busy;
  $("sweep-export").disabled = !usable || !state.fit;
  $("sweep-save").disabled = !usable;
  $("cancel-sweep").hidden = !state.busy;
  $("apply-packets").disabled = state.busy;
  $("bind-held").disabled = state.busy;
  $("draft-badge").hidden = !state.pending;
}
function invalidate(pending = true) {
  state.revision++; state.controller?.abort(); state.controller = null; state.busy = false;
  $("plan-result").textContent = "";
  state.pending = pending; state.fit = null; state.held = null; state.selected = 0;
  render(); controls();
}
function readDraft() {
  const text = $("training-editor").value, held = $("validation-editor").value;
  if (new TextEncoder().encode(text).length + new TextEncoder().encode(held).length > 1900000) throw Error("Packets exceed the 2 MB request limit.");
  // The server performs strict number/dimension/schema checks. Duplicate keys
  // are checked before JSON.parse can silently discard them.
  const parse = (text) => {
    let i = 0;
    function value(depth = 0) {
      if (depth > 32) throw Error("JSON nesting exceeds 32 levels.");
      while (/\s/.test(text[i] || "") && i < text.length) i++;
      const start = i;
      if (text[i] === '"') { i++; while (i < text.length) { if (text[i] === '\\') i += 2; else if (text[i++] === '"') break; } return JSON.parse(text.slice(start, i)); }
      if (text[i] === '{') { i++; const seen = new Set(); while (true) { while (/\s/.test(text[i] || "") && i < text.length) i++; if (text[i] === '}') { i++; break; } const key = value(depth + 1); if (typeof key !== 'string' || seen.has(key)) throw Error("Duplicate or invalid JSON object key."); seen.add(key); while (/\s/.test(text[i] || "") && i < text.length) i++; if (text[i++] !== ':') throw Error("Invalid JSON object."); value(depth + 1); while (/\s/.test(text[i] || "") && i < text.length) i++; if (text[i] === '}') { i++; break; } if (text[i++] !== ',') throw Error("Invalid JSON object."); } return null; }
      if (text[i] === '[') { i++; while (true) { while (/\s/.test(text[i] || "") && i < text.length) i++; if (text[i] === ']') { i++; break; } value(depth + 1); while (/\s/.test(text[i] || "") && i < text.length) i++; if (text[i] === ']') { i++; break; } if (text[i++] !== ',') throw Error("Invalid JSON array."); } return null; }
      while (i < text.length && !/[\s,}\]]/.test(text[i])) i++;
      if (start === i) throw Error("Invalid JSON value.");
      return JSON.parse(text.slice(start, i));
    }
    value(); return JSON.parse(text);
  };
  return { training: parse(text), validation: held.trim() ? parse(held) : null };
}
async function api(action, payload, signal) {
  const response = await fetch("/api/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal });
  if (action === "sweep-export" && response.ok) return response.blob();
  const data = await response.json();
  if (!response.ok) throw Error(data.error || "Operation failed.");
  return data;
}
function payload(current, validation = true) {
  return { training: current.training, ...(validation && current.validation ? { validation: current.validation } : {}) };
}
async function job(action, body, complete) {
  if (state.busy) return;
  const revision = state.revision, controller = new AbortController();
  state.controller = controller; state.busy = true; controls(); status(action === "sweep-validate" ? "Validating packet identity and dimensions…" : "Computing actual bounded inference…");
  try {
    const result = await api(action, body, controller.signal);
    if (revision !== state.revision) return;
    complete(result); $("packet-error").textContent = "";
  } catch (error) {
    if (revision !== state.revision) return;
    if (error.name === "AbortError") status("Cancelled. Existing packets remain available.");
    else { status(error.message, true); $("packet-error").textContent = error.message; }
  } finally {
    if (revision === state.revision) { state.busy = false; state.controller = null; controls(); }
  }
}
function poseGuidance(training) {
  const count = training.rx_poses_m[0].length;
  return `Each candidate needs ${count} receiver ${count === 1 ? "coordinate" : "coordinates"} [x, y, z] in metres, in training order. Candidates must differ from each other and all training positions.`;
}
function setCurrent(example) {
  $("plan-result").textContent = ""; $("allowed-poses").value = "";
  state.current = structuredClone(example); state.fit = null; state.held = null; state.selected = 0; state.pending = false;
  $("training-editor").value = JSON.stringify(example.training, null, 2);
  $("validation-editor").value = example.validation ? JSON.stringify(example.validation, null, 2) : "";
  $("case-description").textContent = example.description;
  $("allowed-poses-hint").textContent = poseGuidance(example.training);
  $("reveal-truth").checked = false; $("include-context").checked = false;
  state.tracePair = 0; state.tracePosition = null;
  $("trace-sample").value = "0";
  const position = $("trace-position"), pair = $("trace-pair");
  position.replaceChildren(new Option("All held positions", "all"));
  example.validation?.rx_poses_m.forEach((_, i) => position.add(new Option(`Held ${i + 1}`, String(i))));
  pair.replaceChildren();
  const receivers = example.training.rx_poses_m[0].length;
  for (let i = 0; i < receivers * example.training.tx_m.length; i++) {
    pair.add(new Option(`Pair ${i} · TX ${Math.floor(i/receivers)+1} / RX ${i%receivers+1}`, String(i)));
  }
  const view = $("pose-view"); view.replaceChildren();
  example.training.rx_poses_m.forEach((_, i) => view.add(new Option(`Training position ${i + 1}`, `t${i}`)));
  example.validation?.rx_poses_m.forEach((_, i) => view.add(new Option(`Held position ${i + 1}`, `h${i}`)));
  render(); controls();
}
function render() {
  const current = state.current, fit = state.fit, held = state.held;
  if (current) {
    const value = $("pose-view").value || "t0", isHeld = value[0] === "h", index = Number(value.slice(1));
    const positions = isHeld ? current.validation?.rx_poses_m : current.training.rx_poses_m;
    viewer.set({ scene: { bounds_m: current.training.bounds_m, tx_m: current.training.tx_m, rx_m: positions?.[index] || current.training.rx_poses_m[0] }, result: fit, selected: state.selected, showField: true, truth: current.truth, showTruth: $("reveal-truth").checked && !state.pending });
    $("pose-label").textContent = `${isHeld ? "HELD" : "TRAINING"} POSITION ${index + 1} · METERS`;
    $("geometry-count").textContent = `${current.training.rx_poses_m.length} training / ${current.validation?.rx_poses_m.length || 0} held`;
  }
  const summaries = {
    "one-found-mode-conditional-coherence": ["One found mode. Conditional.", "The finite search found one mode under stable response. This is not a global uniqueness certificate."],
    "multiple-compatible-modes": ["Several explanations survive.", "All found compatible modes remain. A local rank of three does not resolve a reflected scene."],
    "unidentifiable-free-gain-family": ["One position cannot identify a point.", "Independent pair/frequency gains can absorb every nonsingular location. The solver deliberately selects none."],
    "model-mismatch-or-search-failure": ["The model did not pass.", "Training residuals exceed the declared diagnostic threshold. Model mismatch or finite search failure may explain this."],
    "weakly-constrained-hold": ["The position is weakly constrained.", "Small modeled changes are difficult to distinguish. Keep this estimate on hold."],
    "unidentifiable-local-family": ["The local geometry is unidentifiable.", "The found solution has deficient local rank. This does not justify selecting a precise location."]
  };
  const summary = fit ? summaries[fit.status] || [fit.status, "Inspect the calculation evidence and model assumptions."] : ["A fit is a question.", "The fit receives only the training packet. Held IQ and simulated truth remain separate."];
  if (held?.status === "held-model-mismatch") { summary[0] = "Held prediction failed."; summary[1] = "The training fit did not predict the unseen receiver observations. It remains recorded as a failed test, without refitting."; }
  if (held?.status === "held-position-mismatch") {
    summary[0] = "A held position failed.";
    summary[1] = "A joint score passed while a position failed its own check. Inspect each position below. All training modes remain visible.";
  } else if (held?.status === "held-results-vary-no-mode-selection") {
    summary[0] = "Held checks disagree across modes.";
    summary[1] = "Compare every prediction. Withheld observations never select a preferred mode.";
  }
  if (held?.status === "held-antenna-exclusion") {
    summary[0] = "No held mode could be scored.";
    summary[1] = "The held receiver geometry excludes every retained mode. Review the affected receivers below and supply new held positions with matching simulated IQ.";
  } else if (held?.status === "held-partial-comparison") {
    summary[0] = "Only some modes could be scored.";
    summary[1] = `${held.scored_candidate_count} of ${held.candidate_count} scored · ${held.compatible_candidate_count} compatible. Keep all modes and replace the excluded held configurations with matching simulated IQ.`;
  }
  $("result-heading").textContent = summary[0]; $("result-copy").textContent = summary[1];
  const list = $("sweep-candidates"); list.replaceChildren();
  (fit?.candidates || []).forEach((candidate, index) => {
    const button = document.createElement("button"); button.className = "sweep-mode"; button.setAttribute("aria-pressed", String(index === state.selected));
    const title = document.createElement("strong"); title.textContent = `Mode ${index + 1} · [${candidate.position_m.map(x => format(x, 4)).join(", ")}] m`; button.append(title);
    const detail = document.createElement("span"); detail.textContent = `Training ${diagnostic(candidate)} · local rank ${candidate.local_jacobian_rank}/3`; button.append(detail);
    const prediction = held?.candidates[index];
    if (prediction) {
      const line = document.createElement("div");
      if (prediction.status === "held-antenna-exclusion") {
        line.textContent = "Held score unavailable · " + excludedReceivers(prediction);
      } else {
        line.className = prediction.compatible ? "" : "refused";
        line.textContent = `Held joint ${diagnostic(prediction)} · ${prediction.compatible ? "compatible under assumptions" : "failed held check"}`;
      }
      button.append(line);
    }
    button.onclick = () => {
      state.selected = index;
      render();
      $("sweep-candidates").children[index].focus();
    };
    list.append(button);
  });
  $("sweep-diagnostics").replaceChildren();
  if (fit) {
    const lines = [`${fit.grid_positions.toLocaleString()} grid positions · ${fit.refinement_seeds} refinements · ${format(fit.seconds, 2)} s`, `Training identity ${fit.training_sha256.slice(0, 16)}…`, ...(held ? [`Held result: ${held.status.replaceAll("-", " ")}.`, "Gains and locations not refitted. No mode selected using held IQ."] : [])];
    for (const text of lines) { const p = document.createElement("p"); p.textContent = text; $("sweep-diagnostics").append(p); }
  }
  const truth = current?.truth?.position_m;
  $("sweep-truth").hidden = !$("reveal-truth").checked || !truth || state.pending;
  $("sweep-truth").replaceChildren();
  if (!$("sweep-truth").hidden) {
    const p = document.createElement("p"); p.textContent = `Separate supplied simulation context: [${truth.map(x => format(x)).join(", ")}] m. It was never passed to inference.`; $("sweep-truth").append(p);
    for (const [i,c] of (fit?.candidates || []).entries()) { const q = document.createElement("p"); q.textContent = `Mode ${i+1} error versus context: ${format(Math.hypot(...c.position_m.map((x,j) => x-truth[j])), 6)} m. Simulation output, not physical precision.`; $("sweep-truth").append(q); }
    const q = document.createElement("p"); q.textContent = current.truth.warning || "Context is separately supplied and unverified."; $("sweep-truth").append(q);
  }
  $("sweep-evidence").textContent = fit ? JSON.stringify({ fit, validation: held }, null, 2) : "No result yet.";
  renderHeldInspection(); drawPrediction(); controls();
}
function excludedReceivers(prediction) {
  const receivers = prediction.excluded_receivers || [];
  return receivers.length ? receivers.map(r =>
    `Held ${r.position_index + 1}, receiver ${r.receiver_index + 1}`).join(" · ") : "antenna exclusion";
}

function diagnostic(check) {
  if (Number.isFinite(check.reduced_residual)) return `reduced RSS ${format(check.reduced_residual)}`;
  return Number.isFinite(check.relative_iq_residual)
    ? `relative IQ error ${check.relative_iq_residual.toExponential(3)}`
    : "unavailable";
}

function renderHeldInspection() {
  const prediction = state.held?.candidates[state.selected];
  const checks = prediction?.position_checks || [];
  $("held-inspection").hidden = !checks.length;
  if (!checks.length) return;
  const aggregate = prediction.aggregate_compatible ? "passes" : "fails";
  $("joint-check").textContent = `Mode ${state.selected + 1} · joint ${diagnostic(prediction)} · ${aggregate}`;
  const limit = state.current.training.noise_std_per_component ? "reduced RSS ≤ 3" : "relative IQ error ≤ 10⁻⁶";
  $("position-rule").textContent = `Require ${limit} jointly and at every position across all pairs and frequencies. Positions share fitted gains. This is a diagnostic check only.`;
  const buttons = $("position-checks");
  buttons.replaceChildren();
  for (const check of checks) {
    const {position_index: position, largest_pair_index: pair} = check;
    const button = document.createElement("button");
    button.type = "button";
    button.className = check.compatible ? "position-check" : "position-check mismatch";
    const title = document.createElement("strong");
    title.textContent = `Held ${position + 1} · ${check.compatible ? "passes" : "fails"}`;
    const metric = document.createElement("span");
    metric.textContent = diagnostic(check);
    const action = document.createElement("span");
    action.textContent = `Inspect largest contribution · pair ${pair}`;
    button.append(title, metric, action);
    button.onclick = () => {
      $("trace-position").value = String(position);
      $("trace-pair").value = String(pair);
      selectTrace();
      $("trace-pair").focus();
    };
    buttons.append(button);
  }
  const slider = $("trace-sample");
  const frequencies = state.current.training.frequencies_hz;
  const count = frequencies.length * (state.tracePosition === null ? checks.length : 1);
  slider.max = String(count - 1);
  slider.disabled = count < 2;
  const read = () => {
    const index = Number(slider.value);
    const position = state.tracePosition ?? Math.floor(index / frequencies.length);
    const frequency = index % frequencies.length;
    const iq = data => ["real", "imag"].map(k =>
      data[k][position][state.tracePair][frequency].toPrecision(6)).join(", ");
    const line = `Held ${position + 1} · pair ${state.tracePair} · ${frequencies[frequency]} Hz · measured (${iq(state.current.validation.iq)}) · predicted (${iq(prediction.predicted_iq)})`;
    $("trace-reading").textContent = line;
    slider.setAttribute("aria-valuetext", line);
  };
  slider.oninput = read;
  read();
}

function selectTrace() {
  const value = $("trace-position").value;
  state.tracePosition = value === "all" ? null : Number(value);
  state.tracePair = Number($("trace-pair").value);
  $("trace-sample").value = "0";
  if (state.tracePosition !== null) $("pose-view").value = `h${state.tracePosition}`;
  render();
}

function drawPrediction() {
  const canvas = $("prediction-plot"), ctx = canvas.getContext("2d"), rect = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  if (!ctx || !rect.width) return;
  canvas.width = Math.round(rect.width*dpr); canvas.height = Math.round(rect.height*dpr); ctx.setTransform(dpr,0,0,dpr,0,0); ctx.clearRect(0,0,rect.width,rect.height);
  const prediction = state.held?.candidates[state.selected], measured = state.current?.validation?.iq;
  const residualCanvas = $("residual-plot"), residualCtx = residualCanvas.getContext("2d"), residualRect = residualCanvas.getBoundingClientRect();
  residualCanvas.width = Math.round(residualRect.width*dpr); residualCanvas.height = Math.round(residualRect.height*dpr); residualCtx.setTransform(dpr,0,0,dpr,0,0); residualCtx.clearRect(0,0,residualRect.width,residualRect.height);
  for (const id of ["prediction-legend", "prediction-range", "residual-heading", "residual-range"]) $(id).hidden = true;
  if (!prediction?.predicted_iq || !measured) {
    const excluded = prediction?.status === "held-antenna-exclusion";
    const label = excluded ? "Geometry prevents a held score." :
      state.held ? "No scored prediction is available." : "Fit first, then predict the held positions.";
    ctx.fillStyle="#8ca2b2"; ctx.font="12px sans-serif"; ctx.fillText(label, 16, 35);
    canvas.setAttribute("aria-label",label);
    residualCanvas.setAttribute("aria-label","No residual available");
    $("prediction-copy").textContent = excluded
      ? `${excludedReceivers(prediction)}. ${prediction.recovery || "Replace the held configuration and its simulated IQ."}`
      : state.held ? "Review the training outcome before evaluating a held comparison."
        : "Measured and predicted IQ appear here after held-position evaluation. No held observations are used to refit or select a mode.";
    return;
  }
  const predicted = prediction.predicted_iq;
  const pair = state.tracePair ?? 0, pose = state.tracePosition ?? null;
  const trace = matrix => pose === null ? matrix.flatMap(p => p[pair]) : matrix[pose][pair];
  const series = [measured.real, predicted.real, measured.imag, predicted.imag].map(trace);
  const scope = pose === null ? "all held positions" : `held position ${pose + 1}`;
  canvas.setAttribute("aria-label", `Measured and predicted IQ · ${scope} · pair ${pair}`);
  const maximum = Math.max(1e-12,...series.flat().map(Math.abs)), w=rect.width-68,h=rect.height-52;
  const samplesPerPose = state.current.training.frequencies_hz.length;
  ctx.strokeStyle="#3b5363";ctx.beginPath();ctx.moveTo(48,16+h/2);ctx.lineTo(48+w,16+h/2);ctx.stroke();
  const colors=["#73d4df","#d6f87b","#f5ad75","#c49eef"];
  function drawSeries(context, values, width, height, top, extent, color, dashed) {
    context.strokeStyle = color; context.fillStyle = color;
    context.lineWidth = dashed ? 1.6 : 1.4;
    context.setLineDash(dashed ? [5, 3] : []);
    context.beginPath();
    values.forEach((v, i) => {
      const x = 48 + width * (values.length === 1 ? .5 : i / (values.length - 1));
      const y = top + height / 2 - v / extent * height * .44;
      if (samplesPerPose === 1) {
        // An isolated moveTo has no visible stroke. Keep coincident points visible.
        const radius = dashed ? 2 : 4;
        context.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      } else if (i % samplesPerPose === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.stroke(); context.setLineDash([]);
  }
  series.forEach((values, i) => drawSeries(ctx, values, w, h, 16, maximum, colors[i], i % 2));
  $("prediction-range").textContent = `Signal range ±${maximum.toPrecision(2)} · arbitrary units`;
  $("prediction-range").hidden = false; $("prediction-legend").hidden = false;
  const sigma = state.current.training.noise_std_per_component;
  const denominator = sigma || Math.sqrt(series[0].reduce((s,x,i)=>s+x*x+series[2][i]*series[2][i],0)/series[0].length);
  if (!(denominator > 0)) {
    $("residual-heading").textContent = "Noiseless channel has zero amplitude. Relative residual trace is undefined.";
    $("residual-heading").hidden = false; residualCanvas.setAttribute("aria-label", "Relative residual trace is undefined because noise and held channel amplitude are zero.");
    $("prediction-copy").textContent = `Mode ${state.selected + 1} · pair ${pair} has zero measured amplitude with zero noise. Its relative trace is undefined. Inspect the other pairs and position checks.`;
    return;
  }
  const residualSeries = [series[1].map((x,i)=>(x-series[0][i])/denominator), series[3].map((x,i)=>(x-series[2][i])/denominator)];
  const residualMax = Math.max(sigma?3:1e-6,...residualSeries.flat().map(Math.abs));
  const rw=residualRect.width-68,rh=residualRect.height-54;
  residualCtx.strokeStyle="#3b5363"; residualCtx.beginPath();residualCtx.moveTo(48,18+rh/2);residualCtx.lineTo(48+rw,18+rh/2);residualCtx.stroke();
  residualSeries.forEach((values, i) => drawSeries(residualCtx, values, rw, rh, 18, residualMax, colors[i * 2], false));
  residualCanvas.setAttribute("aria-label", sigma ? "Held complex residual components divided by the supplied noise standard deviation" : "Held complex residual components divided by held channel RMS amplitude");
  $("residual-heading").textContent = sigma ? "(predicted − held) / supplied noise σ · components are not whitened" : "Noiseless residual / held channel RMS amplitude";
  $("residual-range").textContent = `Range ±${residualMax.toPrecision(3)} · cyan real / orange imaginary`;
  $("residual-heading").hidden = false; $("residual-range").hidden = false;
  $("prediction-copy").textContent = [
    `Mode ${state.selected + 1} · ${scope} · pair ${pair}.`,
    prediction.compatible ? "Compatible under the declared model." : "Prediction mismatch.",
    sigma ? "The lower trace uses supplied noise σ without covariance whitening."
          : "The lower trace uses held channel RMS amplitude because supplied noise σ is zero.",
    "The scalar checks include gain estimation but do not calibrate position uncertainty.",
    samplesPerPose === 1 ? "Squares mark the one frequency at each position."
                         : "Traces break between held positions. Samples follow frequency order."
  ].join(" ");
}
function renderPlan(result) {
  const panel = $("plan-result");
  panel.replaceChildren();
  const node = (tag, text, className = "") => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  let heading, summary;
  if (result.status === "recommended") {
    heading = "Recommended pose";
    summary = "Best of the supplied poses under the declared model. This is not a physical discrimination or uniqueness guarantee.";
  } else if (result.status === "no-mode-separation") {
    heading = "No numerical separation";
    summary = "None of the supplied poses passed the numerical separation test for every retained pair.";
  } else if (result.status === "refused-one-found-mode-conditional-coherence") {
    heading = "Two or more found modes are needed";
    summary = "The finite fit found one mode, so there is no pair to compare. This does not prove global uniqueness.";
  } else if (result.status === "refused-weak-or-rank-deficient-mode") {
    heading = "Modes are too weakly constrained to rank";
    summary = "At least one retained mode failed the strength or local-rank check. Inspect the training fit before planning.";
  } else {
    heading = "This fit cannot be ranked";
    summary = "The training fit did not meet the conditions for comparing modes. Inspect the fit diagnostics and exact status below.";
  }
  panel.append(node("h3", heading, "plan-heading"), node("p", summary, "plan-summary"));
  if (result.ranked_poses.length) {
    const list = document.createElement("ol");
    list.className = "plan-list";
    result.ranked_poses.forEach((row, index) => {
      const item = document.createElement("li");
      const flag = row.numerically_distinguishable === true ? "Numerically distinguishable" :
        row.numerically_distinguishable === false ? "Numerically indistinguishable" : "Numerical status unavailable";
      item.append(node("strong", `Pose ${index + 1} · ${flag}`));
      item.append(node("span", `Receiver coordinates (m): ${JSON.stringify(row.rx_pose_m)}`, "plan-coordinates"));
      item.append(node("span", `Worst-pair score (rounded): ${Number(row.worst_pair_score).toPrecision(5)} ${result.units}`, "plan-score"));
      list.append(item);
    });
    panel.append(list);
  }
  panel.append(node("p", result.warning, "plan-warning"));
  const details = document.createElement("details");
  details.append(node("summary", "Plan data and provenance"));
  details.append(node("pre", JSON.stringify({status:result.status,recommended_pose_m:result.recommended_pose_m,ranked_poses:result.ranked_poses,units:result.units,criterion:result.criterion,training_sha256:result.training_sha256,fit_sha256:result.fit_sha256,warning:result.warning},null,2)));
  panel.append(details);
}
function save(data, name) { const blob=data instanceof Blob?data:new Blob([JSON.stringify(data,null,2)+"\n"],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),5000); }
$("allowed-poses").addEventListener("input",()=>{
  $("plan-result").textContent="";
  if (state.busy) { state.revision++; state.controller?.abort(); state.controller=null; state.busy=false; controls(); status("Cancelled after allowed poses changed."); }
});
$("plan-button").onclick=()=>{let poses;try{poses=JSON.parse($("allowed-poses").value)}catch(e){status("Enter a valid allowed-poses JSON list.",true);return}$("plan-result").textContent="";job("sweep-plan",{training:state.current.training,allowed_poses_m:poses},result=>{renderPlan(result);status("Training-only planning complete.")})};
$("fit-button").onclick=()=>{ $("plan-result").textContent=""; job("sweep-solve",payload(state.current,false),fit=>{state.fit=fit;state.held=null;state.selected=0;render();status("Training fit saved. Held observations have not been fitted or evaluated.")})};
$("predict-button").onclick=()=>{ $("plan-result").textContent=""; job("sweep-evaluate",payload(state.current),result=>{state.fit=result.fit;state.held=result.validation;render();status("Fresh training-only fit frozen. Held positions predicted without refitting.")})};
$("sweep-export").onclick=()=>{let poses;try{poses=$("allowed-poses").value.trim()?JSON.parse($("allowed-poses").value):null}catch(e){status("Enter valid allowed-poses JSON or clear it.",true);return}job("sweep-export",{...payload(state.current),...(poses?{allowed_poses_m:poses}:{}),...($("include-context").checked&&state.current.truth?{context:state.current.truth}:{})},blob=>{save(blob,"phaseglass-coherent-sweep.zip");status("Fresh calculation exported with source and independent packets.")})};
$("sweep-save").onclick=()=>save(state.current.training,"phaseglass-training.json");
$("cancel-sweep").onclick=()=>{state.revision++;state.controller?.abort();state.controller=null;state.busy=false;controls();status("Cancelled. No late result will replace this experiment.")};
$("apply-packets").onclick=()=>{let draft;try{draft=readDraft()}catch(e){$("packet-error").textContent=e.message;status(e.message,true);return}job("sweep-validate",payload(draft),()=>{setCurrent({...draft,title:"Imported experiment",description:"Supplied observations and receiver positions. Provenance and coherence are not authenticated.",truth:null});status("Packets validated and applied. Run a new blind fit.")})};
$("bind-held").onclick=()=>{let draft;try{draft=readDraft();if(!draft.validation)throw Error("Paste a held packet first.")}catch(e){$("packet-error").textContent=e.message;return}job("sweep-validate",payload(draft,false),result=>{draft.validation.training_sha256=result.training_sha256;$("validation-editor").value=JSON.stringify(draft.validation,null,2);state.pending=true;controls();status("Held packet identity rebound. Apply still checks dimensions and excludes repeated receiver positions.")})};
for (const id of ["training-editor","validation-editor"]) $(id).addEventListener("input",()=>{invalidate(true);status("Draft edited. Apply before fitting or exporting.")});
$("sweep-case").onchange=()=>{invalidate(false);setCurrent(state.examples[Number($("sweep-case").value)]);$("packet-error").textContent="";status("Original example restored. Fit receives training only.")};
$("restore-packets").onclick=()=>$("sweep-case").onchange();
$("trace-position").onchange = selectTrace;
$("trace-pair").onchange = selectTrace;
$("pose-view").onchange=()=>render();$("reveal-truth").onchange=()=>render();
$("sweep-left").onclick=()=>viewer.orbit(-.18);$("sweep-right").onclick=()=>viewer.orbit(.18);$("sweep-reset").onclick=()=>viewer.reset();
new ResizeObserver(drawPrediction).observe($("prediction-plot"));
try { const response=await fetch("/api/sweep-examples");if(!response.ok)throw Error("Unable to load packaged experiments.");state.examples=await response.json();const select=$("sweep-case");select.replaceChildren();state.examples.forEach((x,i)=>select.add(new Option(x.title,String(i))));const slope=state.examples.findIndex(x=>x.id==="slope-counterfeit");select.value=String(Math.max(0,slope));setCurrent(state.examples[Number(select.value)]);status("Ready. Fit training positions to start."); } catch(e) { status(e.message,true); }
