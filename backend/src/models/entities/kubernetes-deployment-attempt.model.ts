
import {
  Schema,
  default as mongoose,
  type HydratedDocument,
  type Types,
} from 'mongoose';

import {
  defineStateMachine,
} from '../../domain/state-machine/define-state-machine.js';

import {
  baseSchemaOptions,
} from '../plugins/base-schema-options.js';

export const KUBERNETES_ATTEMPT_STATUSES = [
  'STARTED',
  'CHECKING_CLUSTER',
  'STARTING_CLUSTER',
  'PREPARING_NAMESPACE',
  'VALIDATING_MANIFESTS',
  'DEPLOYING',
  'WAITING_FOR_READY',
  'STARTING_PORT_FORWARD',
  'RUNNING',
  'DEGRADED',
  'APPLIED',
  'FAILED',
] as const;

export type KubernetesAttemptStatus =
  (typeof KUBERNETES_ATTEMPT_STATUSES)[number];

/** Statuses of a pipeline still executing (no finishedAt yet). */
export const KUBERNETES_ATTEMPT_IN_PROGRESS: readonly KubernetesAttemptStatus[] = [
  'STARTED',
  'CHECKING_CLUSTER',
  'STARTING_CLUSTER',
  'PREPARING_NAMESPACE',
  'VALIDATING_MANIFESTS',
  'DEPLOYING',
  'WAITING_FOR_READY',
  'STARTING_PORT_FORWARD',
];

/** Intermediate phases a pipeline walks through via `advanceTo`. */
export type KubernetesAttemptPhase = Exclude<
  KubernetesAttemptStatus,
  'STARTED' | 'RUNNING' | 'DEGRADED' | 'APPLIED' | 'FAILED'
>;

export interface AttemptExposure {
  componentName: string;
  serviceName: string;
  servicePort: number;
  primary: boolean;
}

export interface AttemptWorkload {
  name: string;
  images: string[];
  desiredReplicas: number;
  readyReplicas: number;
  availableReplicas: number;
  containerPorts: number[];
}

export interface AttemptService {
  name: string;
  type: string;
  ports: { port: number; targetPort: string; protocol: string }[];
}

export interface AttemptResources {
  deployments: AttemptWorkload[];
  services: AttemptService[];
  inspectedAt: Date;
}

export interface AttemptOutcome {
  output: string;
  resources: AttemptResources;
  exposures: AttemptExposure[];
}

export interface KubernetesDeploymentAttemptFields {
  project: Types.ObjectId;
  plan: Types.ObjectId;
  planVersion: number;
  triggeredBy: Types.ObjectId;
  cluster: string;
  namespace: string;
  status: KubernetesAttemptStatus;
  output?: string;
  errorMessage?: string;
  resources?: AttemptResources;
  exposures: AttemptExposure[];
  startedAt: Date;
  finishedAt?: Date;
}

export interface KubernetesDeploymentAttemptMethods {
  markApplied(
    output: string,
  ): Promise<KubernetesDeploymentAttemptDocument>;

  markFailed(
    message: string,
  ): Promise<KubernetesDeploymentAttemptDocument>;

  advanceTo(
    phase: KubernetesAttemptPhase,
  ): Promise<KubernetesDeploymentAttemptDocument>;

  markRunning(
    outcome: AttemptOutcome,
  ): Promise<KubernetesDeploymentAttemptDocument>;

  markDegraded(
    outcome: AttemptOutcome,
    message: string,
  ): Promise<KubernetesDeploymentAttemptDocument>;
}

export type KubernetesDeploymentAttemptDocument =
  HydratedDocument<
    KubernetesDeploymentAttemptFields,
    KubernetesDeploymentAttemptMethods
  >;

const MACHINE = defineStateMachine<KubernetesAttemptStatus>({
  // APPLIED stays reachable for the legacy synchronous flow.
  STARTED: ['CHECKING_CLUSTER', 'APPLIED', 'FAILED'],
  CHECKING_CLUSTER: ['STARTING_CLUSTER', 'PREPARING_NAMESPACE', 'FAILED'],
  STARTING_CLUSTER: ['PREPARING_NAMESPACE', 'FAILED'],
  PREPARING_NAMESPACE: ['VALIDATING_MANIFESTS', 'FAILED'],
  VALIDATING_MANIFESTS: ['DEPLOYING', 'FAILED'],
  DEPLOYING: ['WAITING_FOR_READY', 'FAILED'],
  // No web component to expose: ready workloads are already RUNNING.
  WAITING_FOR_READY: ['STARTING_PORT_FORWARD', 'RUNNING', 'FAILED'],
  // DEGRADED: workloads Ready in Kubernetes but no URL could be opened.
  STARTING_PORT_FORWARD: ['RUNNING', 'DEGRADED', 'FAILED'],
  RUNNING: [],
  DEGRADED: [],
  APPLIED: [],
  FAILED: [],
});

const exposureSchema = new Schema<AttemptExposure>(
  {
    componentName: { type: String, required: true, trim: true },
    serviceName: { type: String, required: true, trim: true },
    servicePort: { type: Number, required: true, min: 1, max: 65535 },
    primary: { type: Boolean, required: true, default: false },
  },
  { _id: false },
);

