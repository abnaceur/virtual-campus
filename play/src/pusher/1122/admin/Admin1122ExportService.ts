import { once } from "events";
import { PassThrough, type Writable } from "stream";
import archiver from "archiver";
import * as XLSX from "xlsx";
import type {
    CampusAttendanceSession,
    CampusDailyAttendance,
    UserDailyInteractionReport,
} from "../analytics/AnalyticsTypes";

type AttendanceUserSummary = {
    username: string;
    userUuid: string;
    email: string;
    displayName: string;
    daysAttended: number;
    totalSeconds: number;
    firstAttendance?: string;
    lastAttendance?: string;
};

export class Admin1122ExportService {
    public readonly interactionDailyCsvHeader = [
        "date",
        "timezone",
        "username",
        "display_name",
        "cursus_session",
        "total_interactions",
        "unique_peers",
        "peer_interactions",
        "group_interactions",
        "chat_interactions",
        "meeting_interactions",
        "map_interactions",
        "first_interaction_at",
        "last_interaction_at",
    ].join(",");

    public interactionDailyToCsvRow(row: UserDailyInteractionReport): string {
        const category = (name: string) => row.categories.find((item) => item.category === name)?.count ?? 0;
        return [
            row.date,
            row.timezone,
            row.username,
            row.displayName ?? "",
            row.cursusSessionName ?? row.cursusSessionId ?? "",
            row.totalInteractions,
            row.uniquePeerCount,
            category("peer"),
            category("group"),
            category("chat"),
            category("meeting"),
            category("map"),
            row.firstInteractionAt?.toISOString() ?? "",
            row.lastInteractionAt?.toISOString() ?? "",
        ]
            .map((value) => `"${this.safeCell(value)}"`)
            .join(",");
    }

    public readonly attendanceDailyCsvHeader = [
        "date",
        "username",
        "display_name",
        "email",
        "user_id",
        "world",
        "room_id",
        "sessions_count",
        "map_count",
        "cursus_session_count",
        "first_join_at",
        "last_leave_at",
        "total_duration_seconds",
        "active_minutes",
    ].join(",");

    public attendanceDailyToCsv(rows: CampusDailyAttendance[]): string {
        return [this.attendanceDailyCsvHeader, ...rows.map((row) => this.attendanceDailyToCsvRow(row))].join("\n");
    }

    public attendanceDailyToCsvRow(row: CampusDailyAttendance): string {
        return [
            row.date,
            row.username ?? row.userUuid,
            row.displayName,
            row.email ?? "",
            row.userUuid,
            row.world ?? "",
            row.roomId ?? "",
            row.sessionsCount,
            row.mapCount ?? "",
            row.cursusSessionCount ?? "",
            row.firstJoinAt.toISOString(),
            row.lastLeaveAt?.toISOString() ?? "",
            row.totalDurationSeconds,
            row.activeMinutes,
        ]
            .map((value) => `"${this.safeCell(value)}"`)
            .join(",");
    }

    public attendanceDailyToXlsx(
        rows: CampusDailyAttendance[],
        metadata: { timezone: string; generatedAt: Date }
    ): Buffer {
        const { buffer } = this.attendanceDailyToXlsxWorkbook(rows, metadata);
        return buffer;
    }

    public async writeAttendanceDailyXlsx(
        rows: AsyncIterable<CampusDailyAttendance>,
        sessions: AsyncIterable<CampusAttendanceSession>,
        metadata: { timezone: string; generatedAt: Date },
        output: Writable
    ): Promise<{ rowCount: number }> {
        const archive = archiver("zip", { zlib: { level: 6 } });
        const dailySheet = new PassThrough();
        const sessionSheet = new PassThrough();
        const users = new Map<string, AttendanceUserSummary>();
        let rowCount = 0;

        archive.on("error", (error) => dailySheet.destroy(error));
        archive.on("error", (error) => sessionSheet.destroy(error));
        archive.pipe(output, { end: false });
        this.appendXlsxStaticFiles(archive);
        archive.append(dailySheet, { name: "xl/worksheets/sheet2.xml" });
        archive.append(sessionSheet, { name: "xl/worksheets/sheet3.xml" });

        dailySheet.write(this.worksheetStart());
        dailySheet.write(
            this.sheetRow(1, [
                "Date",
                "Username",
                "User ID",
                "Email",
                "Display name",
                "First connection",
                "Last disconnection",
                "Unique connected seconds",
                "Hours",
                "Session count",
                "Map count",
                "Cursus session count",
            ])
        );

        for await (const row of rows) {
            this.addAttendanceUserSummary(users, row);
            rowCount += 1;
            if (
                !dailySheet.write(
                    this.sheetRow(rowCount + 1, [
                        row.date,
                        row.username ?? row.userUuid,
                        row.userUuid,
                        row.email ?? "",
                        row.displayName,
                        row.firstJoinAt.toISOString(),
                        row.lastLeaveAt?.toISOString() ?? "",
                        row.totalDurationSeconds,
                        Math.round((row.totalDurationSeconds / 3600) * 100) / 100,
                        row.sessionsCount,
                        row.mapCount ?? 0,
                        row.cursusSessionCount ?? 0,
                    ])
                )
            ) {
                await once(dailySheet, "drain");
            }
        }
        dailySheet.end(this.worksheetEnd());

        await this.writeSessionDetailsWorksheet(sessionSheet, sessions);

        archive.append(this.usersSummaryWorksheet(users), { name: "xl/worksheets/sheet1.xml" });
        archive.append(this.metadataWorksheet(metadata, rowCount), { name: "xl/worksheets/sheet4.xml" });

        const archiveEnded = once(archive, "end");
        await archive.finalize();
        await archiveEnded;
        return { rowCount };
    }

