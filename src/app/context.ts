import type { Store } from '../storage/db';
import type { Outputs } from './outputs';
import type { RefineJobs } from './refine-jobs';
import type { Router } from './router';

/** Shared app services handed to screens. */
export interface App {
  store(): Store | null;
  outputs: Outputs;
  jobs: RefineJobs;
  router: Router;
}
