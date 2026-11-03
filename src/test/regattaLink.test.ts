import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { HelmNote, LinkHost, PeerExtension, REGATTA_ID, RegattaLink, apiOf, copyNotes, hasMembers, sameNotes } from '../regattaLink';

// A fake Regatta extension and the host that finds it: what `vscode.extensions` would give.
class FakeRegatta {
  listeners = new Set<() => unknown>();
  notes: Map<string, HelmNote> = new Map();
  activations = 0;
  constructor(public apiVersion: unknown = 1) {}
  exports() {
    return {
      apiVersion: this.apiVersion,
      helmNotes: () => this.notes,
      onDidChangeHelmNotes: (l: () => unknown) => {
        this.listeners.add(l);
        return { dispose: () => this.listeners.delete(l) };
      },
    };
  }
  set(notes: Map<string, HelmNote>) {
    this.notes = notes;
    for (const l of this.listeners) l();
  }
}

function host(): LinkHost & { installed: FakeRegatta | null; lines: string[]; asked: string[] } {
  const h = {
    installed: null as FakeRegatta | null,
    lines: [] as string[],
    asked: [] as string[],
    getExtension(id: string): PeerExtension | undefined {
      h.asked.push(id);
      const r = h.installed;
      if (!r) return undefined;
      let active = false;
      let exp: unknown;
      return {
        get isActive() {
          return active;
        },
        get exports() {
          return exp;
        },
        activate: async () => {
          r.activations++;
          active = true;
          exp = r.exports();
          return exp;
        },
      };
    },
    log(level: 'info' | 'warn', line: string) {
      h.lines.push(`${level} ${line}`);
    },
  };
  return h;
}

const stall: HelmNote = { kind: 'stall', word: 'stalled', line: 'Helm: stalled — no output for 20 min' };
const skipper: HelmNote = { kind: 'skipper', word: 'skipper', line: 'Helm: the skipper of app' };

test('present: Regatta is activated, its notes read, and a change repaints', async () => {
  const h = host();
  h.installed = new FakeRegatta();
  h.installed.notes = new Map([['s1', stall]]);
  let changes = 0;
  const link = new RegattaLink(h, () => changes++);
  await link.look();
  assert.deepEqual(h.asked, [REGATTA_ID]);
  assert.equal(h.installed.activations, 1);
  assert.equal(link.installed, true);
  assert.equal(link.linked, true);
  assert.deepEqual([...link.notes], [['s1', stall]]);
  assert.equal(changes, 1, 'found with notes: one change');
  h.installed.set(new Map([['s1', stall], ['s2', skipper]]));
  assert.equal(changes, 2);
  assert.equal(link.notes.get('s2')?.word, 'skipper');
  h.installed.set(new Map([['s1', { ...stall }], ['s2', { ...skipper }]]));
  assert.equal(changes, 2, 'the same notes again: no repaint');
  assert.ok(h.lines.includes('info regatta: found, apiVersion 1'));
});

test('absent: no notes, not installed, and nothing to tell', async () => {
  const h = host();
  let changes = 0;
  const link = new RegattaLink(h, () => changes++);
  await link.look();
  assert.equal(link.installed, false);
  assert.equal(link.linked, false);
  assert.equal(link.notes.size, 0);
  assert.equal(changes, 0, 'absent at start is what the view already shows');
});

test('wrong apiVersion: installed (no Add item) but used as absent', async () => {
  for (const v of [2, 0, '1', null]) {
    const h = host();
    h.installed = new FakeRegatta(v);
    h.installed.notes = new Map([['s1', stall]]);
    let changes = 0;
    const link = new RegattaLink(h, () => changes++);
    await link.look();
    assert.equal(link.installed, true, `${String(v)}: installed`);
    assert.equal(link.linked, false, `${String(v)}: not linked`);
    assert.equal(link.notes.size, 0, `${String(v)}: no notes`);
    assert.equal(changes, 1, `${String(v)}: the installed key changed`);
    assert.equal(h.installed.listeners.size, 0, `${String(v)}: never subscribed`);
    assert.ok(h.lines.some((l) => l.includes('not apiVersion 1')));
  }
});

test('apiVersion 1 lacking a member is used as absent', async () => {
  const h = host();
  const r = new FakeRegatta();
  h.installed = r;
  r.exports = () => ({ apiVersion: 1, helmNotes: () => new Map() }) as ReturnType<FakeRegatta['exports']>;
  const link = new RegattaLink(h, () => undefined);
  await link.look();
  assert.equal(link.installed, true);
  assert.equal(link.linked, false);
  assert.ok(h.lines.some((l) => l.startsWith('warn') && l.includes('lacks part of it')));
});

