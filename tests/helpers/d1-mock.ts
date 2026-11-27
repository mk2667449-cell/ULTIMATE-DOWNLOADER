import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

type Param = string | number | null;

interface RunResult {
  rows: unknown[];
  changes: number;
  lastId: number;
}

/** Executes SQL on a real SQLite engine (node:sqlite) behind the Cloudflare D1 interface. */
class MockStatement implements D1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: Param[];

  constructor(db: DatabaseSync, sql: string, params: Param[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    for (const v of values) {
      if (v !== null && typeof v !== 'string' && typeof v !== 'number') {
        throw new Error(`D1 mock: unsupported bind value type ${typeof v} (undefined/boolean must be normalized)`);
      }
    }
    return new MockStatement(this.db, this.sql, values as Param[]);
  }

  exec(): RunResult {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as unknown[];
    const meta = this.db.prepare('SELECT changes() AS c, last_insert_rowid() AS r').get() as { c: number; r: number };
    return { rows, changes: meta.c, lastId: meta.r };
  }

  async first<T>(): Promise<T | null> {
    return (this.exec().rows[0] as T | undefined) ?? null;
  }

  async all<T>(): Promise<D1Result<T>> {
    const r = this.exec();
    return { results: r.rows as T[], success: true, meta: { changes: r.changes, last_row_id: r.lastId } };
  }

  async run(): Promise<D1Result<never>> {
    const r = this.exec();
    return { results: [], success: true, meta: { changes: r.changes, last_row_id: r.lastId } };
  }
}

export class MockD1 implements D1Database {
  readonly raw: DatabaseSync;
  /** Number of statements executed (useful for asserting batching behaviour). */
  statementCount = 0;

  constructor(raw: DatabaseSync) {
    this.raw = raw;
  }

  prepare(query: string): D1PreparedStatement {
    this.statementCount++;
    return new MockStatement(this.raw, query);
  }

  /** D1 batch semantics: all statements in one transaction; any failure rolls everything back. */
  async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.raw.exec('BEGIN');
    try {
      const out: D1Result<T>[] = [];
      for (const s of statements) out.push((await s.all<T>()) as D1Result<T>);
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }

  async exec(query: string): Promise<unknown> {
    this.raw.exec(query);
    return { count: 1 };
  }
}

export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

export function applyMigrations(raw: DatabaseSync): void {
  for (const f of migrationFiles()) raw.exec(readFileSync(MIGRATIONS_DIR + f, 'utf8'));
}

export function createTestDb(): MockD1 {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON');
  applyMigrations(raw);
  return new MockD1(raw);
}
