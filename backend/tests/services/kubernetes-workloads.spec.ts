import { describe, expect, it, vi } from 'vitest';

import type {
  KubectlDeploymentClient,
} from '../../src/services/kubernetes-deployment/kubectl-deployment.client.js';

import type {
  PlanComponent,
} from '../../src/models/entities/deployment-plan.model.js';

import type {
  ManifestOutput,
} from '../../src/services/kubernetes-manifests/kubernetes-manifest.builder.js';

import {
  createWorkloadReadiness,
  diagnosePods,
} from '../../src/services/kubernetes-rollout/workload-readiness.js';

import {
  summarizeDeployment,
  summarizeService,
} from '../../src/services/kubernetes-rollout/workload-inspector.js';

import {
  planApplicationExposures,
} from '../../src/services/kubernetes-rollout/application-exposure.js';

function pod(name: string, status: object) {
  return { metadata: { name }, status };
}

function waiting(reason: string) {
  return { phase: 'Pending', containerStatuses: [{ ready: false, state: { waiting: { reason } } }] };
}

function readinessWith(rolloutOk: boolean, pods: object[]) {
  const kubectl = {
    rolloutStatus: vi.fn().mockResolvedValue({
      success: rolloutOk,
      output: rolloutOk ? 'successfully rolled out' : 'error: timed out waiting for the condition',
    }),
    listPodsJson: vi.fn().mockResolvedValue({ items: pods }),
  } as unknown as KubectlDeploymentClient;
  return { readiness: createWorkloadReadiness(kubectl, 5), kubectl };
}

describe('Workload readiness', () => {
  it('resolves when every deployment rolls out (pods available)', async () => {
    const { readiness, kubectl } = readinessWith(true, []);

    await readiness.waitForDeployments(['web', 'api']);

    expect(kubectl.rolloutStatus).toHaveBeenCalledWith('web', 5);
    expect(kubectl.rolloutStatus).toHaveBeenCalledWith('api', 5);
  });

  it('explains an ImagePullBackOff', async () => {
    const { readiness } = readinessWith(false, [pod('web-1', waiting('ImagePullBackOff'))]);

    await expect(readiness.waitForDeployment('web'))
      .rejects.toThrow(/ImagePullBackOff - the image cannot be pulled/);
  });

  it('explains a CrashLoopBackOff', async () => {
    const { readiness } = readinessWith(false, [pod('web-1', waiting('CrashLoopBackOff'))]);

    await expect(readiness.waitForDeployment('web')).rejects.toThrow(/keeps crashing/);
  });

  it('reports a plain timeout when no pod explains it', async () => {
    const { readiness } = readinessWith(false, []);

    await expect(readiness.waitForDeployment('web')).rejects.toThrow(/timed out/);
  });

  it('diagnoses insufficient resources and failing readiness probes', () => {
    const diagnoses = diagnosePods({
      items: [
        pod('a', {
          phase: 'Pending',
          conditions: [{ type: 'PodScheduled', status: 'False', reason: 'Unschedulable', message: '0/1 nodes: Insufficient cpu' }],
        }),
        pod('b', { phase: 'Running', containerStatuses: [{ ready: false, state: {} }] }),
        pod('c', { phase: 'Running', containerStatuses: [{ ready: true, state: {} }] }),
      ],
    });

    expect(diagnoses.map((item) => item.reason)).toEqual(['Unschedulable', 'NotReady']);
    expect(diagnoses[0]?.hint).toMatch(/Insufficient resources/);
  });
});

describe('Workload inspection', () => {
  it('summarizes deployments and services from kubectl JSON', () => {
    const deployment = summarizeDeployment({
      metadata: { name: 'web' },
      spec: { replicas: 2, template: { spec: { containers: [{ image: 'ghcr.io/x/web:1', ports: [{ containerPort: 80 }] }] } } },
      status: { readyReplicas: 2, availableReplicas: 2 },
    }, 'fallback');

    expect(deployment).toEqual({
      name: 'web', images: ['ghcr.io/x/web:1'], desiredReplicas: 2,
      readyReplicas: 2, availableReplicas: 2, containerPorts: [80],
    });

    expect(summarizeService({
      metadata: { name: 'web' },
      spec: { type: 'ClusterIP', ports: [{ port: 80, targetPort: 8080, protocol: 'TCP' }] },
    }, 'x')).toEqual({ name: 'web', type: 'ClusterIP', ports: [{ port: 80, targetPort: '8080', protocol: 'TCP' }] });
  });
});

describe('Application exposure', () => {
  const component = (name: string, type: PlanComponent['type'], port: number | null, servicePort?: number) =>
    ({ name, type, containerPort: port, servicePort }) as PlanComponent;
  const service = (componentName: string) =>
    ({ kind: 'K8S_SERVICE', componentName }) as ManifestOutput;

  it('exposes frontend (primary) and backend, never the database', () => {
    const exposures = planApplicationExposures(
      [
        component('Api', 'BACKEND', 3000),
        component('Mongo', 'DATABASE', 27017),
        component('Web', 'FRONTEND', 80, 8080),
      ],
      [service('api'), service('mongo'), service('web')],
    );

    expect(exposures).toEqual([
      { componentName: 'Web', serviceName: 'web', servicePort: 8080, primary: true },
      { componentName: 'Api', serviceName: 'api', servicePort: 3000, primary: false },
    ]);
  });

  it('makes a backend-only app primary and skips components without a Service', () => {
    const exposures = planApplicationExposures(
      [component('Api', 'BACKEND', 3000), component('Jobs', 'WORKER', null)],
      [service('api')],
    );

    expect(exposures).toEqual([
      { componentName: 'Api', serviceName: 'api', servicePort: 3000, primary: true },
    ]);
  });
});
