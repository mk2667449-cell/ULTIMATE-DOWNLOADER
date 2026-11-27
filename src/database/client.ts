export type SqlValue = string | number | boolean | null | undefined;

function normalize(value: SqlValue): string | number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return value;
}

/** Thin wrapper around D1 that normalizes bind values and offers small helpers. */
export class Db {
  readonly d1: D1Database;

  constructor(d1: D1Database) {
    this.d1 = d1;
  }

  stmt(sql: string, ...params: SqlValue[]): D1PreparedStatement {
    return this.d1.prepare(sql).bind(...params.map(normalize));
  }

  async run(sql: string, ...params: SqlValue[]): Promise<{ changes: number; lastId: number }> {
    const res = await this.stmt(sql, ...params).run();
    return { changes: res.meta.changes ?? 0, lastId: res.meta.last_row_id ?? 0 };
  }

  async first<T>(sql: string, ...params: SqlValue[]): Promise<T | null> {
    return this.stmt(sql, ...params).first<T>();
  }

  async all<T>(sql: string, ...params: SqlValue[]): Promise<T[]> {
    const res = await this.stmt(sql, ...params).all<T>();
    return res.results ?? [];
  }

  /** Executes statements atomically (D1 batch = implicit transaction). */
  async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
    if (statements.length === 0) return [];
    return this.d1.batch(statements);
  }
}

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && /UNIQUE constraint failed/i.test(e.message);
}
