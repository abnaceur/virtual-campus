import { describe, expect, it } from "vitest";
import { calculateLearnerRisk, DEFAULT_LEARNER_RISK_SETTINGS } from "../../src/pusher/1122/analytics/LearnerRiskEngine";
import type { LearnerDailyEngagement } from "../../src/pusher/1122/analytics/AnalyticsTypes";

function row(date: string, overrides: Partial<LearnerDailyEngagement> = {}): LearnerDailyEngagement {
    return {
        attendanceDate: date,
        timezone: "Asia/Dubai",
        userUuid: "learner-1",
        connectedSeconds: 3600,
        activeSessionCount: 1,
        successfulJoinCount: 1,
        failedJoinCount: 0,
        duplicateSessionCount: 0,
        interactionCount: 1,
        uniquePeerCount: 1,
        staffInteractionCount: 0,
        mapCount: 1,
        longestSessionSeconds: 3600,
        attendanceTargetMet: true,
        ...overrides,
    };
}

describe("learner risk engine", () => {
    it("keeps consistently attending and interacting learners healthy", () => {
        const risk = calculateLearnerRisk(
            "learner-1",
            [row("2026-07-06"), row("2026-07-07"), row("2026-07-08"), row("2026-07-09"), row("2026-07-10")],
            "2026-07-10",
            "Asia/Dubai"
        );

        expect(risk.riskScore).toBe(0);
        expect(risk.riskLevel).toBe("Healthy");
        expect(risk.riskFactors).toEqual({});
    });

    it("marks inactivity and low attendance as at risk", () => {
        const risk = calculateLearnerRisk(
            "learner-1",
            [
                row("2026-07-06", {
                    connectedSeconds: 0,
                    activeSessionCount: 0,
                    successfulJoinCount: 0,
                    uniquePeerCount: 0,
                }),
                row("2026-07-07", {
                    connectedSeconds: 0,
                    activeSessionCount: 0,
                    successfulJoinCount: 0,
                    uniquePeerCount: 0,
                }),
                row("2026-07-08", {
                    connectedSeconds: 0,
                    activeSessionCount: 0,
                    successfulJoinCount: 0,
                    uniquePeerCount: 0,
                }),
                row("2026-07-09", {
                    connectedSeconds: 0,
                    activeSessionCount: 0,
                    successfulJoinCount: 0,
                    uniquePeerCount: 0,
                }),
                row("2026-07-10", {
                    connectedSeconds: 0,
                    activeSessionCount: 0,
                    successfulJoinCount: 0,
                    uniquePeerCount: 0,
                }),
            ],
            "2026-07-10",
            "Asia/Dubai"
        );

        expect(risk.riskScore).toBeGreaterThanOrEqual(DEFAULT_LEARNER_RISK_SETTINGS.thresholds.atRisk);
        expect(risk.riskLevel).toBe("At risk");
        expect(risk.riskFactors).toMatchObject({
            inactivity: 30,
            lowAttendance: 25,
        });
    });

    it("detects unstable connections and short sessions", () => {
        const risk = calculateLearnerRisk(
            "learner-1",
            [
                row("2026-07-06", {
                    connectedSeconds: 600,
                    failedJoinCount: 3,
                    successfulJoinCount: 1,
                    uniquePeerCount: 0,
                }),
                row("2026-07-07", {
                    connectedSeconds: 600,
                    failedJoinCount: 3,
                    successfulJoinCount: 1,
                    uniquePeerCount: 0,
                }),
            ],
            "2026-07-07",
            "Asia/Dubai"
        );

        expect(risk.riskFactors).toMatchObject({
            shortSessions: 5,
            connectionInstability: 5,
            socialIsolation: 15,
        });
        expect(risk.riskLevel).toBe("At risk");
    });
});
