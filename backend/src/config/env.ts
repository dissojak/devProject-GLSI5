import { z } from 'zod';

/**
 * Environment contract. Parsed and validated ONCE at startup (getEnv is
 * memoized). The process fails fast with a readable message if anything is
 * missing or malformed - never silently default to an unsafe configuration.
 */

const ENV_NODE_ENV = ['development', 'test', 'production'] as const;
const ENV_LOG_LEVEL = ['debug', 'info', 'warn', 'error'] as const;
const ENV_KUBE_CLUSTER_PROVIDER = ['minikube', 'remote'] as const;
const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const KUBE_CONTEXT_NAME = /^[A-Za-z0-9._@:/-]{1,253}$/;

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(ENV_NODE_ENV).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().trim().min(1, 'MONGODB_URI is required'),
  CORS_ORIGINS: z.string().trim().min(1, 'CORS_ORIGINS is required (comma-separated origins list, `*` wildcards allowed)'),
  LOG_LEVEL: z.enum(ENV_LOG_LEVEL).default('info'),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .trim()
    .refine(
      (value) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === 32,
      'TOKEN_ENCRYPTION_KEY must be base64 that decodes to exactly 32 bytes (openssl rand -base64 32)',
    ),
  GITHUB_CLIENT_ID: z.string().trim().min(1, 'GITHUB_CLIENT_ID is required'),
  GITHUB_CLIENT_SECRET: z.string().trim().min(1, 'GITHUB_CLIENT_SECRET is required'),
  GITHUB_AUTOMATION_TOKEN: z.string().trim().optional(),
  GITHUB_CALLBACK_URL: z.string().trim().url('GITHUB_CALLBACK_URL must be a valid URL'),
  FRONTEND_URL: z.string().trim().url('FRONTEND_URL must be a valid URL'),
  SESSION_SECRET: z
    .string()
    .trim()
    .min(32, 'SESSION_SECRET must be at least 32 bytes'),
  N8N_ANALYSIS_WEBHOOK_URL: z
    .string()
    .trim()
    .url('N8N_ANALYSIS_WEBHOOK_URL must be a valid URL'),
  N8N_SHARED_SECRET: z
    .string()
    .trim()
    .min(32, 'N8N_SHARED_SECRET must be at least 32 bytes'),
  N8N_AI_AUDIT_WEBHOOK_URL: z
    .string()
    .trim()
    .url('N8N_AI_AUDIT_WEBHOOK_URL must be a valid URL'),
  N8N_DEPLOYMENT_WEBHOOK_URL: z
    .string()
    .trim()
    .url('N8N_DEPLOYMENT_WEBHOOK_URL must be a valid URL')
    .optional(),
  N8N_AI_PLAN_WEBHOOK_URL: z
    .string()
    .trim()
    .url('N8N_AI_PLAN_WEBHOOK_URL must be a valid URL'),
  // Kubernetes deployment target (development deploy pipeline).
  KUBE_CLUSTER_PROVIDER: z.enum(ENV_KUBE_CLUSTER_PROVIDER).default('minikube'),
  KUBE_CONTEXT: z.string().trim().regex(KUBE_CONTEXT_NAME, 'KUBE_CONTEXT must be a kubectl context name').default('minikube'),
  KUBE_MINIKUBE_PROFILE: z.string().trim().regex(KUBE_CONTEXT_NAME, 'KUBE_MINIKUBE_PROFILE must be a profile name').default('minikube'),
  KUBE_NAMESPACE: z.string().trim().max(63).regex(DNS_LABEL, 'KUBE_NAMESPACE must be a DNS label').default('deploymentplanner-dev'),
  // Port-forward URLs only work when the browser runs on the backend's machine.
  KUBE_PORT_FORWARD_ENABLED: z.enum(['true', 'false']).default('true'),
  KUBE_APP_URL_HOST: z.string().trim().regex(/^[A-Za-z0-9.-]{1,253}$/, 'KUBE_APP_URL_HOST must be a hostname').default('localhost'),
  KUBE_PORT_FORWARD_MAX: z.coerce.number().int().min(1).max(50).default(10),
});

