import { KUBERNETES_ROLLOUT_TEXT } from "@/data/kubernetes-rollout";
import type { KubernetesRollout } from "@/types/kubernetes-rollout";

interface KubernetesRolloutResourcesProps {
  rollout: KubernetesRollout;
}

export function KubernetesRolloutResources({ rollout }: KubernetesRolloutResourcesProps) {
  const resources = rollout.resources;

  return (
    <section className="mt-4 rounded-xl border border-steel/50 bg-abyss p-4">
      <h5 className="font-display text-body-md font-semibold text-foam">
        {KUBERNETES_ROLLOUT_TEXT.resources}
      </h5>

      <dl className="mt-3 grid grid-cols-1 gap-2 text-body-sm sm:grid-cols-3">
        <div>
          <dt className="text-mist">{KUBERNETES_ROLLOUT_TEXT.cluster}</dt>
          <dd className="text-foam">{rollout.context}</dd>
        </div>
        <div>
          <dt className="text-mist">{KUBERNETES_ROLLOUT_TEXT.namespace}</dt>
          <dd className="text-foam">{rollout.namespace}</dd>
        </div>
        <div>
          <dt className="text-mist">{KUBERNETES_ROLLOUT_TEXT.planVersion}</dt>
          <dd className="text-foam">v{rollout.planVersion}</dd>
        </div>
      </dl>

      {resources ? (
        <>
          <h6 className="mt-4 text-body-sm font-semibold text-foam">{KUBERNETES_ROLLOUT_TEXT.deployments}</h6>
          <ul className="mt-2 grid gap-2">
            {resources.deployments.map((deployment) => (
              <li key={deployment.name} className="rounded-lg border border-steel/40 p-3 text-body-sm">
                <p className="font-mono text-code-sm text-ice">{deployment.name}</p>
                <p className="mt-1 break-all text-mist">
                  {KUBERNETES_ROLLOUT_TEXT.image}: {deployment.images.join(", ")}
                </p>
                <p className="mt-1 text-mist">
                  {KUBERNETES_ROLLOUT_TEXT.replicas}: {deployment.readyReplicas}/{deployment.desiredReplicas}
                  {deployment.containerPorts.length > 0
                    ? ` · ${KUBERNETES_ROLLOUT_TEXT.ports}: ${deployment.containerPorts.join(", ")}`
                    : ""}
                </p>
              </li>
            ))}
          </ul>

          <h6 className="mt-4 text-body-sm font-semibold text-foam">{KUBERNETES_ROLLOUT_TEXT.services}</h6>
          <ul className="mt-2 grid gap-2">
            {resources.services.map((service) => (
              <li key={service.name} className="rounded-lg border border-steel/40 p-3 text-body-sm">
                <p className="font-mono text-code-sm text-ice">{service.name}</p>
                <p className="mt-1 text-mist">
                  {service.type} ·{" "}
                  {service.ports.map((port) => `${port.port}→${port.targetPort}/${port.protocol}`).join(", ")}
                </p>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
