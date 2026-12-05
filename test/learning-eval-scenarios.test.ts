import assert from "node:assert/strict";
import test from "node:test";
import { LEVELS, type Scenario } from "../scripts/prompt-eval/learningTypes.ts";
import {
  LEARNING_SCENARIOS,
  chemistryScenarios,
  mathScenarios,
  physicsScenarios,
} from "../scripts/prompt-eval/scenarios/index.ts";

function scenario(id: string): Scenario {
  const found = LEARNING_SCENARIOS.find((item) => item.id === id);
  assert.ok(found, `Missing scenario: ${id}`);
  return found;
}

function countAtoms(side: string): Record<string, number> {
  const counts: Record<string, number> = {};
  const subscriptDigits = "₀₁₂₃₄₅₆₇₈₉";
  const normalized = side.replace(/[₀-₉]/g, (digit) => String(subscriptDigits.indexOf(digit)));
  for (const term of normalized.split("+")) {
    const match = /^(\d*)([A-Z][A-Za-z0-9]*)$/.exec(term.replace(/\s+/g, ""));
    assert.ok(match, `Unsupported reference formula: ${term}`);
    const coefficient = Number(match[1] || 1);
    const tokens = [...match[2].matchAll(/([A-Z][a-z]?)(\d*)/g)];
    assert.equal(tokens.map((token) => token[0]).join(""), match[2]);
    for (const token of tokens) counts[token[1]] = (counts[token[1]] ?? 0) + coefficient * Number(token[2] || 1);
  }
  return counts;
}

test("learning bank has 80 scenarios across three subjects and ten high-school tasks", () => {
  assert.equal(LEARNING_SCENARIOS.length, 80);
  assert.equal(mathScenarios.length, 40);
  assert.equal(physicsScenarios.length, 20);
  assert.equal(chemistryScenarios.length, 20);
  for (const [subject, bank] of Object.entries({ math: mathScenarios, physics: physicsScenarios, chemistry: chemistryScenarios })) {
    assert.ok(bank.every((item) => item.subject === subject));
  }
  assert.equal(LEARNING_SCENARIOS.filter((item) => item.stage === "middle").length, 70);
  assert.equal(LEARNING_SCENARIOS.filter((item) => item.stage === "high").length, 10);
  assert.deepEqual(LEARNING_SCENARIOS, [...mathScenarios, ...physicsScenarios, ...chemistryScenarios]);
});

test("scenario ids, training tasks and transfer tasks are unique and stable", () => {
  const ids = LEARNING_SCENARIOS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^(math|physics|chemistry)-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)));
  const problems = LEARNING_SCENARIOS.flatMap((item) => [item.problem.trim(), item.transfer.problem.trim()]);
  assert.equal(new Set(problems).size, 160, "No transfer task may repeat any training or other transfer task");
});

test("each scenario has reference reasoning, a specific misconception and three distinct initial attempts", () => {
  for (const item of LEARNING_SCENARIOS) {
    for (const field of ["topic", "problem", "answer", "solution", "misconception"] as const) {
      assert.equal(typeof item[field], "string", `${item.id}.${field}`);
      assert.ok(item[field].trim().length > 0, `${item.id}.${field}`);
    }
    assert.deepEqual(Object.keys(item.initialWork).sort(), [...LEVELS].sort(), item.id);
    for (const level of LEVELS) {
      assert.ok(item.initialWork[level].trim().length >= 10, `${item.id}.${level} needs an actual attempt`);
    }
    assert.equal(new Set(Object.values(item.initialWork)).size, 3, item.id);
    for (const field of ["problem", "answer", "solution"] as const) {
      assert.ok(item.transfer[field].trim().length > 0, `${item.id}.transfer.${field}`);
    }
    assert.ok(["middle", "high"].includes(item.stage), item.id);
  }
});

test("subject banks cover concepts rather than a list of number-swapped copies", () => {
  assert.ok(new Set(mathScenarios.map((item) => item.topic)).size >= 34);
  assert.ok(new Set(physicsScenarios.map((item) => item.topic)).size >= 16);
  assert.ok(new Set(chemistryScenarios.map((item) => item.topic)).size >= 16);
});

test("signed arithmetic, equations and scientific notation have independently checked reference values", () => {
  assert.equal(scenario("math-signed-subtraction").answer, String(-3 - (-8)));
  assert.equal(scenario("math-linear-equation").answer, `x=${(5 + 3 * 2) / (3 - 2)}`);
  const item = scenario("math-scientific-notation");
  assert.equal(Number((7.2 * 10 ** -4).toPrecision(2)), 0.00072);
  assert.equal(item.answer, "7.2×10⁻⁴");
  assert.equal(item.transfer.answer, `${(3.5 * 10 ** -5).toFixed(6)} 米`);
  assert.equal(scenario("math-quadratic-discriminant").answer, "没有实数解");
  assert.ok((-4) ** 2 - 4 * 1 * 5 < 0);
  assert.equal(scenario("math-absolute-equation").answer, `x=${2 - 5} 或 x=${2 + 5}`);
});

