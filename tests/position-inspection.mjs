// SPDX-License-Identifier: MIT
// Exercise the shipped controller with two held positions, two pairs and one tone.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(process.argv[2] || 'studio/sweep.js', 'utf8');
const start = source.indexOf('function diagnostic(');
const end = source.indexOf('\nfunction renderPlan(', start);
assert.ok(start >= 0 && end > start);

class Element {
  value = "0";
  children = [];
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, text) { this[name] = text; }
  focus() { this.focused = true; }
}
const elements = new Map();
const $ = id => {
  if (!elements.has(id)) elements.set(id, new Element());
  return elements.get(id);
};
function plot(name) {
  const squares = [];
  const context = {
    fillText(){}, setTransform(){}, clearRect(){}, beginPath(){}, moveTo(){}, lineTo(){}, stroke(){}, setLineDash(){},
    fillRect(...args){ squares.push(args); },
  };
  $(name).getContext = () => context;
  $(name).getBoundingClientRect = () => ({width: 300, height: 182});
  return squares;
}
const top = plot('prediction-plot');
const bottom = plot('residual-plot');
const measured = {real:[[[1],[2]],[[3],[4]]], imag:[[[0],[0]],[[0],[0]]]};
const predicted = structuredClone(measured);
predicted.real[1][1][0] = 8;
const state = {
  selected: 0, tracePair: 0, tracePosition: null,
  current: {training: {frequencies_hz: [2400000000], noise_std_per_component: .5}, validation:{iq:measured}},
  held: {candidates: [{compatible:false, aggregate_compatible:true, reduced_residual:2.29, predicted_iq:predicted,
    position_checks: [
      {position_index:0,largest_pair_index:0,compatible:true,reduced_residual:.93},
      {position_index:1,largest_pair_index:1,compatible:false,reduced_residual:3.56}
    ]}]},
};
function render() { script.renderHeldInspection(); script.drawPrediction(); }
const script = vm.createContext({$, state, render, document: {createElement: () => new Element()},
                                 format:String, devicePixelRatio:1});
vm.runInContext(source.slice(start, end), script);
render();
assert.equal(top.length,8);
assert.equal(bottom.length,4);
assert.match($('joint-check').textContent,/passes/);
const second = $('position-checks').children[1];
assert.match(second.children[0].textContent,/Held 2 · fails/);
second.onclick();
assert.equal($('pose-view').value,'h1');
assert.equal($('trace-pair').value,'1');
assert.ok($('trace-pair').focused);
assert.equal($('trace-sample').disabled,true);
assert.match($('trace-reading').textContent,/Held 2 · pair 1 · 2400000000 Hz · measured \(4\.00000,.+predicted \(8\.00000/);
assert.match($('residual-range').textContent,/±8\.00/);
assert.equal(top.length,12);
assert.equal(bottom.length,6);
assert.ok([...top,...bottom].flat().every(Number.isFinite));
assert.match(script.diagnostic({relative_iq_residual:1e-7}),/relative IQ error 1\.000e-7/);
state.held = null;
script.renderHeldInspection();
assert.ok($('held-inspection').hidden);
console.log("Held-only position, pair, sample, visible one-frequency points and stale-selection checks passed");

// A geometric exclusion makes a comparison unavailable, independent of fit quality.
const excluded = {
  status:'held-antenna-exclusion', compatible:null, predicted_iq:null, position_checks:[],
  excluded_receivers:[{position_index:0,receiver_index:1}], recovery:'Use 0.15 m separation and matching IQ.',
};
state.current.training.rx_poses_m = [[]];
state.current.validation.rx_poses_m = [[],[]];
state.fit = {status:'multiple-compatible-modes', training_sha256:'a'.repeat(64), grid_positions:2,
             candidates:[{position_m:[1,2,3]}, {position_m:[1,2,4]}]};
state.held = {status:'held-antenna-exclusion', candidates:[excluded,excluded]};
const ui = vm.createContext({$, state, document:{createElement:()=>new Element()},
  viewer:{set(){}}, controls(){}, format:String, devicePixelRatio:1});
vm.runInContext(source.slice(source.indexOf('function render()'),end),ui);
$('pose-view').value='t0';
ui.render();
assert.match($('result-heading').textContent,/No held mode could be scored/);
assert.match($('sweep-candidates').children[0].children[2].textContent,/unavailable · Held 1, receiver 2/);
assert.match($('prediction-copy').textContent,/0.15 m separation/);
assert.doesNotMatch($('prediction-copy').textContent,/Fit first|failed/);
assert.equal($('held-inspection').hidden,true);
state.held = {status:'held-partial-comparison', candidate_count:2, scored_candidate_count:1,
  compatible_candidate_count:0, candidates:[excluded,{status:'held-model-mismatch',compatible:false,reduced_residual:12}]};
ui.render();
assert.match($('result-copy').textContent,/1 of 2 scored/);
assert.match($('sweep-candidates').children[1].children[2].textContent,/failed held check/);
console.log('Geometry exclusions and partial comparisons retain distinct scored-mode labels');
