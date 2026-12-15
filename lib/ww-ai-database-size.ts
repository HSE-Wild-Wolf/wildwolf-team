/** Fixed read only. Authentication, method and response status belong to the caller. */
export const DATABASE_SIZE_SQL = "SELECT CURRENT_TIMESTAMP::text AS checked_at,\n       pg_database_size(current_database())::text AS database_bytes";

export interface DatabaseSizeDatabase {
  query(sql: string): Promise<{rows: Record<string, unknown>[]}>;
}

type Qualification = {
  version: 1;
  scope: "current_database";
  accounting: "postgresql_reported_database_size";
  providerDiskCapacity: "unverified";
};
export type DatabaseSizeResult = Readonly<Qualification & (
  {status: "available"; checkedAt: string; databaseBytes: string}
  | {status: "unavailable"; checkedAt: null; databaseBytes: null}
)>;

const qualification = {
  version: 1,
  scope: "current_database",
  accounting: "postgresql_reported_database_size",
  providerDiskCapacity: "unverified",
} as const;
const unavailable: DatabaseSizeResult = Object.freeze({
  ...qualification, status: "unavailable", checkedAt: null, databaseBytes: null,
});

function ownValue(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && Object.prototype.hasOwnProperty.call(property, "value")
    ? property.value : undefined;
}

/** Validate calendar components before conversion: Date.parse normalizes some bad dates. */
function checkedTimestamp(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value);
  if (!match || match[0] !== value) return null;
  const [, y, m, d, h, min, s, fraction = "", zone] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const hour = Number(h), minute = Number(min), second = Number(s);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > days[month - 1] ||
      hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (zone !== "Z") {
    const digits = zone.slice(1).replace(":", "");
    const hours = Number(digits.slice(0, 2)), minutes = Number(digits.slice(2) || "0");
    if (hours > 23 || minutes > 59) return null;
    offset = (hours * 60 + minutes) * (zone[0] === "+" ? 1 : -1);
  }
  // setUTCFullYear preserves years 0001..0099 rather than Date.UTC's 1900 offset.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number(fraction.padEnd(3, "0").slice(0, 3)));
  const utc = new Date(date.getTime() - offset * 60000);
  return Number.isFinite(utc.getTime()) ? utc.toISOString() : null;
}

/** PostgreSQL-reported current-database bytes, never provider quota or free space. */
export async function readDatabaseSize(database: DatabaseSizeDatabase): Promise<DatabaseSizeResult> {
  try {
    const source = await database.query(DATABASE_SIZE_SQL);
    const rows = ownValue(source, "rows");
    if (!Array.isArray(rows) || ownValue(rows, "length") !== 1) return unavailable;
    const row = ownValue(rows, "0");
    if (row === null || typeof row !== "object" || Array.isArray(row)) return unavailable;
    const bytes = ownValue(row, "database_bytes");
    if (typeof bytes !== "string" || /^(0|[1-9]\d{0,18})$/.exec(bytes)?.[0] !== bytes ||
        BigInt(bytes) > BigInt("9223372036854775807")) return unavailable;
    const checkedAt = checkedTimestamp(ownValue(row, "checked_at"));
    if (checkedAt === null) return unavailable;
    return Object.freeze({...qualification, status: "available", checkedAt, databaseBytes: bytes});
  } catch {
    return unavailable;
  }
}
