import { readFileSync } from 'node:fs';
import { buildV7SentenceJobs } from '../src/tutorial/v7/plan.js';

const storyboard = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : undefined;
const jobs = buildV7SentenceJobs(storyboard);
console.log(JSON.stringify(jobs, null, 2));
