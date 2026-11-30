export type KubernetesRolloutStatus =
  | "STARTED"
  | "CHECKING_CLUSTER"
  | "STARTING_CLUSTER"
  | "PREPARING_NAMESPACE"
  | "VALIDATING_MANIFESTS"
  | "DEPLOYING"
  | "WAITING_FOR_READY"
  | "STARTING_PORT_FORWARD"
  | "RUNNING"
  | "DEGRADED"
  | "APPLIED"
  | "FAILED";

export type PortForwardStatus =
  | "STARTING"
  | "ACTIVE"
  | "RESTARTING"
  | "STOPPED"
  | "FAILED";

export type PortForwardAction = "start" | "stop" | "restart";

export interface ApplicationUrl {
  componentName: string;
  url: string;
  primary: boolean;
}

export interface PortForwardView {
  componentName: string;
  serviceName: string;
  primary: boolean;
  status: PortForwardStatus;
  localPort: number | null;
  targetPort: number;
  url: string | null;
  restarts: number;
  lastError: string | null;
  lastCheckedAt: string | null;
}

export interface DeployedWorkload {
  name: string;
  images: string[];
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  containerPorts: number[];
}

export interface DeployedService {
  name: string;
  type: string;
  ports: { port: number; targetPort: string; protocol: string }[];
}

export interface KubernetesRollout {
  deploymentId: string;
  status: KubernetesRolloutStatus;
  context: string;
  namespace: string;
  planVersion: number;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
  output: string | null;
  resources: {
    deployments: DeployedWorkload[];
    services: DeployedService[];
    inspectedAt: string;
  } | null;
  applicationUrl: string | null;
  applicationUrls: ApplicationUrl[];
  portForward: PortForwardView[];
}

export interface KubernetesRolloutResponse {
  message: string;
  data: KubernetesRollout;
}

export interface KubernetesRolloutParams {
  projectId: string;
  planId: string;
}

export interface PortForwardActionParams extends KubernetesRolloutParams {
  deploymentId: string;
  action: PortForwardAction;
}

export type RolloutTone = "progress" | "success" | "warning" | "danger";

export interface RolloutStepRow {
  status: KubernetesRolloutStatus;
  label: string;
}

export interface PortForwardActionRow {
  action: PortForwardAction;
  label: string;
  variant: "teal" | "champagne" | "danger";
}

export type RolloutStepState = "done" | "current" | "pending";
