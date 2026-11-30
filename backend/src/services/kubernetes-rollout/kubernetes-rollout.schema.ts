import { z } from 'zod';

import {
  hexIdSchema,
} from '../../shared/validation/request-validation.js';

import {
  manifestParamsSchema,
} from '../kubernetes-manifests/kubernetes-manifest.schema.js';

export const rolloutParamsSchema = manifestParamsSchema;

export const rolloutDeploymentParamsSchema = z.strictObject({
  ...manifestParamsSchema.shape,
  deploymentId: hexIdSchema,
});

export const rolloutConfirmationSchema = z.strictObject({
  confirm: z.literal(true),
});
