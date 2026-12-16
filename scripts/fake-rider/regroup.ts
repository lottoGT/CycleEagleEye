export interface RegroupEvent {
  index: number;
  number: number;
  distanceM: number;
  arrived: number;
  total: number;
  allArrived: boolean;
  dwellS: number;
}

/** 依 min–max km 間距沿路線隨機產生集結點（公尺），終點永遠為最後一個集結點。 */
export function regroupDistances(
  endM: number,
  minKm: number,
  maxKm: number,
  random: () => number,
): number[] {
  const minM = minKm * 1000;
  const maxM = maxKm * 1000;
  const points: number[] = [];
  for (let d = 0; ;) {
    d += minM + random() * (maxM - minM);
    if (d >= endM - 1) break;
    points.push(d);
  }
  points.push(endM);
  return points;
}

/** 協調多位虛擬車手在各集結點等待全員到齊，並於全員到齊後停留 2–5 分鐘再一起出發。 */
export class RegroupCoordinator {
  private readonly arrivedByCheckpoint = new Map<number, Set<number>>();
  private readonly departTs: (number | null)[];
  private readonly dwellsS: number[];

  constructor(
    readonly distancesM: readonly number[],
    readonly totalRiders: number,
    readonly scale: number,
    random: () => number,
    private readonly onArrive?: (event: RegroupEvent) => void,
  ) {
    this.departTs = distancesM.map(() => null);
    this.dwellsS = distancesM.map(() => 120 + random() * 180);
  }

  arrive(checkpointIndex: number, riderIndex: number, ts: number): number | null {
    let arrived = this.arrivedByCheckpoint.get(checkpointIndex);
    if (!arrived) {
      arrived = new Set();
      this.arrivedByCheckpoint.set(checkpointIndex, arrived);
    }
    if (!arrived.has(riderIndex)) {
      arrived.add(riderIndex);
      const allArrived = arrived.size >= this.totalRiders;
      const dwellS = this.dwellsS[checkpointIndex]!;
      if (allArrived && this.departTs[checkpointIndex] === null) {
        this.departTs[checkpointIndex] = ts + (dwellS * 1000) / this.scale;
      }
      this.onArrive?.({
        index: checkpointIndex,
        number: checkpointIndex + 1,
        distanceM: this.distancesM[checkpointIndex]!,
        arrived: arrived.size,
        total: this.totalRiders,
        allArrived,
        dwellS,
      });
    }
    return this.departTs[checkpointIndex] ?? null;
  }

  departAtTs(checkpointIndex: number): number | null {
    return this.departTs[checkpointIndex] ?? null;
  }
}
