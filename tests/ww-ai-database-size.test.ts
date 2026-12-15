import test from "node:test";
import assert from "node:assert/strict";
import { DATABASE_SIZE_SQL, readDatabaseSize, type DatabaseSizeDatabase } from "../lib/ww-ai-database-size";

const unavailable = {
  version: 1, scope: "current_database", accounting: "postgresql_reported_database_size",
  providerDiskCapacity: "unverified", status: "unavailable", checkedAt: null, databaseBytes: null,
};
const row = (changes: Record<string, unknown> = {}) => ({
  checked_at: "2026-12-15 16:57:03.123456+00", database_bytes: "12345678", ...changes,
});
const source = (value: unknown): DatabaseSizeDatabase => ({
  query: async () => value as {rows: Record<string, unknown>[]},
});
const fromRow = (value: unknown) => source({rows: [value]});

test("one exact fixed SELECT with no args returns only immutable qualified aggregate fields", async () => {
  const calls: unknown[][] = [];
  const result = await readDatabaseSize({
    async query(...args: [string]) {
      calls.push(args);
      return {rows: [row({database_name: "PRIVATE_DATABASE", user_name: "PRIVATE_PERSON", secret: "PRIVATE_SECRET"})]};
    },
  });
  assert.equal(DATABASE_SIZE_SQL, "SELECT CURRENT_TIMESTAMP::text AS checked_at,\n       pg_database_size(current_database())::text AS database_bytes");
  assert.deepEqual(calls, [[DATABASE_SIZE_SQL]]);
  assert.deepEqual(result, {
    version: 1, scope: "current_database", accounting: "postgresql_reported_database_size",
    providerDiskCapacity: "unverified", status: "available",
    checkedAt: "2026-12-15T16:57:03.123Z", databaseBytes: "12345678",
  });
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Reflect.set(result, "databaseBytes", "0"), false);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|budget|remaining|freeBytes|quotaBytes/);
});

test("genuine zero and PostgreSQL int64 totals remain exact decimal strings beyond JS precision", async () => {
  for (const bytes of ["0", "9007199254740993", "9223372036854775807"]) {
    const result = await readDatabaseSize(fromRow(row({database_bytes: bytes})));
    assert.equal(result.status, "available");
    assert.equal(result.databaseBytes, bytes);
    assert.equal(JSON.parse(JSON.stringify(result)).databaseBytes, bytes);
  }
});

test("malformed bytes never coerce or invent available capacity", async () => {
  let coerced = 0;
  const hostile = {toString() { coerced++; return "1"; }};
  for (const bytes of [
    undefined, null, 0, 12, BigInt(12), false, hostile, "", "-1", "+1", "01", "00",
    " 1", "1 ", "1\n", "1.0", "1e3", "Infinity", "NaN", "１２", "9223372036854775808",
    "99999999999999999999",
  ]) assert.deepEqual(await readDatabaseSize(fromRow(row({database_bytes: bytes}))), unavailable);
  assert.equal(coerced, 0);
});

test("SQL and ISO timestamps normalize valid zone and calendar transitions to UTC", async () => {
  for (const [checked_at, expected] of [
    ["2026-12-15T16:57:03Z", "2026-12-15T16:57:03.000Z"],
    ["2026-12-15 16:57:03.1+00", "2026-12-15T16:57:03.100Z"],
    ["2026-12-15 16:57:03.123456+00", "2026-12-15T16:57:03.123Z"],
    ["2026-01-01T00:15:00+01:00", "2025-12-31T23:15:00.000Z"],
    ["2026-12-31T23:45:00-0130", "2027-01-01T01:15:00.000Z"],
    ["2026-12-15 16:57:03+05", "2026-12-15T11:57:03.000Z"],
    ["2024-02-29T23:59:59.999999Z", "2024-02-29T23:59:59.999Z"],
    ["2000-02-29T00:00:00+0000", "2000-02-29T00:00:00.000Z"],
    ["0099-12-15T00:00:00Z", "0099-12-15T00:00:00.000Z"],
  ]) {
    const result = await readDatabaseSize(fromRow(row({checked_at})));
    assert.equal(result.status, "available", checked_at);
    assert.equal(result.checkedAt, expected, checked_at);
  }
});

