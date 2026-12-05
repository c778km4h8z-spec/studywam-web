import { chemistryScenarios } from "./chemistry.ts";
import { mathScenarios } from "./math.ts";
import { physicsScenarios } from "./physics.ts";
import type { Scenario } from "../learningTypes.ts";

export { chemistryScenarios, mathScenarios, physicsScenarios };
export const LEARNING_SCENARIOS: Scenario[] = [
  ...mathScenarios,
  ...physicsScenarios,
  ...chemistryScenarios,
];