test('installed later: found on the next look (extensions.onDidChange), and uninstalled again', async () => {
  const h = host();
  let changes = 0;
  const link = new RegattaLink(h, () => changes++);
  await link.look();
  assert.equal(link.linked, false);
  const r = new FakeRegatta();
  r.notes = new Map([['s1', skipper]]);
  h.installed = r;
  await link.look();
  assert.equal(link.installed, true);
  assert.equal(link.linked, true);
  assert.equal(link.notes.get('s1')?.kind, 'skipper');
  assert.equal(changes, 1);
  h.installed = null;
  await link.look();
  assert.equal(link.installed, false);
  assert.equal(link.notes.size, 0, 'gone: its notes go with it');
  assert.equal(changes, 2);
  assert.equal(r.listeners.size, 0, 'its event is let go');
  r.set(new Map([['s9', stall]]));
  assert.equal(link.notes.size, 0, 'a gone peer firing changes nothing');
});

test('a slow lookup never overwrites a later one', async () => {
  const h = host();
  const r = new FakeRegatta();
  r.notes = new Map([['s1', stall]]);
  let release!: () => void;
  const gate = new Promise<void>((res) => (release = res));
  h.installed = r;
  const real = h.getExtension.bind(h);
  let first = true;
  h.getExtension = (id) => {
    const ext = real(id);
    if (!ext || !first) return ext;
    first = false;
    return { isActive: false, exports: undefined, activate: async () => (await gate, ext.activate()) };
  };
  const link = new RegattaLink(h, () => undefined);
  const slow = link.look();
  h.installed = null;
  await link.look();
  release();
  await slow;
  assert.equal(link.linked, false, 'the later answer (uninstalled) stands');
});

test('a peer that throws: logged once, no notes, never an exception out', async () => {
  const h = host();
  const r = new FakeRegatta();
  h.installed = r;
  r.exports = () =>
    ({
      apiVersion: 1,
      helmNotes: () => {
        throw new Error('deactivating');
      },
      onDidChangeHelmNotes: (l: () => unknown) => {
        r.listeners.add(l);
        return { dispose: () => r.listeners.delete(l) };
      },
    }) as unknown as ReturnType<FakeRegatta['exports']>;
  const link = new RegattaLink(h, () => undefined);
  await link.look();
  r.set(new Map());
  r.set(new Map());
  assert.equal(link.notes.size, 0);
  assert.equal(h.lines.filter((l) => l.includes('deactivating')).length, 1);

  const h2 = host();
  h2.installed = new FakeRegatta();
  h2.getExtension = () => ({ isActive: false, exports: undefined, activate: () => Promise.reject(new Error('boom')) });
  const link2 = new RegattaLink(h2, () => undefined);
  await link2.look();
  assert.equal(link2.installed, false, 'one that fails to activate is not there');
  assert.ok(h2.lines.some((l) => l.includes('did not activate: boom')));

  // VS Code then counts the failed extension as active, with no exports: still not there.
  h2.getExtension = () => ({ isActive: true, exports: undefined, activate: () => Promise.reject(new Error('boom')) });
  await link2.look();
  assert.equal(link2.installed, false, 'a failed activation stays failed on the next look');
  assert.ok(!h2.lines.some((l) => l.includes('not apiVersion 1')), 'never mistaken for another apiVersion');
});

test('a peer that changes its map in place still repaints', async () => {
  const h = host();
  const r = new FakeRegatta();
  h.installed = r;
  let changes = 0;
  const link = new RegattaLink(h, () => changes++);
  await link.look();
  assert.equal(changes, 1, 'found');
  r.notes.set('s1', stall);
  r.set(r.notes);
  assert.equal(changes, 2, 'the same map, one note more');
  assert.equal(link.notes.get('s1')?.word, 'stalled');
});

test('copyNotes keeps well-formed notes and drops the rest', () => {
  const raw = new Map<unknown, unknown>([
    ['ok', stall],
    ['badKind', { kind: 'other', word: 'x', line: 'y' }],
    ['noLine', { kind: 'stall', word: 'x' }],
    [7, stall],
    ['null', null],
  ]);
  assert.deepEqual([...copyNotes(raw)], [['ok', stall]]);
  assert.equal(copyNotes(null).size, 0);
  assert.equal(copyNotes({ s1: stall }).size, 0, 'a plain object is not a map');
  assert.notEqual(copyNotes(raw).get('ok'), stall, 'a copy, not the peer’s object');
});

test('apiOf, hasMembers and sameNotes', () => {
  assert.deepEqual(apiOf({ apiVersion: 1, x: 1 }, 1), { apiVersion: 1, x: 1 });
  assert.equal(apiOf({ apiVersion: 2 }, 1), null);
  assert.equal(apiOf(undefined, 1), null);
  assert.equal(apiOf('1', 1), null);
  assert.equal(hasMembers({ a: () => 1, b: () => 2 }, ['a', 'b']), true);
  assert.equal(hasMembers({ a: () => 1, b: 2 }, ['a', 'b']), false);
  assert.equal(sameNotes(new Map([['a', stall]]), new Map([['a', { ...stall }]])), true);
  assert.equal(sameNotes(new Map([['a', stall]]), new Map([['a', { ...stall, word: '' }]])), false);
  assert.equal(sameNotes(new Map([['a', stall]]), new Map()), false);
});