const workloadSchema = new Schema<AttemptWorkload>(
  {
    name: { type: String, required: true },
    images: { type: [String], default: [] },
    desiredReplicas: { type: Number, default: 0 },
    readyReplicas: { type: Number, default: 0 },
    availableReplicas: { type: Number, default: 0 },
    containerPorts: { type: [Number], default: [] },
  },
  { _id: false },
);

const servicePortSchema = new Schema(
  {
    port: { type: Number, required: true },
    targetPort: { type: String, required: true },
    protocol: { type: String, required: true },
  },
  { _id: false },
);

const deployedServiceSchema = new Schema<AttemptService>(
  {
    name: { type: String, required: true },
    type: { type: String, required: true },
    ports: { type: [servicePortSchema], default: [] },
  },
  { _id: false },
);

const resourcesSchema = new Schema<AttemptResources>(
  {
    deployments: { type: [workloadSchema], default: [] },
    services: { type: [deployedServiceSchema], default: [] },
    inspectedAt: { type: Date, required: true },
  },
  { _id: false },
);

const schema = new Schema<
  KubernetesDeploymentAttemptFields,
  mongoose.Model<
    KubernetesDeploymentAttemptFields,
    object,
    KubernetesDeploymentAttemptMethods
  >,
  KubernetesDeploymentAttemptMethods
>(
  {
    project: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'Project',
    },
    plan: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'DeploymentPlan',
    },
    planVersion: {
      type: Number,
      required: true,
      min: 1,
    },
    triggeredBy: {
      type: Schema.Types.ObjectId,
      required: true,
      ref: 'User',
    },
    cluster: {
      type: String,
      required: true,
      trim: true,
    },
    namespace: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      required: true,
      enum: KUBERNETES_ATTEMPT_STATUSES,
      default: 'STARTED',
    },
    output: {
      type: String,
      maxlength: 4000,
    },
    errorMessage: {
      type: String,
      maxlength: 2000,
    },
    resources: {
      type: resourcesSchema,
    },
    exposures: {
      type: [exposureSchema],
      default: [],
    },
    startedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    finishedAt: {
      type: Date,
    },
  },
  baseSchemaOptions(),
);

schema.index({
  project: 1,
  plan: 1,
  createdAt: -1,
});

schema.methods.markApplied =
  async function markApplied(
    this: KubernetesDeploymentAttemptDocument,
    output: string,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    MACHINE.assertTransition(this.status, 'APPLIED');

    this.set({
      status: 'APPLIED',
      output: output.slice(0, 4000),
      errorMessage: undefined,
      finishedAt: new Date(),
    });

    return this.save() as Promise<
      KubernetesDeploymentAttemptDocument
    >;
  };

schema.methods.markFailed =
  async function markFailed(
    this: KubernetesDeploymentAttemptDocument,
    message: string,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    MACHINE.assertTransition(this.status, 'FAILED');

    this.set({
      status: 'FAILED',
      errorMessage: message.slice(0, 2000),
      finishedAt: new Date(),
    });

    return this.save() as Promise<
      KubernetesDeploymentAttemptDocument
    >;
  };

schema.methods.advanceTo =
  async function advanceTo(
    this: KubernetesDeploymentAttemptDocument,
    phase: KubernetesAttemptPhase,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    MACHINE.assertTransition(this.status, phase);

    this.set('status', phase);

    return this.save() as Promise<
      KubernetesDeploymentAttemptDocument
    >;
  };

schema.methods.markRunning =
  async function markRunning(
    this: KubernetesDeploymentAttemptDocument,
    outcome: AttemptOutcome,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    MACHINE.assertTransition(this.status, 'RUNNING');

    this.set({
      status: 'RUNNING',
      output: outcome.output.slice(0, 4000),
      resources: outcome.resources,
      exposures: outcome.exposures,
      errorMessage: undefined,
      finishedAt: new Date(),
    });

    return this.save() as Promise<
      KubernetesDeploymentAttemptDocument
    >;
  };

schema.methods.markDegraded =
  async function markDegraded(
    this: KubernetesDeploymentAttemptDocument,
    outcome: AttemptOutcome,
    message: string,
  ): Promise<KubernetesDeploymentAttemptDocument> {
    MACHINE.assertTransition(this.status, 'DEGRADED');

    this.set({
      status: 'DEGRADED',
      output: outcome.output.slice(0, 4000),
      resources: outcome.resources,
      exposures: outcome.exposures,
      errorMessage: message.slice(0, 2000),
      finishedAt: new Date(),
    });

    return this.save() as Promise<
      KubernetesDeploymentAttemptDocument
    >;
  };

export const KUBERNETES_DEPLOYMENT_ATTEMPT_MODEL_NAME =
  'KubernetesDeploymentAttempt' as const;

export const KubernetesDeploymentAttempt =
  mongoose.model<
    KubernetesDeploymentAttemptFields,
    mongoose.Model<
      KubernetesDeploymentAttemptFields,
      object,
      KubernetesDeploymentAttemptMethods
    >
  >(
    KUBERNETES_DEPLOYMENT_ATTEMPT_MODEL_NAME,
    schema,
  );
