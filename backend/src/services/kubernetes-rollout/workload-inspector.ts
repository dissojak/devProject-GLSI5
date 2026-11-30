import type {
  KubectlDeploymentClient,
} from '../kubernetes-deployment/kubectl-deployment.client.js';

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

export interface DeployedResources {
  deployments: DeployedWorkload[];
  services: DeployedService[];
  inspectedAt: Date;
}

interface DeploymentJson {
  metadata?: { name?: string };
  spec?: {
    replicas?: number;
    template?: {
      spec?: {
        containers?: { image?: string; ports?: { containerPort?: number }[] }[];
      };
    };
  };
  status?: { readyReplicas?: number; availableReplicas?: number };
}

interface ServiceJson {
  metadata?: { name?: string };
  spec?: {
    type?: string;
    ports?: { port?: number; targetPort?: number | string; protocol?: string }[];
  };
}

export function summarizeDeployment(json: unknown, fallbackName: string): DeployedWorkload {
  const deployment = (json ?? {}) as DeploymentJson;
  const containers = deployment.spec?.template?.spec?.containers ?? [];

  return {
    name: deployment.metadata?.name ?? fallbackName,
    images: containers.flatMap((c) => (c.image ? [c.image] : [])),
    desiredReplicas: deployment.spec?.replicas ?? 0,
    readyReplicas: deployment.status?.readyReplicas ?? 0,
    availableReplicas: deployment.status?.availableReplicas ?? 0,
    containerPorts: containers.flatMap((c) =>
      (c.ports ?? []).flatMap((p) => (p.containerPort ? [p.containerPort] : []))),
  };
}

export function summarizeService(json: unknown, fallbackName: string): DeployedService {
  const service = (json ?? {}) as ServiceJson;

  return {
    name: service.metadata?.name ?? fallbackName,
    type: service.spec?.type ?? 'ClusterIP',
    ports: (service.spec?.ports ?? []).map((p) => ({
      port: p.port ?? 0,
      targetPort: String(p.targetPort ?? p.port ?? ''),
      protocol: p.protocol ?? 'TCP',
    })),
  };
}

/**
 * Reads back ONLY the resources named by the approved manifests (never a
 * namespace-wide listing), so another project's workloads never leak in.
 */
export function createWorkloadInspector(kubectl: KubectlDeploymentClient) {
  async function inspect(
    deploymentNames: readonly string[],
    serviceNames: readonly string[],
  ): Promise<DeployedResources> {
    const [deployments, services] = await Promise.all([
      Promise.all(deploymentNames.map(async (name) =>
        summarizeDeployment(await kubectl.getJson('deployment', name), name))),
      Promise.all(serviceNames.map(async (name) =>
        summarizeService(await kubectl.getJson('service', name), name))),
    ]);

    return { deployments, services, inspectedAt: new Date() };
  }

  return { inspect };
}

export type WorkloadInspector = ReturnType<typeof createWorkloadInspector>;
