/**
 * The balance as one line down the list: more money is further right. Each
 * month draws its own stretch, and every stretch enters and leaves its month
 * straight down, so neighbours join without a seam.
 */

export interface LinePoint {
    x: number;
    y: number;
}

/** Below this share of the largest balance, a change is small and should look small. */
const LEAST_SPAN = 0.1;

/** Maps balances onto a width, leaving `inset` on both sides. Balances outside the range stay on the edge. */
export function balanceScale(low: number, high: number, width: number, inset: number): (amount: number) => number {
    const least = Math.max(Math.abs(low), Math.abs(high), 1) * LEAST_SPAN;
    const span = Math.max(high - low, least);
    const start = (low + high - span) / 2;
    return (amount) => {
        const share = Math.max(0, Math.min(1, (amount - start) / span));
        return Number((inset + share * (width - 2 * inset)).toFixed(1));
    };
}

/**
 * From the top edge at `enter` (or from the first point without one), through the points, to the bottom edge
 * at `height`, or to the last point without one. */
export function balancePath(points: readonly LinePoint[], enter: number | null, height: number | null): string {
    const [first, ...rest] = enter === null ? points : [{ x: enter, y: 0 }, ...points];
    if (!first) return "";
    let path = `M${first.x} ${first.y}`;
    let from = first;
    for (const to of rest) {
        const middle = (from.y + to.y) / 2;
        path += `C${from.x} ${middle} ${to.x} ${middle} ${to.x} ${to.y}`;
        from = to;
    }
    return height === null ? path : `${path}V${height}`;
}