test("work rates, weighted means and round-trip speed use the correct denominator", () => {
  assert.equal(scenario("math-work-rate").answer, `${1 / (1 / 6 + 1 / 3)}小时`);
  assert.equal(scenario("math-average-speed").answer, `${(120 + 120) / (120 / 60 + 120 / 40)}千米/小时`);
  assert.equal(scenario("math-weighted-mean").answer, `${80 * 0.3 + 90 * 0.7}分`);
  assert.equal(scenario("math-weighted-mean").transfer.answer, `${70 * 0.4 + 90 * 0.6}分`);
  assert.equal(scenario("math-percentage-base").answer, `${170 / (1 - 0.15)}元`);
});

test("geometry references preserve area scaling, tangent perpendicularity and angle complements", () => {
  assert.equal(scenario("math-pythagoras-hypotenuse").answer, `${Math.hypot(6, 8)}厘米`);
  assert.equal(scenario("math-pythagoras-hypotenuse").transfer.answer, `${Math.sqrt(13 ** 2 - 5 ** 2)}厘米`);
  assert.equal(scenario("math-circle-tangent").answer, `${Math.sqrt(13 ** 2 - 5 ** 2)}厘米`);
  assert.equal(scenario("math-circle-tangent").transfer.answer, `${Math.sqrt(10 ** 2 - 6 ** 2)}厘米`);
  assert.equal(scenario("math-similar-area-ratio").answer, `${2 ** 2}:${3 ** 2}`);
  assert.equal(scenario("math-similar-area-ratio").transfer.answer, `${6 / Math.sqrt(9 / 25)}厘米`);
  assert.equal(scenario("math-regular-polygon").answer, `${(8 - 2) * 180 / 8}°`);
  assert.equal(scenario("math-circle-angle").answer, `${2 * 40}°`);
});

test("probability references enumerate ordered outcomes and update counts without replacement", () => {
  const bothRed = 3 / 5 * 2 / 4;
  assert.equal(bothRed, 3 / 10);
  assert.equal(scenario("math-probability-without-replacement").answer, "3/10");
  const mixed = 2 / 5 * 3 / 4 + 3 / 5 * 2 / 4;
  assert.ok(Math.abs(mixed - 3 / 5) < 1e-12);
  assert.equal(scenario("math-probability-without-replacement").transfer.answer, "3/5");
  const outcomes = Array.from({ length: 8 }, (_, bits) => bits.toString(2).padStart(3, "0"));
  assert.equal(outcomes.filter((bits) => bits.split("1").length - 1 === 1).length, 3);
  assert.equal(scenario("math-coin-sample-space").transfer.answer, "3/8");
  assert.equal(scenario("math-independent-events").answer, String(1 - (1 - 0.6) * (1 - 0.5)));
  assert.equal(scenario("math-independent-events").transfer.answer, (1 - (1 - 0.7) * (1 - 0.4)).toFixed(2));
});

test("sequence and derivative references include index offsets and derivative sign changes", () => {
  const arithmetic = Array.from({ length: 10 }, (_, index) => 3 + 4 * index);
  assert.equal(scenario("math-arithmetic-sequence").answer, `a₁₀=${arithmetic.at(-1)}，S₁₀=${arithmetic.reduce((sum, value) => sum + value, 0)}`);
  const geometric = Array.from({ length: 4 }, (_, index) => 2 * 3 ** index);
  assert.equal(scenario("math-geometric-sequence").answer, `a₄=${geometric.at(-1)}，S₄=${geometric.reduce((sum, value) => sum + value, 0)}`);
  const f = (x: number) => x ** 3 - 3 * x;
  assert.equal(scenario("math-derivative-extrema").answer, `x=-1处极大值${f(-1)}；x=1处极小值${f(1)}`);
  const derivative = (x: number) => 3 * x ** 2 - 3;
  assert.deepEqual([-2, 0, 2].map((x) => Math.sign(derivative(x))), [1, -1, 1]);
});

test("physics speed and buoyancy references convert total times and cubic centimetres", () => {
  assert.equal(scenario("physics-average-speed").answer, `${((60 + 40) / (10 + 20)).toFixed(2)} m/s`);
  assert.equal(scenario("physics-average-speed").transfer.answer, `${((120 + 80) / (60 + 30 + 40)).toFixed(2)} m/s`);
  assert.equal(scenario("physics-displaced-buoyancy").answer, `${1000 * 10 * 200 * 1e-6} N`);
  assert.equal(scenario("physics-displaced-buoyancy").transfer.answer, `${(800 * 10 * 150 * 1e-6).toFixed(1)} N`);
  assert.equal(scenario("physics-floating-fraction").answer, `${600 / 1000 * 100}%`);
  assert.equal(scenario("physics-floating-fraction").transfer.answer, `${(1 - 500 / 800) * 100}%`);
});

