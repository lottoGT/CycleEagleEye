import type { RouteSummary } from '@cgel/shared';
import { formatKm, formatM } from '../route-planner/format.js';

export { formatKm, formatM };

export const routeSummaryText = (r: Pick<RouteSummary, 'distanceM' | 'ascentM'>) =>
  `${formatKm(r.distanceM)} · 爬升 ${formatM(r.ascentM)}`;
