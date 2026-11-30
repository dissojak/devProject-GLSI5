
import {
  KUBERNETES_ATTEMPT_IN_PROGRESS,
  KubernetesDeploymentAttempt,
  type KubernetesDeploymentAttemptFields,
  type KubernetesDeploymentAttemptMethods,
} from '../models/entities/kubernetes-deployment-attempt.model.js';

import {
  BaseRepository,
} from './base.repository.js';

export class KubernetesDeploymentAttemptRepository
  extends BaseRepository<
    KubernetesDeploymentAttemptFields,
    KubernetesDeploymentAttemptMethods
  > {
  constructor() {
    super(KubernetesDeploymentAttempt);
  }

  listByPlan(
    projectId: string,
    planId: string,
    page: number,
    limit: number,
  ) {
    return this.paginate(
      {
        project: projectId,
        plan: planId,
      },
      {
        page,
        limit,
        sort: { createdAt: -1 },
      },
    );
  }

  /** Owner check lives IN the query (anti-IDOR): foreign = not found. */
  findByIdForPlan(
    attemptId: string,
    projectId: string,
    planId: string,
  ) {
    return this.findOne({
      _id: attemptId,
      project: projectId,
      plan: planId,
    });
  }

  async findLatestForPlan(
    projectId: string,
    planId: string,
  ) {
    const page = await this.listByPlan(projectId, planId, 1, 1);
    return page.items[0] ?? null;
  }

  findInProgressForProject(projectId: string) {
    return this.findOne({
      project: projectId,
      status: { $in: KUBERNETES_ATTEMPT_IN_PROGRESS },
    });
  }
}