test("physics efficiency, energy and projectile references use independent dimensional calculations", () => {
  const pulley = scenario("physics-pulley-efficiency");
  assert.equal(pulley.answer, `绳端移动${(2 * 0.5).toFixed(1)} m；机械效率约${(100 * 0.5 / (60 * 2 * 0.5) * 100).toFixed(1)}%。`);
  assert.equal(pulley.transfer.answer, `总功${75 * 3 * 0.2} J；机械效率${180 * 0.2 / (75 * 3 * 0.2) * 100}%。`);
  assert.equal(scenario("physics-specific-heat").answer, `${4200 * 0.5 * (40 - 20)} J`);
  assert.equal(scenario("physics-specific-heat").transfer.answer, `${900 * 2 * (80 - 30)} J`);
  const electric = scenario("physics-electric-energy");
  assert.equal(electric.answer, `${(1100 / 1000 * 6 / 60).toFixed(2)} kWh；${1100 / 220} A。`);
  assert.equal(electric.transfer.answer, `${(800 / 1000 * 45 / 60).toFixed(2)} kWh；${(800 / 1000 * 45 / 60 * 0.6).toFixed(2)}元。`);
  const flightTime = Math.sqrt(2 * 1.25 / 10);
  assert.equal(scenario("physics-horizontal-projectile").answer, `${flightTime.toFixed(2)} s；${(4 * flightTime).toFixed(1)} m。`);
  assert.equal(scenario("physics-mechanical-energy").answer, `${Math.sqrt(2 * 10 * 5)} m/s`);
  assert.equal(scenario("physics-mechanical-energy").transfer.answer, `${Math.sqrt(2 * 10 * 3.2)} m/s`);
});

test("chemistry conservation, dilution, solubility and element fractions have checked reference masses", () => {
  assert.equal(scenario("chemistry-mass-conservation").answer, `生成${6 + 16} g二氧化碳；剩余${20 - 16} g氧气。`);
  assert.equal(scenario("chemistry-mass-conservation").transfer.answer, `水${4 + 32} g；剩余氧气${40 - 32} g。`);
  assert.equal(scenario("chemistry-solution-mass-fraction").answer, `${10 / (10 + 90) * 100}%`);
  assert.equal(scenario("chemistry-solution-mass-fraction").transfer.answer, `${20 / (20 + 180 + 50) * 100}%`);
  assert.equal(scenario("chemistry-solubility-crystals").answer, `${(80 - 30) * 100 / 100} g`);
  assert.equal(scenario("chemistry-solubility-crystals").transfer.answer, `${(60 - 20) * 50 / 100} g`);
  assert.equal(scenario("chemistry-element-mass-fraction").answer, `${(2 * 16 / (12 + 2 * 16) * 100).toFixed(1)}%`);
  assert.equal(scenario("chemistry-element-mass-fraction").transfer.answer, `${(2 * 1 / (2 * 1 + 16) * 100).toFixed(1)}%`);
  assert.equal(scenario("chemistry-metal-acid-stoichiometry").answer, `${(6.5 * 2 / 65).toFixed(2)} g`);
  assert.equal(scenario("chemistry-metal-acid-stoichiometry").transfer.answer, `${(2.4 * 2 / 24).toFixed(2)} g`);
});

test("chemistry reference reaction equations conserve each element on both sides", () => {
  for (const id of [
    "chemistry-equation-balancing",
    "chemistry-neutralization",
    "chemistry-displacement-iron-copper",
    "chemistry-carbonate-acid",
    "chemistry-chloride-identification",
  ]) {
    const item = scenario(id);
    for (const answer of [item.answer, item.transfer.answer]) {
      const equationPart = answer.split("；").find((part) => part.includes("→"));
      assert.ok(equationPart, `${id} must include its reference equation`);
      const equation = equationPart.replace(/[↓。]/g, "");
      const sides = equation.split("→");
      assert.equal(sides.length, 2, `${id}: ${equation}`);
      assert.deepEqual(countAtoms(sides[0]), countAtoms(sides[1]), `${id}: ${equation}`);
    }
  }
});

test("chemistry limiting-reactant references consume the limiting amount and retain the excess", () => {
  const item = scenario("chemistry-limiting-reactant");
  const reactionExtent = Math.min(1 / 1, 2 / 3);
  assert.equal(item.answer, `NH₃为4/3 mol（约${(2 * reactionExtent).toFixed(2)} mol）；N₂剩余1/3 mol（约${(1 - reactionExtent).toFixed(2)} mol）。`);
  const transferExtent = Math.min(3 / 2, 2 / 1);
  assert.equal(item.transfer.answer, `生成${(2 * transferExtent).toFixed(1)} mol水，氧气剩余${(2 - transferExtent).toFixed(2)} mol。`);
});
