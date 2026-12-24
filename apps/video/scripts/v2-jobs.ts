import { buildV2SentenceJobs } from '../src/tutorial/v2/plan.js';

const jobs = buildV2SentenceJobs();
console.log(JSON.stringify(jobs, null, 2));
