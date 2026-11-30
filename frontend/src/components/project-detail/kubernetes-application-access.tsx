"use client";

import { useState } from "react";

import { KubernetesRolloutStatusChip } from "@/components/project-detail/kubernetes-rollout-status-chip";
import {
  KUBERNETES_ROLLOUT_TEXT,
  PORT_FORWARD_ACTIONS,
  PORT_FORWARD_STATUS,
} from "@/data/kubernetes-rollout";
import { Button, buttonClass } from "@/shared/button";
import type { KubernetesRollout, PortForwardAction } from "@/types/kubernetes-rollout";

interface KubernetesApplicationAccessProps {
  rollout: KubernetesRollout;
  pending: boolean;
  refreshing: boolean;
  onAction: (action: PortForwardAction) => void;
  onRefresh: () => void;
}

export function KubernetesApplicationAccess({
  rollout,
  pending,
  refreshing,
  onAction,
  onRefresh,
}: KubernetesApplicationAccessProps) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(url: string): Promise<void> {
    await navigator.clipboard.writeText(url);
    setCopied(url);
  }

  return (
    <section className="mt-4 rounded-xl border border-steel/50 bg-abyss p-4">
      <h5 className="font-display text-body-md font-semibold text-foam">
        {KUBERNETES_ROLLOUT_TEXT.access}
      </h5>

      {rollout.applicationUrls.length === 0 ? (
        <p role="status" className="mt-2 text-body-sm text-champagne">
          {KUBERNETES_ROLLOUT_TEXT.urlUnavailable}
        </p>
      ) : (
        <ul className="mt-3 grid gap-3">
          {rollout.applicationUrls.map((entry) => (
            <li key={entry.url} className="flex flex-wrap items-center gap-3">
              <span className="text-body-sm text-mist">{entry.componentName}</span>
              <a
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer"
                className={buttonClass(entry.primary ? "primary" : "teal", undefined, "sm")}
              >
                {KUBERNETES_ROLLOUT_TEXT.openApplication}
              </a>
              <code className="font-mono text-code-sm text-ice">{entry.url}</code>
              <Button variant="champagne" size="sm" onClick={() => void copy(entry.url)}>
                {copied === entry.url ? KUBERNETES_ROLLOUT_TEXT.copied : KUBERNETES_ROLLOUT_TEXT.copyUrl}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <ul className="mt-4 grid gap-2">
        {rollout.portForward.map((forward) => (
          <li key={forward.serviceName} className="flex flex-wrap items-center gap-2 text-body-sm text-mist">
            <span className="font-mono text-code-sm text-ice">{forward.serviceName}</span>
            <KubernetesRolloutStatusChip
              label={PORT_FORWARD_STATUS[forward.status].label}
              tone={PORT_FORWARD_STATUS[forward.status].tone}
            />
            <span>
              {forward.localPort ?? "-"} → {forward.targetPort}
            </span>
            {forward.restarts > 0 ? (
              <span>
                {KUBERNETES_ROLLOUT_TEXT.restarts}: {forward.restarts}
              </span>
            ) : null}
            {forward.lastError && forward.status !== "ACTIVE" ? (
              <span className="text-crimson">{forward.lastError}</span>
            ) : null}
          </li>
        ))}
      </ul>

      <div className="mt-4 flex flex-wrap gap-2">
        {PORT_FORWARD_ACTIONS.map((row) => (
          <Button
            key={row.action}
            variant={row.variant}
            size="sm"
            disabled={pending}
            onClick={() => onAction(row.action)}
          >
            {row.label}
          </Button>
        ))}
        <Button variant="teal" size="sm" disabled={refreshing} onClick={onRefresh}>
          {KUBERNETES_ROLLOUT_TEXT.refresh}
        </Button>
      </div>

      <p className="mt-3 text-body-sm text-mist">{KUBERNETES_ROLLOUT_TEXT.urlLocalOnly}</p>
    </section>
  );
}