export type Env = {
  nodeEnv: (typeof ENV_NODE_ENV)[number];
  port: number;
  mongodbUri: string;
  corsOrigins: (string | RegExp)[];
  logLevel: (typeof ENV_LOG_LEVEL)[number];
  tokenEncryptionKey: Buffer;
  githubClientId: string;
  githubClientSecret: string;
  githubAutomationToken?: string | undefined;
  githubCallbackUrl: string;
  frontendUrl: string;
  sessionSecret: string;
  n8nAnalysisWebhookUrl: string;
  n8nSharedSecret: string;
  n8nAiAuditWebhookUrl: string;
  n8nDeploymentWebhookUrl: string;
  n8nAiPlanWebhookUrl: string;
  kubernetes: {
    clusterProvider: (typeof ENV_KUBE_CLUSTER_PROVIDER)[number];
    context: string;
    minikubeProfile: string;
    namespace: string;
    portForwardEnabled: boolean;
    appUrlHost: string;
    portForwardMax: number;
  };
};

let cachedEnv: Env | undefined;

/**
 * `*` in an origin matches one run of host/port characters (no `/`, `:` or
 * `.`), so `http://localhost:30*` allows ports 3000-3099 but can never be
 * stretched into another host. Literal origins stay plain strings.
 */
function toOriginMatcher(origin: string): string | RegExp {
  if (!origin.includes('*')) {
    return origin;
  }
  const pattern = origin
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[^/:.]*');
  return new RegExp(`^${pattern}$`);
}

function parseOrigins(raw: string): (string | RegExp)[] {
  const origins = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map(toOriginMatcher);
  if (origins.length === 0) {
    throw new Error('CORS_ORIGINS must contain at least one origin');
  }
  return origins;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = RawEnvSchema.safeParse(source);

  if (!parsed.success) {
    const lines = parsed.error.issues.map(
      (issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`,
    );
    const banner = [
      'Invalid environment configuration:',
      ...lines,
      'Fix the variables above (see .env.example) and start again.',
    ].join('\n');
    // stderr (not console) because the logger cannot exist before a valid env.
    process.stderr.write(`${banner}\n`);
    throw new Error('Invalid environment configuration');
  }

  return {
    nodeEnv: parsed.data.NODE_ENV,
    port: parsed.data.PORT,
    mongodbUri: parsed.data.MONGODB_URI,
    corsOrigins: parseOrigins(parsed.data.CORS_ORIGINS),
    logLevel: parsed.data.LOG_LEVEL,
    tokenEncryptionKey: Buffer.from(parsed.data.TOKEN_ENCRYPTION_KEY, 'base64'),
    githubClientId: parsed.data.GITHUB_CLIENT_ID,
    githubClientSecret: parsed.data.GITHUB_CLIENT_SECRET,
    githubAutomationToken: parsed.data.GITHUB_AUTOMATION_TOKEN,
    githubCallbackUrl: parsed.data.GITHUB_CALLBACK_URL,
    frontendUrl: parsed.data.FRONTEND_URL,
    sessionSecret: parsed.data.SESSION_SECRET,
    n8nAnalysisWebhookUrl: parsed.data.N8N_ANALYSIS_WEBHOOK_URL,
    n8nSharedSecret: parsed.data.N8N_SHARED_SECRET,
    n8nAiAuditWebhookUrl: parsed.data.N8N_AI_AUDIT_WEBHOOK_URL,
    n8nDeploymentWebhookUrl: parsed.data.N8N_DEPLOYMENT_WEBHOOK_URL ?? '',
    n8nAiPlanWebhookUrl: parsed.data.N8N_AI_PLAN_WEBHOOK_URL,
    kubernetes: {
      clusterProvider: parsed.data.KUBE_CLUSTER_PROVIDER,
      context: parsed.data.KUBE_CONTEXT,
      minikubeProfile: parsed.data.KUBE_MINIKUBE_PROFILE,
      namespace: parsed.data.KUBE_NAMESPACE,
      portForwardEnabled: parsed.data.KUBE_PORT_FORWARD_ENABLED === 'true',
      appUrlHost: parsed.data.KUBE_APP_URL_HOST,
      portForwardMax: parsed.data.KUBE_PORT_FORWARD_MAX,
    },
  };
}

export function getEnv(): Env {
  cachedEnv ??= loadEnv();
  return cachedEnv;
}
