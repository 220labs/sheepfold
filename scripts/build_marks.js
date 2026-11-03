#!/usr/bin/env node
// Writes media/marks/<family>/*.svg from src/marks.ts (compiled: run `tsc -p .` first). The files are
// committed so the extension needs no build step to run from source; the unit tests fail when
// one differs from what this would write. Standard library only.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'media', 'marks');
const { allMarks } = require(path.join(ROOT, 'out', 'marks.js'));

fs.mkdirSync(DIR, { recursive: true });
const want = allMarks();
// Every .svg one level down or at the top (the flat names before the family folders) that allMarks no longer writes.
for (const entry of fs.readdirSync(DIR, { withFileTypes: true })) {
  const names = entry.isDirectory() ? fs.readdirSync(path.join(DIR, entry.name)).map((n) => `${entry.name}/${n}`) : [entry.name];
  for (const name of names) if (name.endsWith('.svg') && !want.has(name)) fs.unlinkSync(path.join(DIR, name));
}
for (const [name, text] of want) {
  fs.mkdirSync(path.dirname(path.join(DIR, name)), { recursive: true });
  fs.writeFileSync(path.join(DIR, name), text);
}
console.log(`marks: ${want.size} files in media/marks`);
