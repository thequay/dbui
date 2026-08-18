/**
 * Runs the real PostgreSQL introspection queries against an in-process
 * Postgres (PGlite), so the catalog SQL is verified without a live server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { introspect } from '../src/engines/postgres.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const db = await PGlite.create();
await db.exec(fs.readFileSync(path.join(here, 'fixture.sql'), 'utf8'));

// PGlite exposes the same query(sql, params) -> { rows } shape the pool does.
const pool = { query: (sql, params) => db.query(sql, params) };
const schema = await introspect(pool, {});
const table = (name) => schema.tables.find((entry) => entry.name === name);

test('finds every table and view in the public schema', () => {
    assert.deepEqual(schema.schemas, ['public']);
    const names = schema.tables.map((entry) => entry.name);
    for (const expected of ['users', 'posts', 'comments', 'roles', 'role_user', 'categories', 'tags', 'post_tag']) {
        assert.ok(names.includes(expected), `missing ${expected}`);
    }
    assert.equal(table('published_posts').kind, 'view');
});

test('reads column types, nullability, defaults and identity', () => {
    const users = table('users');
    const byName = Object.fromEntries(users.columns.map((column) => [column.name, column]));
    assert.equal(byName.id.type, 'bigint');
    assert.equal(byName.id.isPrimary, true);
    assert.equal(byName.id.autoIncrement, true);
    assert.equal(byName.name.type, 'character varying(255)');
    assert.equal(byName.email.isUnique, true);
    assert.equal(byName.email_verified_at.nullable, true);
    assert.equal(byName.created_at.nullable, false);
    assert.match(byName.created_at.default, /now\(\)/);
    assert.deepEqual(users.primaryKey, ['id']);
});

test('carries table and column comments', () => {
    assert.equal(table('users').comment, 'Application accounts');
    const email = table('users').columns.find((column) => column.name === 'email');
    assert.equal(email.comment, 'Login identity, unique');
});

test('expands enum values', () => {
    const status = table('posts').columns.find((column) => column.name === 'status');
    assert.deepEqual(status.enumValues, ['draft', 'published', 'archived']);
});

test('maps foreign keys with actions and optionality', () => {
    const byName = Object.fromEntries(schema.relations.map((relation) => [relation.name, relation]));
    const userFk = byName.posts_user_id_fkey;
    assert.deepEqual(userFk.from, { table: 'public.posts', columns: ['user_id'] });
    assert.deepEqual(userFk.to, { table: 'public.users', columns: ['id'] });
    assert.equal(userFk.onDelete, 'CASCADE');
    assert.equal(userFk.optional, false);

    const categoryFk = byName.posts_category_id_fkey;
    assert.equal(categoryFk.onDelete, 'SET NULL');
    assert.equal(categoryFk.optional, true, 'nullable FK is an optional relation');

    assert.equal(byName.categories_parent_id_fkey.selfReference, true);
    assert.equal(schema.relations.length, 9);
});

test('records composite primary keys on pivot tables', () => {
    assert.deepEqual(table('post_tag').primaryKey, ['post_id', 'tag_id']);
    const columns = table('post_tag').columns;
    assert.ok(columns.every((column) => column.isPrimary && column.foreignKeys.length === 1));
});

test('lists indexes with their columns', () => {
    const index = table('posts').indexes.find((entry) => entry.name === 'posts_status_published_at_index');
    assert.deepEqual(index.columns, ['status', 'published_at']);
    assert.equal(index.unique, false);
    assert.ok(table('posts').indexes.some((entry) => entry.primary));
});

test('links foreign key columns back to their target', () => {
    const postId = table('comments').columns.find((column) => column.name === 'post_id');
    assert.deepEqual(postId.foreignKeys, [
        { constraint: 'comments_post_id_fkey', table: 'public.posts', column: 'id' },
    ]);
});
