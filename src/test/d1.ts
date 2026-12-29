/** In-memory stand-in for D1, built from the real migrations. Test use only. */
import { Database } from 'bun:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS = join(import.meta.dir, '../../migrations');

export function createD1(): { db: any; sqlite: Database } {
	const sqlite = new Database(':memory:');
	sqlite.exec('PRAGMA foreign_keys = ON');
	for (const file of readdirSync(MIGRATIONS).sort()) {
		sqlite.exec(readFileSync(join(MIGRATIONS, file), 'utf-8'));
	}

	const execute = (sql: string, args: unknown[]) => {
		const statement = sqlite.query(sql);
		if (statement.columnNames.length > 0) {
			return { success: true, results: statement.all(...(args as any[])), meta: { changes: 0 } };
		}
		const { changes } = statement.run(...(args as any[]));
		return { success: true, results: [], meta: { changes } };
	};
	// D1 is a network call away; yield so that races between requests show up
	const roundTrip = () => new Promise((resolve) => setTimeout(resolve, 1));

	const prepare = (sql: string, args: unknown[] = []) => ({
		bind: (...values: unknown[]) => prepare(sql, values),
		first: async () => { await roundTrip(); return execute(sql, args).results[0] ?? null; },
		all: async () => { await roundTrip(); return execute(sql, args); },
		run: async () => { await roundTrip(); return execute(sql, args); },
		execute: () => execute(sql, args),
	});

	const db = {
		prepare: (sql: string) => prepare(sql),
		batch: async (statements: { execute: () => unknown }[]) => {
			await roundTrip();
			return sqlite.transaction(() => statements.map((s) => s.execute()))();
		},
	};
	return { db, sqlite };
}