test("impossible calendar dates and times fail instead of Date normalization", async () => {
  for (const checked_at of [
    "2026-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2024-02-30T00:00:00Z",
    "2026-04-31T00:00:00Z", "2026-06-31T00:00:00Z", "2026-09-31T00:00:00Z",
    "2026-11-31T00:00:00Z", "2026-00-15T00:00:00Z", "2026-13-15T00:00:00Z",
    "2026-12-00T00:00:00Z", "2026-12-32T00:00:00Z", "0000-01-01T00:00:00Z",
    "2026-12-15T24:00:00Z", "2026-12-15T23:60:00Z", "2026-12-15T23:59:60Z",
    "2026-12-15T00:00:00+24:00", "2026-12-15T00:00:00-01:60",
  ]) assert.deepEqual(await readDatabaseSize(fromRow(row({checked_at}))), unavailable, checked_at);
});

test("loose or missing timestamp formats and excess precision stay unavailable", async () => {
  for (const checked_at of [
    undefined, null, new Date(), 2026, "", "2026", "1", "2026-12-15", "December 15 2026",
    "2026-12-15T16:57:03", "2026-12-15T16:57:03z", "2026-12-15T16:57:03.Z",
    "2026-12-15T16:57:03.1234567Z", "2026-12-15T16:57:03Z\n",
    " 2026-12-15T16:57:03Z", "2026-12-15T16:57:03Z ", "2026-12-15T16:57:03+0",
  ]) assert.deepEqual(await readDatabaseSize(fromRow(row({checked_at}))), unavailable);
});

test("missing, multiple, malformed and inherited rows never select a convenient row", async () => {
  for (const value of [
    undefined, null, [], {}, {rows: []}, {rows: [row(), row()]}, {rows: [null]},
    {rows: [[]]}, {rows: [1]}, {rows: ["PRIVATE_ROW"]}, {rows: {}},
    {rows: [Object.create(row())]}, Object.create({rows: [row()]}),
    {rows: [{checked_at: row().checked_at}]}, {rows: [{database_bytes: "1"}]},
  ]) assert.deepEqual(await readDatabaseSize(source(value)), unavailable);
});

test("source and field accessors are not invoked and reflection failures are sanitized", async () => {
  let reads = 0;
  const getter = {get() {reads++; throw Error("PRIVATE_ACCESSOR");}, enumerable: true};
  const response = Object.defineProperty({}, "rows", getter);
  assert.deepEqual(await readDatabaseSize(source(response)), unavailable);
  for (const field of ["checked_at", "database_bytes"]) {
    const value = row();
    Object.defineProperty(value, field, getter);
    assert.deepEqual(await readDatabaseSize(fromRow(value)), unavailable);
  }
  const rows = [row()];
  Object.defineProperty(rows, "0", getter);
  assert.deepEqual(await readDatabaseSize(source({rows})), unavailable);
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  assert.deepEqual(await readDatabaseSize(fromRow(revoked.proxy)), unavailable);
  assert.equal(reads, 0);
});

test("query rejection is sanitized, immutable and never retried", async () => {
  for (const failure of [Error("PRIVATE_PASSWORD host=PRIVATE_HOST"), "PRIVATE_SECRET", null]) {
    let calls = 0;
    const result = await readDatabaseSize({async query() {calls++; throw failure;}});
    assert.equal(calls, 1);
    assert.deepEqual(result, unavailable);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Reflect.set(result, "checkedAt", "fake"), false);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|error|password|host/);
  }
});

test("reader-owned frozen data is preserved and failure state cannot poison a later observation", async () => {
  const value = Object.freeze(row()), rows = Object.freeze([value]);
  const response = Object.freeze({rows});
  const before = JSON.stringify(response);
  assert.equal((await readDatabaseSize(source(response))).status, "available");
  assert.equal(JSON.stringify(response), before);
  assert.deepEqual(await readDatabaseSize(source({rows: []})), unavailable);
  const next = await readDatabaseSize(fromRow(row({database_bytes: "77"})));
  assert.equal(next.status, "available");
  assert.equal(next.databaseBytes, "77");
});
