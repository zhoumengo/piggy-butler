import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import initSqlJs, { type BindParams, type Database, type ParamsObject, type SqlJsStatic, type Statement } from "sql.js";
import type { LedgerCounts } from "../../shared/types";
import { localDate } from "../../shared/date";
import { copyFileAtomically, writeFileAtomically } from "../atomicFile";
import { migrateToV1, migrateToV2, migrateToV3, migrateToV4 } from "./schema";

export class LedgerDatabase {
  readonly dataDir: string;
  readonly dbPath: string;
  private connection?: Database;
  private engine?: SqlJsStatic;
  private generation = 0;
  private writing = false;

  constructor(options: { dataDir?: string } = {}) {
    this.dataDir = path.resolve(options.dataDir ?? process.env.PIGGY_BUTLER_DATA_DIR ??
      (require("electron") as typeof import("electron")).app.getPath("userData"));
    this.dbPath = path.join(this.dataDir, "ledger.sqlite");
  }

  async init(wasmPath?: string): Promise<void> {
    const bundledWasm = path.join(__dirname, "sql-wasm.wasm");
    this.engine = await initSqlJs({
      locateFile: () => wasmPath ?? (existsSync(bundledWasm) ? bundledWasm : require.resolve("sql.js/dist/sql-wasm.wasm")),
    });
    if (this.connection) return;
    mkdirSync(this.dataDir, { recursive: true });
    const db = this.openConnection(existsSync(this.dbPath) ? readFileSync(this.dbPath) : undefined);
    try {
      db.run("BEGIN");
      db.run("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
      const version = db.exec("SELECT COALESCE(MAX(version), 0) FROM schema_migrations")[0]!.values[0]![0];
      const migrations = [migrateToV1, migrateToV2, migrateToV3, migrateToV4];
      if (typeof version !== "number" || !Number.isInteger(version) || version < 0 || version > migrations.length) {
        throw new Error("账本版本较新，请升级应用后再打开");
      }
      for (const migrate of migrations.slice(version)) migrate(db);
      db.run("COMMIT");
      if (version < migrations.length) this.persist(db);
      this.connection = db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  private openConnection(bytes?: Uint8Array): Database {
    const db = new this.engine!.Database(bytes);
    db.run("PRAGMA foreign_keys = ON");
    return db;
  }

  private persist(db: Database): void {
    const bytes = db.export();
    // sql.js export closes and reopens SQLite, resetting connection-local pragmas.
    db.run("PRAGMA foreign_keys = ON");
    writeFileAtomically(this.dbPath, bytes, this.dbPath + ".tmp");
  }

  get ready(): boolean {
    return this.connection !== undefined;
  }

  get restoreGeneration(): number {
    return this.generation;
  }

  /** Validate the replacement against the current schema off the live connection. */
  restore(populate: (candidate: Database) => void): { safetyCopyPath: string } {
    const current = this.db;
    const candidate = this.openConnection(readFileSync(this.dbPath));
    let safetyCopyPath: string;
    try {
      candidate.run("BEGIN");
      try {
        populate(candidate);
        candidate.run("COMMIT");
      } catch (error) {
        candidate.run("ROLLBACK");
        throw error;
      }
      safetyCopyPath = this.nextSafetyCopyPath();
      // sql.js can reuse its input buffer as writable storage. Copy the flushed file directly.
      copyFileAtomically(this.dbPath, safetyCopyPath);
      this.persist(candidate);
    } catch (error) {
      candidate.close();
      throw error;
    }
    this.connection = candidate;
    this.generation++;
    current.close();
    return { safetyCopyPath };
  }

  private nextSafetyCopyPath(): string {
    for (let time = Date.now(); ; time++) {
      const now = new Date(time);
      const stamp = localDate(now).replaceAll("-", "") + "-" + now.toTimeString().slice(0, 8).replaceAll(":", "") +
        "-" + String(now.getMilliseconds()).padStart(3, "0");
      const file = path.join(this.dataDir, "ledger.pre-restore." + stamp + ".sqlite");
      if (!existsSync(file)) return file;
    }
  }

  private get db(): Database {
    if (!this.connection) throw new Error("账本数据库尚未打开");
    return this.connection;
  }

  /** Main-process SQL only. Batches accept named bindings; positional bindings belong to one statement. */
  run(sql: string, params?: BindParams): void {
    this.write((db) => {
      for (const statement of prepareStatements(db, sql, Array.isArray(params))) statement.run(params);
    });
  }

  /** Collect RETURNING rows before export resets SQLite's connection-local state. */
  writeRows<Row>(sql: string, bindings: BindParams[]): Row[] {
    if (!bindings.length) return [];
    return this.write((db) => {
      const rows: Row[] = [];
      for (const statement of prepareStatements(db, sql, true)) {
        for (const params of bindings) collectRows(statement, params, rows);
      }
      return rows;
    });
  }

  /** Synchronous service writes in this callback share one SQL transaction and one atomic disk replacement. */
  transaction<T>(operation: () => T): T {
    return this.write(operation);
  }

  private write<T>(operation: (db: Database) => T): T {
    const db = this.db;
    if (this.writing) return operation(db);
    try {
      db.run("BEGIN");
      this.writing = true;
      const result = operation(db);
      db.run("COMMIT");
      this.persist(db);
      return result;
    } catch (error) {
      // Only the rename publishes a change. Closing also rolls back any unfinished SQL transaction.
      this.close();
      this.connection = this.openConnection(readFileSync(this.dbPath));
      throw error;
    } finally {
      this.writing = false;
    }
  }

  query<Row = ParamsObject>(sql: string, params?: BindParams): Row[] {
    const db = this.db;
    db.run("PRAGMA query_only = ON");
    try {
      const rows: Row[] = [];
      for (const statement of prepareStatements(db, sql, true)) {
        collectRows(statement, params, rows);
      }
      return rows;
    } finally {
      db.run("PRAGMA query_only = OFF");
    }
  }

  getCounts(): LedgerCounts {
    const [row] = this.query(`SELECT
      (SELECT COUNT(*) FROM members) AS members,
      (SELECT COUNT(*) FROM categories) AS categories,
      (SELECT COUNT(*) FROM subtags) AS subtags,
      (SELECT COUNT(*) FROM transactions) AS transactions,
      (SELECT COUNT(*) FROM recurring_templates) AS recurringTemplates,
      (SELECT COUNT(*) FROM budgets) AS budgets,
      (SELECT COUNT(*) FROM ai_profiles) AS aiProfiles,
      (SELECT COUNT(*) FROM ai_reports) AS aiReports,
      (SELECT COUNT(*) FROM ai_messages) AS aiMessages`);
    return {
      members: Number(row!.members), categories: Number(row!.categories), subtags: Number(row!.subtags),
      transactions: Number(row!.transactions), recurringTemplates: Number(row!.recurringTemplates),
      budgets: Number(row!.budgets), aiProfiles: Number(row!.aiProfiles),
      aiReports: Number(row!.aiReports), aiMessages: Number(row!.aiMessages),
    };
  }

  close(): void {
    this.connection?.close();
    this.connection = undefined;
  }
}

function collectRows<Row>(statement: Statement, params: BindParams | undefined, rows: Row[]): void {
  statement.bind(params ?? null);
  while (statement.step()) rows.push(statement.getAsObject() as Row);
}

function* prepareStatements(db: Database, sql: string, single: boolean): Generator<Statement> {
  let first = true;
  // SQLite itself identifies statement boundaries, including quoted text and trigger bodies.
  for (const statement of db.iterateStatements(sql)) {
    if (single && !first) throw new Error("此调用只支持一条 SQL 语句");
    first = false;
    yield statement;
  }
}
