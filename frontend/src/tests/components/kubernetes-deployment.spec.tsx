// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { KubernetesRollout } from "@/types/kubernetes-rollout";

const state = vi.hoisted(() => ({
  rollout: undefined as unknown,
  inProgress: false,
  runAction: vi.fn(async () => undefined),
  start: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-kubernetes-rollout", () => ({
  rolloutErrorMessage: (_error: unknown, fallback: string) => fallback,
  useKubernetesRollout: () => ({
    rollout: state.rollout,
    inProgress: state.inProgress,
    isLoading: false,
    isFetching: false,
    notDeployedYet: state.rollout === undefined,
    loadFailed: false,
    refresh: vi.fn(),
    start: state.start,
    starting: false,
    runAction: state.runAction,
    actionPending: false,
  }),
}));

import { KubernetesDeployment } from "@/components/project-detail/kubernetes-deployment";

function rollout(overrides: Partial<KubernetesRollout> = {}): KubernetesRollout {
  return {
    deploymentId: "d1",
    status: "RUNNING",
    context: "minikube",
    namespace: "deploymentplanner-dev",
    planVersion: 5,
    startedAt: "2026-11-30T10:00:00Z",
    finishedAt: "2026-11-30T10:02:00Z",
    errorMessage: null,
    output: null,
    resources: {
      deployments: [{
        name: "moviematchlibrary-frontend", images: ["ghcr.io/acme/web:v5"],
        desiredReplicas: 1, readyReplicas: 1, availableReplicas: 1, containerPorts: [80],
      }],
      services: [{ name: "moviematchlibrary-frontend", type: "ClusterIP", ports: [{ port: 80, targetPort: "80", protocol: "TCP" }] }],
      inspectedAt: "2026-11-30T10:02:00Z",
    },
    applicationUrl: "http://localhost:18080",
    applicationUrls: [
      { componentName: "frontend", url: "http://localhost:18080", primary: true },
      { componentName: "backend", url: "http://localhost:18081", primary: false },
    ],
    portForward: [{
      componentName: "frontend", serviceName: "moviematchlibrary-frontend", primary: true,
      status: "ACTIVE", localPort: 18080, targetPort: 80, url: "http://localhost:18080",
      restarts: 0, lastError: null, lastCheckedAt: null,
    }],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  state.rollout = undefined;
  state.inProgress = false;
});

describe("Kubernetes deployment panel", () => {
  it("shows the application URLs once running", () => {
    state.rollout = rollout();
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    expect(screen.getByText("http://localhost:18080")).toBeTruthy();
    expect(screen.getByText("http://localhost:18081")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("ghcr.io/acme/web:v5", { exact: false })).toBeTruthy();
  });

  it("opens the application in a new tab", () => {
    state.rollout = rollout();
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    const [primary] = screen.getAllByRole("link", { name: "Open Application" });
    expect(primary?.getAttribute("href")).toBe("http://localhost:18080");
    expect(primary?.getAttribute("target")).toBe("_blank");
    expect(primary?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("never offers a link while the tunnel is down", () => {
    state.rollout = rollout({
      applicationUrl: null,
      applicationUrls: [],
      portForward: [{
        componentName: "frontend", serviceName: "moviematchlibrary-frontend", primary: true,
        status: "RESTARTING", localPort: null, targetPort: 80, url: null,
        restarts: 1, lastError: "lost connection to pod", lastCheckedAt: null,
      }],
    });
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    expect(screen.queryByRole("link", { name: "Open Application" })).toBeNull();
    expect(screen.getByText("Reconnecting")).toBeTruthy();
    expect(screen.getByText("lost connection to pod")).toBeTruthy();
  });

  it("runs port-forward actions", () => {
    state.rollout = rollout();
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    fireEvent.click(screen.getByRole("button", { name: "Restart port forwarding" }));
    expect(state.runAction).toHaveBeenCalledWith("restart");
  });

  it("shows progress and disables deploy while a deployment runs", () => {
    state.rollout = rollout({ status: "WAITING_FOR_READY", applicationUrls: [], portForward: [], resources: null });
    state.inProgress = true;
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    expect(screen.getByRole("button", { name: "Deployment in progress..." })).toHaveProperty("disabled", true);
    expect(screen.getByText("Wait for the pods to be Ready")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Open Application" })).toBeNull();
  });

  it("shows the failure reason", () => {
    state.rollout = rollout({ status: "FAILED", errorMessage: "Deployment \"web\" did not become available: ImagePullBackOff" });
    render(<KubernetesDeployment projectId="p" planId="plan" eligible />);

    expect(screen.getByRole("alert").textContent).toMatch(/ImagePullBackOff/);
  });
});
