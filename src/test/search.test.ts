import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { findMatch, isSearching, parseQuery, resultLine } from '../search';

const FIELDS = [
  ['Title', 'Fix the login page'],
  ['Branch', 'feature/Cursor-paging'],
  ['Session', 'aaaaaaaa-0000-4000-8000-000000000001'],
] as const;

test('an empty bar searches nothing', () => {
  assert.deepEqual(parseQuery('   '), { kind: 'none' });
  assert.equal(isSearching(parseQuery('')), false);
  assert.equal(findMatch(parseQuery(''), FIELDS), null);
});

test('words: any case, any order, each anywhere; the first word names the field', () => {
  assert.equal(findMatch(parseQuery('LOGIN'), FIELDS), 'Title');
  assert.equal(findMatch(parseQuery('cursor login'), FIELDS), 'Branch');
  assert.equal(findMatch(parseQuery('login nothere'), FIELDS), null);
  assert.equal(findMatch(parseQuery('aaaaaaaa-0000'), FIELDS), 'Session', 'a session id is searched');
});

test('/pattern/ is a regular expression, case-insensitive unless it has flags', () => {
  assert.equal(findMatch(parseQuery('/^feature\\/cur/'), FIELDS), 'Branch');
  assert.equal(findMatch(parseQuery('/^feature\\/cur/s'), FIELDS), null, 'its own flags replace the default');
  assert.equal(findMatch(parseQuery('/[0-9a-f]{8}-0000/'), FIELDS), 'Session');
});

test('a global pattern finds the same row every time', () => {
  const q = parseQuery('/login/g');
  assert.equal(findMatch(q, FIELDS), 'Title');
  assert.equal(findMatch(q, FIELDS), 'Title');
});

test('a pattern still being typed narrows nothing and says why', () => {
  const q = parseQuery('/(open/');
  assert.equal(q.kind, 'bad');
  assert.equal(isSearching(q), false);
  assert.match(resultLine(q, 0, 10, false) ?? '', /^Not a pattern yet/);
});

test('a lone slash and a path are words, not a pattern', () => {
  assert.equal(parseQuery('/').kind, 'words');
  assert.equal(parseQuery('/work/app').kind, 'words');
  assert.equal(parseQuery('/work/app/src').kind, 'words');
});

test('the line says how many, and where the search stopped', () => {
  assert.equal(resultLine(parseQuery('x'), 3, 40, false), '3 of 40');
  assert.equal(resultLine(parseQuery('x'), 3, 140, true), '3 of 140 recent sessions');
  assert.equal(resultLine(parseQuery('x'), 0, 140, true), 'No session among 140 recent sessions matches.');
  assert.equal(resultLine(parseQuery(''), 0, 100, true), null);
});
