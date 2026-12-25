import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { D1DatabaseLike, D1PreparedStatement, D1Result } from '../src/index.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATION_PATH = path.resolve(__dirname, '../migrations/0001_init.sql');

/**
 * Converts Cloudflare D1 positional parameters (`?1`, `?2`, ...) where the same
 * numbered placeholder can appear multiple times in a single SQL statement into
 * sequential `?` placeholders with expanded parameter arrays for `node:sqlite`.
 */
function normalizeNumberedBindings(
  sql: string,
  params: unknown[],
): { normalizedSql: string; expandedParams: SQLInputValue[] } {
  if (!/\?\d+/.test(sql)) {
    return {
      normalizedSql: sql,
      expandedParams: params as SQLInputValue[],
    };
  }
  const expandedParams: SQLInputValue[] = [];
  const normalizedSql = sql.replace(/\?(\d+)/g, (_, numStr: string) => {
    const idx = Number(numStr) - 1;
    expandedParams.push((params[idx] ?? null) as SQLInputValue);
    return '?';
  });
  return { normalizedSql, expandedParams };
}

class SqlitePreparedStatement implements D1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: unknown[];

  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(this.db, this.sql, values);
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const { normalizedSql, expandedParams } = normalizeNumberedBindings(this.sql, this.params);
    const stmt = this.db.prepare(normalizedSql);
    const trimmed = normalizedSql.trim().toUpperCase();
    const returnsRows =
      trimmed.startsWith('SELECT') || /\bRETURNING\b/i.test(normalizedSql);

    if (returnsRows) {
      const rows = stmt.all(...expandedParams) as T[];
      return {
        results: rows,
        success: true,
        meta: { changes: rows.length },
      };
    }

    const res = stmt.run(...expandedParams);
    return {
      results: [],
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
      },
    };
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const { results } = this.executeSync<Record<string, unknown>>();
    const row = results[0];
    if (!row) return null;
    if (colName !== undefined) {
      return ((row[colName] as T) ?? null);
    }
    return row as unknown as T;
  }

  async run(): Promise<D1Result> {
    return this.executeSync();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }
}

export interface TestD1Context {
  db: D1DatabaseLike;
  raw: DatabaseSync;
  close: () => void;
}

export function createTestD1Database(): TestD1Context {
  const raw = new DatabaseSync(':memory:');
  const migrationSql = fs.readFileSync(MIGRATION_PATH, 'utf8');
  raw.exec(migrationSql);

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatement {
      return new SqlitePreparedStatement(raw, query);
    },
    async batch<T = Record<string, unknown>>(
      statements: D1PreparedStatement[],
    ): Promise<D1Result<T>[]> {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out: D1Result<T>[] = [];
        for (const stmt of statements) {
          const concrete = stmt as SqlitePreparedStatement;
          out.push(concrete.executeSync<T>());
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
  };

  return {
    db,
    raw,
    close: () => raw.close(),
  };
}
