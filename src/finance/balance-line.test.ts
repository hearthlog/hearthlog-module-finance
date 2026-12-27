import { describe, expect, it } from "vitest";
import { balancePath, balanceScale } from "./balance-line.js";

describe("balanceScale", () => {
    it("spreads the range over the width, less money to the left", () => {
        const scale = balanceScale(100, 300, 100, 10);
        expect([scale(100), scale(200), scale(300)]).toEqual([10, 50, 90]);
    });

    it("keeps balances outside the range on the edge", () => {
        const scale = balanceScale(100, 300, 100, 10);
        expect([scale(-500), scale(9000)]).toEqual([10, 90]);
    });

    it("keeps a small change small and an unchanged balance in the middle", () => {
        const scale = balanceScale(100_000, 100_100, 100, 0);
        expect(scale(100_100) - scale(100_000)).toBeLessThan(2);
        expect(balanceScale(0, 0, 100, 10)(0)).toBe(50);
    });
});

describe("balancePath", () => {
    it("joins the next month where the last one left off", () => {
        const first = balancePath([{ x: 20, y: 10 }, { x: 40, y: 50 }], null, 80);
        expect(first).toBe("M20 10C20 30 40 30 40 50V80");
        expect(balancePath([{ x: 60, y: 30 }], 40, 60)).toBe("M40 0C40 15 60 15 60 30V60");
    });

    it("ends at its last point when the line goes on in another style", () => {
        expect(balancePath([{ x: 60, y: 30 }], 40, null)).toBe("M40 0C40 15 60 15 60 30");
    });

    it("runs straight through a month without plans", () => {
        expect(balancePath([], 40, 58)).toBe("M40 0V58");
        expect(balancePath([], null, 58)).toBe("");
    });
});
