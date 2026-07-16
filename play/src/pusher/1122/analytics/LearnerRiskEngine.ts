import type { LearnerDailyEngagement, LearnerRiskSnapshot } from "./AnalyticsTypes";

export type LearnerRiskSettings = {
    minimumDailyMinutes: number;
    expectedWeekdays: number[];
    inactivityDays: number;
    weights: {
        inactivity: number;
        lowAttendance: number;
        decliningTrend: number;
        socialIsolation: number;
        shortSessions: number;
        connectionInstability: number;
        irregularParticipation: number;
    };
    thresholds: {
        watch: number;
        atRisk: number;
        critical: number;
    };
    modelVersion: string;
};

export const DEFAULT_LEARNER_RISK_SETTINGS: LearnerRiskSettings = {
    minimumDailyMinutes: 30,
    expectedWeekdays: [1, 2, 3, 4, 5],
    inactivityDays: 3,
    weights: {
        inactivity: 30,
        lowAttendance: 25,
        decliningTrend: 15,
        socialIsolation: 15,
        shortSessions: 5,
        connectionInstability: 5,
        irregularParticipation: 5,
    },
    thresholds: {
        watch: 25,
        atRisk: 50,
        critical: 75,
    },
    modelVersion: "v1",
};

export function calculateLearnerRisk(
    userUuid: string,
    rows: LearnerDailyEngagement[],
    calculatedForDate: string,
    timezone: string,
    settings: LearnerRiskSettings = DEFAULT_LEARNER_RISK_SETTINGS
): Omit<LearnerRiskSnapshot, "id" | "createdAt"> {
    const sortedRows = rows
        .filter((row) => row.userUuid === userUuid)
        .sort((a, b) => a.attendanceDate.localeCompare(b.attendanceDate));
    const currentRows = sortedRows.filter((row) => row.attendanceDate <= calculatedForDate);
    const expectedRows = currentRows.filter((row) => isExpectedWeekday(row.attendanceDate, settings.expectedWeekdays));
    const activeRows = currentRows.filter((row) => row.connectedSeconds > 0);
    const riskFactors: Record<string, number> = {};
    const targetSeconds = settings.minimumDailyMinutes * 60;

    if (recentExpectedAbsence(currentRows, calculatedForDate, settings)) {
        riskFactors.inactivity = settings.weights.inactivity;
    }

    const expectedTargetSeconds = Math.max(expectedRows.length * targetSeconds, targetSeconds);
    const connectedSeconds = expectedRows.reduce((total, row) => total + row.connectedSeconds, 0);
    if (connectedSeconds < expectedTargetSeconds * 0.5) {
        riskFactors.lowAttendance = settings.weights.lowAttendance;
    }

    const lastSevenSeconds = periodSeconds(currentRows, calculatedForDate, 7, 0);
    const previousSevenSeconds = periodSeconds(currentRows, calculatedForDate, 7, 7);
    if (previousSevenSeconds > 0 && lastSevenSeconds <= previousSevenSeconds * 0.7) {
        riskFactors.decliningTrend = settings.weights.decliningTrend;
    }

    const recentInteractionRows = currentRows.slice(-7).filter((row) => row.connectedSeconds > 0);
    if (recentInteractionRows.length > 0 && recentInteractionRows.every((row) => row.uniquePeerCount === 0)) {
        riskFactors.socialIsolation = settings.weights.socialIsolation;
    }

    const medianSessionSeconds = median(
        activeRows
            .filter((row) => row.activeSessionCount > 0)
            .map((row) => row.connectedSeconds / row.activeSessionCount)
    );
    if (medianSessionSeconds > 0 && medianSessionSeconds < 15 * 60) {
        riskFactors.shortSessions = settings.weights.shortSessions;
    }

    const failedJoins = currentRows.reduce((total, row) => total + row.failedJoinCount, 0);
    const successfulJoins = currentRows.reduce((total, row) => total + row.successfulJoinCount, 0);
    if (failedJoins + successfulJoins > 0 && failedJoins / (failedJoins + successfulJoins) > 0.2) {
        riskFactors.connectionInstability = settings.weights.connectionInstability;
    }

    const dailySeconds = expectedRows.map((row) => row.connectedSeconds);
    if (dailySeconds.length >= 3 && coefficientOfVariation(dailySeconds) > 1) {
        riskFactors.irregularParticipation = settings.weights.irregularParticipation;
    }

    const riskScore = Math.min(
        100,
        Object.values(riskFactors).reduce((total, value) => total + value, 0)
    );

    return {
        calculatedForDate,
        timezone,
        userUuid,
        cursusSessionId: currentRows.at(-1)?.cursusSessionId,
        riskScore,
        riskLevel: riskLevel(riskScore, settings),
        riskFactors,
        metrics: {
            connectedSeconds,
            expectedTargetSeconds,
            activeDays: activeRows.length,
            failedJoins,
            successfulJoins,
            medianSessionSeconds,
            lastSevenSeconds,
            previousSevenSeconds,
            peerInteractions: currentRows.reduce((total, row) => total + row.uniquePeerCount, 0),
        },
        modelVersion: settings.modelVersion,
    };
}

function isExpectedWeekday(date: string, expectedWeekdays: number[]): boolean {
    return expectedWeekdays.includes(new Date(`${date}T00:00:00.000Z`).getUTCDay());
}

function recentExpectedAbsence(
    rows: LearnerDailyEngagement[],
    calculatedForDate: string,
    settings: LearnerRiskSettings
): boolean {
    const rowByDate = new Map(rows.map((row) => [row.attendanceDate, row]));
    let expectedDays = 0;
    for (let offset = 0; expectedDays < settings.inactivityDays && offset < 14; offset += 1) {
        const date = shiftDate(calculatedForDate, -offset);
        if (!isExpectedWeekday(date, settings.expectedWeekdays)) {
            continue;
        }
        expectedDays += 1;
        if ((rowByDate.get(date)?.connectedSeconds ?? 0) > 0) {
            return false;
        }
    }
    return expectedDays >= settings.inactivityDays;
}

function periodSeconds(
    rows: LearnerDailyEngagement[],
    calculatedForDate: string,
    days: number,
    offsetDays: number
): number {
    const to = shiftDate(calculatedForDate, -offsetDays);
    const from = shiftDate(to, -(days - 1));
    return rows
        .filter((row) => row.attendanceDate >= from && row.attendanceDate <= to)
        .reduce((total, row) => total + row.connectedSeconds, 0);
}

function shiftDate(date: string, days: number): string {
    const value = new Date(`${date}T00:00:00.000Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
}

function median(values: number[]): number {
    if (values.length === 0) {
        return 0;
    }
    const sorted = [...values].sort((a, b) => a - b);
    const midpoint = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[midpoint - 1] + sorted[midpoint]) / 2 : sorted[midpoint];
}

function coefficientOfVariation(values: number[]): number {
    const average = values.reduce((total, value) => total + value, 0) / values.length;
    if (average === 0) {
        return 0;
    }
    const variance = values.reduce((total, value) => total + (value - average) ** 2, 0) / values.length;
    return Math.sqrt(variance) / average;
}

function riskLevel(score: number, settings: LearnerRiskSettings): LearnerRiskSnapshot["riskLevel"] {
    if (score >= settings.thresholds.critical) return "Critical";
    if (score >= settings.thresholds.atRisk) return "At risk";
    if (score >= settings.thresholds.watch) return "Watch";
    return "Healthy";
}
