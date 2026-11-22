import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as http from 'node:http';
import { answer, startLinkServer } from '../linkServer';
import { handlerUri } from '../sessionLink';

const UUID = '0b1c2d3e-4f50-4617-8899-aabbccddeeff';
const target = (id: string, source: string | null) => handlerUri('vscode', id, source);

function get(port: number, path: string, method = 'GET'): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('a session path redirects to the URI handler, and nothing else does', () => {
  const a = answer('GET', `/session/${UUID}`, target);
  assert.equal(a.status, 302);
  assert.equal((a.headers as Record<string, string>).Location, `vscode://220labs.sheepfold/open?id=${UUID}`);
  assert.match(a.body, /href="vscode:\/\/220labs\.sheepfold\/open\?id=0b1c2d3e/);
  assert.equal(answer('GET', '/session/x%0d%0aSet-Cookie:a', target).status, 404);
  assert.equal(answer('GET', '/', target).status, 404);
  assert.equal(answer('POST', `/session/${UUID}`, target).status, 405);
  assert.equal(answer('GET', '/ping', target).status, 200);
  const codex = answer('GET', `/session/${UUID}?source=codex`, target);
  assert.equal((codex.headers as Record<string, string>).Location, `vscode://220labs.sheepfold/open?id=${UUID}&source=codex`);
});

test('the server answers on loopback, says who it is on /ping, and closes', async () => {
  const hops: string[] = [];
  const server = await startLinkServer({ port: 0, target, onHop: (id) => hops.push(id) });
  try {
    const r = await get(server.port, `/session/${UUID}?from=chat`);
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, `vscode://220labs.sheepfold/open?id=${UUID}`);
    assert.equal(r.headers['cache-control'], 'no-store');
    assert.deepEqual(hops, [UUID]);
    const head = await get(server.port, `/session/${UUID}`, 'HEAD');
    assert.equal(head.status, 302);
    assert.equal(head.body, '');
    const ping = await get(server.port, '/ping');
    assert.deepEqual(JSON.parse(ping.body), { name: 'sheepfold-link' });
    assert.equal((await get(server.port, '/session/..%2F..%2Fetc')).status, 404);
  } finally {
    await server.close();
  }
  await assert.rejects(get(server.port, '/ping'));
});

test('a taken port is the caller\'s EADDRINUSE, not a crash', async () => {
  const first = await startLinkServer({ port: 0, target });
  try {
    await assert.rejects(startLinkServer({ port: first.port, target }), (e: NodeJS.ErrnoException) => e.code === 'EADDRINUSE');
  } finally {
    await first.close();
  }
});