    private attendanceDailyToXlsxWorkbook(
        rows: CampusDailyAttendance[],
        metadata: { timezone: string; generatedAt: Date }
    ): { buffer: Buffer; rowCount: number } {
        const workbook = XLSX.utils.book_new();
        workbook.Props = {
            Title: "1122 Attendance Report",
            Subject: `Attendance generated ${metadata.generatedAt.toISOString()} (${metadata.timezone})`,
            CreatedDate: metadata.generatedAt,
        };

        const users = new Map<string, AttendanceUserSummary>();
        for (const row of rows) {
            this.addAttendanceUserSummary(users, row);
        }

        XLSX.utils.book_append_sheet(workbook, this.usersSummarySheet(users), "Users Summary");

        XLSX.utils.book_append_sheet(
            workbook,
            XLSX.utils.json_to_sheet(
                rows.map((row) => ({
                    Date: row.date,
                    Username: row.username ?? row.userUuid,
                    "User ID": row.userUuid,
                    Email: row.email ?? "",
                    "Display name": row.displayName,
                    "First connection": row.firstJoinAt.toISOString(),
                    "Last disconnection": row.lastLeaveAt?.toISOString() ?? "",
                    "Unique connected seconds": row.totalDurationSeconds,
                    Hours: Math.round((row.totalDurationSeconds / 3600) * 100) / 100,
                    "Session count": row.sessionsCount,
                    "Map count": row.mapCount ?? 0,
                    "Cursus session count": row.cursusSessionCount ?? 0,
                }))
            ),
            "Daily Attendance"
        );

        XLSX.utils.book_append_sheet(
            workbook,
            XLSX.utils.aoa_to_sheet([
                ["Timezone", metadata.timezone],
                ["Generated at", metadata.generatedAt.toISOString()],
                ["Rows", rows.length],
            ]),
            "Report Metadata"
        );

        return {
            buffer: XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }),
            rowCount: rows.length,
        };
    }

    private safeCell(value: unknown): string {
        const text = String(value).replace(/"/g, '""');
        return /^[=+\-@]/.test(text) ? `'${text}` : text;
    }

    private addAttendanceUserSummary(users: Map<string, AttendanceUserSummary>, row: CampusDailyAttendance): void {
        const item = users.get(row.userUuid) ?? {
            username: row.username ?? row.userUuid,
            userUuid: row.userUuid,
            email: row.email ?? "",
            displayName: row.displayName,
            daysAttended: 0,
            totalSeconds: 0,
            firstAttendance: row.firstJoinAt.toISOString(),
            lastAttendance: row.lastLeaveAt?.toISOString(),
        };
        item.daysAttended += 1;
        item.totalSeconds += row.totalDurationSeconds;
        if (row.firstJoinAt.toISOString() < (item.firstAttendance ?? "")) {
            item.firstAttendance = row.firstJoinAt.toISOString();
        }
        if (row.lastLeaveAt && row.lastLeaveAt.toISOString() > (item.lastAttendance ?? "")) {
            item.lastAttendance = row.lastLeaveAt.toISOString();
        }
        users.set(row.userUuid, item);
    }

    private usersSummarySheet(users: Map<string, AttendanceUserSummary>): XLSX.WorkSheet {
        return XLSX.utils.json_to_sheet(
            Array.from(users.values()).map((row) => ({
                Username: row.username,
                "User ID": row.userUuid,
                Email: row.email,
                "Display name": row.displayName,
                "Days attended": row.daysAttended,
                "Total hours": Math.round((row.totalSeconds / 3600) * 100) / 100,
                "Average hours per attended day": row.daysAttended
                    ? Math.round((row.totalSeconds / row.daysAttended / 3600) * 100) / 100
                    : 0,
                "First attendance": row.firstAttendance ?? "",
                "Last attendance": row.lastAttendance ?? "",
            }))
        );
    }

    private appendXlsxStaticFiles(archive: archiver.Archiver): void {
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`,
            { name: "[Content_Types].xml" }
        );
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
            { name: "_rels/.rels" }
        );
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
<sheet name="Users Summary" sheetId="1" r:id="rId1"/>
<sheet name="Daily Attendance" sheetId="2" r:id="rId2"/>
<sheet name="Session Details" sheetId="3" r:id="rId3"/>
<sheet name="Report Metadata" sheetId="4" r:id="rId4"/>
</sheets>
</workbook>`,
            { name: "xl/workbook.xml" }
        );
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
</Relationships>`,
            { name: "xl/_rels/workbook.xml.rels" }
        );
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>1122 Virtual Campus</Application>
</Properties>`,
            { name: "docProps/app.xml" }
        );
        archive.append(
            `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>1122 Attendance Report</dc:title>
</cp:coreProperties>`,
            { name: "docProps/core.xml" }
        );
    }

    private usersSummaryWorksheet(users: Map<string, AttendanceUserSummary>): string {
        let xml = this.worksheetStart();
        xml += this.sheetRow(1, [
            "Username",
            "User ID",
            "Email",
            "Display name",
            "Days attended",
            "Total hours",
            "Average hours per attended day",
            "First attendance",
            "Last attendance",
        ]);
        let rowIndex = 2;
        for (const row of users.values()) {
            xml += this.sheetRow(rowIndex, [
                row.username,
                row.userUuid,
                row.email,
                row.displayName,
                row.daysAttended,
                Math.round((row.totalSeconds / 3600) * 100) / 100,
                row.daysAttended ? Math.round((row.totalSeconds / row.daysAttended / 3600) * 100) / 100 : 0,
                row.firstAttendance ?? "",
                row.lastAttendance ?? "",
            ]);
            rowIndex += 1;
        }
        return `${xml}${this.worksheetEnd()}`;
    }

    private async writeSessionDetailsWorksheet(
        sessionSheet: PassThrough,
        sessions: AsyncIterable<CampusAttendanceSession>
    ): Promise<void> {
        sessionSheet.write(this.worksheetStart());
        sessionSheet.write(
            this.sheetRow(1, [
                "Session ID",
                "User ID",
                "Username",
                "Email",
                "Display name",
                "World",
                "Room ID",
                "Room name",
                "Campus map ID",
                "Map slug",
                "Map name",
                "Cursus ID",
                "Cursus name",
                "Cursus session ID",
                "Cursus session name",
                "Started at",
                "Connected at",
                "Ended at",
                "Last heartbeat at",
                "Duration seconds",
                "Join status",
                "Close reason",
                "Duplicate connection",
            ])
        );

        let rowIndex = 2;
        for await (const session of sessions) {
            if (
                !sessionSheet.write(
                    this.sheetRow(rowIndex, [
                        session.sessionId,
                        session.userUuid,
                        session.username,
                        session.email ?? "",
                        session.displayName,
                        session.world,
                        session.roomId,
                        session.roomName,
                        session.campusMapId ?? "",
                        session.mapSlug ?? "",
                        session.mapName ?? "",
                        session.cursusId ?? "",
                        session.cursusName ?? "",
                        session.cursusSessionId ?? "",
                        session.cursusSessionName ?? "",
                        session.startedAt.toISOString(),
                        session.connectedAt?.toISOString() ?? "",
                        session.endedAt?.toISOString() ?? "",
                        session.lastHeartbeatAt?.toISOString() ?? "",
                        session.durationSeconds ?? "",
                        session.joinStatus,
                        session.closeReason ?? "",
                        session.isDuplicateConnection ? "true" : "false",
                    ])
                )
            ) {
                await once(sessionSheet, "drain");
            }
            rowIndex += 1;
        }
        sessionSheet.end(this.worksheetEnd());
    }

    private metadataWorksheet(metadata: { timezone: string; generatedAt: Date }, rowCount: number): string {
        return `${this.worksheetStart()}${this.sheetRow(1, ["Timezone", metadata.timezone])}${this.sheetRow(2, [
            "Generated at",
            metadata.generatedAt.toISOString(),
        ])}${this.sheetRow(3, ["Rows", rowCount])}${this.worksheetEnd()}`;
    }

    private worksheetStart(): string {
        return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`;
    }

    private worksheetEnd(): string {
        return "</sheetData></worksheet>";
    }

    private sheetRow(index: number, values: Array<string | number>): string {
        const cells = values.map((value, columnIndex) => this.sheetCell(index, columnIndex, value)).join("");
        return `<row r="${index}">${cells}</row>`;
    }

    private sheetCell(rowIndex: number, columnIndex: number, value: string | number): string {
        const reference = `${this.columnName(columnIndex)}${rowIndex}`;
        if (typeof value === "number") {
            return `<c r="${reference}"><v>${value}</v></c>`;
        }
        return `<c r="${reference}" t="inlineStr"><is><t>${this.xmlEscape(value)}</t></is></c>`;
    }

    private columnName(columnIndex: number): string {
        let name = "";
        let index = columnIndex + 1;
        while (index > 0) {
            const remainder = (index - 1) % 26;
            name = String.fromCharCode(65 + remainder) + name;
            index = Math.floor((index - 1) / 26);
        }
        return name;
    }

    private xmlEscape(value: string): string {
        return value
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&apos;");
    }
}

export const admin1122ExportService = new Admin1122ExportService();
