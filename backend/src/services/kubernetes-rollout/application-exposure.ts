import type {
  PlanComponentType,
} from '../../domain/enums/plan.enums.js';

import type {
  AttemptExposure,
} from '../../models/entities/kubernetes-deployment-attempt.model.js';

import type {
  PlanComponent,
} from '../../models/entities/deployment-plan.model.js';

import type {
  ManifestOutput,
} from '../kubernetes-manifests/kubernetes-manifest.builder.js';

import {
  toKubernetesName,
} from '../kubernetes-manifests/kubernetes-name.js';

/**
 * Component types reachable from the browser, in PRIMARY-priority order.
 * DATABASE / WORKER / OTHER are never exposed. Extending exposure = one entry.
 */
export const EXPOSABLE_COMPONENT_TYPES: readonly PlanComponentType[] = [
  'FRONTEND',
  'BACKEND',
];

function rankOf(component: PlanComponent): number {
  return EXPOSABLE_COMPONENT_TYPES.indexOf(component.type);
}

/**
 * Decides which Services get a URL, from the APPROVED plan + manifests only:
 * an exposable component with a generated Service manifest. The first one in
 * priority order is the primary entry point.
 */
export function planApplicationExposures(
  components: readonly PlanComponent[],
  manifests: readonly ManifestOutput[],
): AttemptExposure[] {
  const services = new Set(
    manifests
      .filter((file) => file.kind === 'K8S_SERVICE')
      .map((file) => file.componentName),
  );

  const exposable = components
    .filter((component) => rankOf(component) >= 0)
    .filter((component) => services.has(toKubernetesName(component.name)))
    .filter((component) => component.containerPort !== null)
    .sort((left, right) => rankOf(left) - rankOf(right));

  return exposable.map((component, index) => ({
    componentName: component.name,
    serviceName: toKubernetesName(component.name),
    servicePort: component.servicePort ?? (component.containerPort as number),
    primary: index === 0,
  }));
}
