import { describe, expect, it } from "vitest";

import { ROLLOUT_STEPS } from "@/data/kubernetes-rollout";
import {
  isRolloutInProgress,
  isRolloutLive,
  rolloutPollingInterval,
  rolloutStepStates,
} from "@/utils/kubernetes-rollout";

describe("kubernetes rollout utils", () => {
  it("polls fast while deploying, slowly while live, never when finished", () => {
    expect(rolloutPollingInterval("WAITING_FOR_READY")).toBe(2000);
    expect(rolloutPollingInterval("RUNNING")).toBe(15000);
    expect(rolloutPollingInterval("FAILED")).toBe(0);
    expect(rolloutPollingInterval(undefined)).toBe(0);
  });

  it("classifies statuses", () => {
    expect(isRolloutInProgress("STARTING_CLUSTER")).toBe(true);
    expect(isRolloutInProgress("RUNNING")).toBe(false);
    expect(isRolloutLive("DEGRADED")).toBe(true);
    expect(isRolloutLive("APPLIED")).toBe(false);
  });

  it("marks earlier steps done and the current one active", () => {
    const states = rolloutStepStates(ROLLOUT_STEPS, "DEPLOYING");
    expect(states.slice(0, 4)).toEqual(["done", "done", "done", "done"]);
    expect(states[4]).toBe("current");
    expect(states[5]).toBe("pending");
  });

  it("marks every step done once running", () => {
    expect(rolloutStepStates(ROLLOUT_STEPS, "RUNNING").every((state) => state === "done")).toBe(true);
  });
});
