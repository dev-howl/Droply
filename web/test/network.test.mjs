import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../network.js', import.meta.url)), 'utf8');

test('authentication sends the latest profile even if it changed while connecting', async () => {
  const id = '8b9962de-d9e4-4459-aefa-b3ba960f1234';
  let profile = { id, name: '', avatar: '' };
  let socket;
  class Socket {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = 1; this.sent = []; this.bufferedAmount = 0; }
    send(message) { this.sent.push(JSON.parse(message)); }
    close() { this.readyState = 3; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' }, DroplyWebStore: {
      profile: async () => ({ ...profile }),
      credential: async () => ({ token: 'A'.repeat(43), registered: true })
    } },
    WebSocket: Socket, URL, console, setTimeout, clearTimeout, Math
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(socket);
  profile = { id, name: 'Alice', avatar: '' };
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  await new Promise(resolve => setImmediate(resolve));
  const hello = socket.sent.find(message => message.t === 'hello');
  assert.equal(hello?.name, 'Alice');
  net.close();
});


test('friend subscriptions and lookup are delivered after hello, not dropped during authentication', async () => {
  const id = 'a23af3d2-29f1-4aa1-89a1-0c1e21d1d928';
  const code = 'DRP-1234-5678-9ABC';
  const watch = { t: 'watch', friends: [], codes: [code], notify: [] };
  const profile = { id, name: 'Ava', avatar: '' };
  let socket;
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() { socket = this; this.readyState = 1; this.sent = []; this.bufferedAmount = 0; }
    send(message) { this.sent.push(JSON.parse(message)); }
    close() { this.readyState = 3; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' }, DroplyWebStore: {
      profile: async () => ({ ...profile }),
      credential: async () => ({ token: 'A'.repeat(43), registered: true })
    } },
    WebSocket: Socket, URL, console, setTimeout, clearTimeout, Math
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  const states = [];
  net.on('server-event', event => {
    if (event.t === 'state' && event.state === 'connected') {
      states.push('connected');
      net.sendSignal(watch);
    }
  });
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  // Reproduce the initial registration race: the user adds a friend just as
  // authentication completes, before the asynchronous hello has been sent.
  net.sendSignal(watch);
  net.sendSignal({ t: 'lookup', code });
  assert.deepEqual(socket.sent.map(x => x.t), ['auth'], 'Do not send watches before the device is announced');
  await new Promise(resolve => setImmediate(resolve));
  const kinds = socket.sent.map(x => x.t);
  assert.deepEqual(kinds.slice(0, 4), ['auth', 'hello', 'watch', 'lookup']);
  assert.deepEqual(states, ['connected']);
  assert.equal(socket.sent[2].codes[0], code);
  net.close();
});

test('first-run profile setup flushes pending friend lookups once a name exists', async () => {
  const id = 'bf0db7bd-5244-4a34-ae5d-43ec45c7f51c';
  const code = 'DRP-9876-5432-1ABC';
  let profile = { id, name: '', avatar: '' }, socket;
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() { socket = this; this.readyState = 1; this.sent = []; this.bufferedAmount = 0; }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' }, DroplyWebStore: {
      profile: async () => ({ ...profile }),
      credential: async () => ({ token: 'A'.repeat(43), registered: true })
    } },
    WebSocket: Socket, URL, console, setTimeout, clearTimeout, Math
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  await new Promise(resolve => setImmediate(resolve));
  net.sendSignal({ t: 'watch', friends: [], codes: [code], notify: [] });
  net.sendSignal({ t: 'lookup', code });
  assert.deepEqual(socket.sent.map(x => x.t), ['auth']);
  profile = { ...profile, name: 'Ava' };
  net.sendSignal({ t: 'hello' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(socket.sent.map(x => x.t).slice(0, 4), ['auth', 'hello', 'watch', 'lookup']);
  assert.equal(socket.sent[1].name, 'Ava');
  net.close();
});

test('returning to a backgrounded tab refreshes the friend-code subscription immediately', async () => {
  const id = '96025c2c-bafd-4656-a1ea-a491b92232bc';
  const code = 'DRP-1234-5678-9ABC';
  let socket;
  const listeners = {};
  const doc = {
    visibilityState: 'visible',
    addEventListener: (name, fn) => { listeners[name] = fn; }
  };
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() { socket = this; this.readyState = 1; this.sent = []; this.bufferedAmount = 0; }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' },
      addEventListener: (name, fn) => { listeners[name] = fn; },
      DroplyWebStore: {
        profile: async () => ({ id, name: 'Ava', avatar: '' }),
        credential: async () => ({ token: 'A'.repeat(43), registered: true })
      } },
    document: doc, WebSocket: Socket, URL, console, setTimeout, clearTimeout, Math
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  net.on('server-event', event => {
    if (event.t === 'state' && event.state === 'connected')
      net.sendSignal({ t: 'watch', friends: [], codes: [code], notify: [] });
  });
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  await new Promise(resolve => setImmediate(resolve));
  const before = socket.sent.filter(x => x.t === 'watch').length;
  assert.ok(before >= 1);
  doc.visibilityState = 'hidden';
  listeners.visibilitychange();
  assert.equal(socket.sent.filter(x => x.t === 'watch').length, before);
  doc.visibilityState = 'visible';
  listeners.visibilitychange();
  assert.equal(socket.sent.filter(x => x.t === 'watch').length, before + 1);
  net.close();
});


test('private preview detects stale upstream connections after tab wake and reconnects', async () => {
  const id = 'b0f0f0b4-9f11-443f-aa3e-c597fe31006d';
  let socket, closed = 0, timerId = 0;
  const timers = new Map(), intervals = new Map(), listeners = {};
  const doc = { visibilityState: 'visible',
    addEventListener: (name, fn) => { listeners[name] = fn; } };
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() { socket = this; this.readyState = 1; this.sent = []; this.bufferedAmount = 0; }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; closed++; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' },
      DroplyPrivatePreview: true,
      addEventListener: (name, fn) => { listeners[name] = fn; },
      DroplyWebStore: {
        profile: async () => ({ id, name: 'Alice', avatar: '' }),
        credential: async () => ({ token: 'A'.repeat(43), registered: true })
      } },
    document: doc, WebSocket: Socket, URL, console, Math,
    setTimeout: (fn, ms) => { const n = ++timerId; timers.set(n, { fn, ms }); return n; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { const n = ++timerId; intervals.set(n, { fn, ms }); return n; },
    clearInterval: n => intervals.delete(n)
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  net.on('server-event', event => {
    if (event.t === 'state' && event.state === 'connected')
      net.sendSignal({ t: 'watch', friends: [], codes: [], notify: [] });
  });
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  socket.onopen();
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(socket.sent.some(m => m.t === 'hello'));
  const ticker = [...intervals.values()].find(x => x.ms === 15000);
  assert.ok(ticker, 'Preview must check upstream health while visible');
  ticker.fn();
  const probe = socket.sent.find(m => m.t === 'gateway-ping');
  assert.ok(probe && probe.id > 0);
  assert.equal([...timers.values()].filter(x => x.ms === 8000).length, 1);
  socket.onmessage({ data: JSON.stringify({ t: 'gateway-pong', id: probe.id }) });
  assert.equal([...timers.values()].filter(x => x.ms === 8000).length, 0,
    'Valid upstream pong cancels reconnect deadline');

  doc.visibilityState = 'hidden';
  ticker.fn();
  assert.equal(socket.sent.filter(m => m.t === 'gateway-ping').length, 1);
  doc.visibilityState = 'visible';
  listeners.visibilitychange();
  assert.equal(socket.sent.filter(m => m.t === 'gateway-ping').length, 2,
    'Resume must check connection immediately instead of waiting for interval');
  const staleDeadline = [...timers.values()].find(x => x.ms === 8000);
  assert.ok(staleDeadline);
  staleDeadline.fn();
  assert.equal(closed, 1, 'Stale upstream connection is closed for reconnection');
  net.close();
  assert.equal(intervals.size, 0, 'Background health interval is cleaned up');
});

test('public gateway tolerates cold start and monitors authenticated connection liveness', async () => {
  const id = 'b0f0f0b4-9f11-443f-aa3e-c597fe31006d';
  const timers = new Map(), intervals = new Map();
  let socket, serial = 0;
  class Socket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() { socket = this; this.readyState = 0; this.sent = []; this.bufferedAmount = 0; }
    send(m) { this.sent.push(JSON.parse(m)); }
    close() { this.readyState = 3; }
  }
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example', GATEWAY_HEARTBEAT: true },
      DroplyWebStore: { profile: async () => ({ id, name: 'Alice', avatar: '' }),
        credential: async () => ({ token: 'A'.repeat(43), registered: true }) } },
    WebSocket: Socket, URL, console, Math,
    setTimeout: (fn, ms) => { const n = ++serial; timers.set(n, { fn, ms }); return n; },
    clearTimeout: n => timers.delete(n),
    setInterval: (fn, ms) => { const n = ++serial; intervals.set(n, { fn, ms }); return n; },
    clearInterval: n => intervals.delete(n)
  };
  runInNewContext(source, sandbox, { timeout: 1000 });
  const net = sandbox.window.DroplyWebNetwork;
  await net.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok([...timers.values()].some(x => x.ms === 90000));
  socket.readyState = 1;
  socket.onopen();
  assert.ok(![...timers.values()].some(x => x.ms === 90000));
  assert.ok([...timers.values()].some(x => x.ms === 30000));
  socket.onmessage({ data: JSON.stringify({ t: 'authenticated', id }) });
  await new Promise(resolve => setImmediate(resolve));
  const ticker = [...intervals.values()].find(x => x.ms === 15000);
  assert.ok(ticker);
  ticker.fn();
  const probe = socket.sent.find(m => m.t === 'gateway-ping');
  assert.ok(probe);
  socket.onmessage({ data: JSON.stringify({ t: 'gateway-pong', id: probe.id }) });
  assert.ok(![...timers.values()].some(x => x.ms === 8000));
  ticker.fn();
  [...timers.values()].find(x => x.ms === 8000).fn();
  assert.equal(socket.readyState, 3);
  net.close();
});

test('diagnostics distinguish registration HTTP failures without exposing credentials', async () => {
  const id = 'a23af3d2-29f1-4aa1-89a1-0c1e21d1d928';
  const sandbox = {
    window: { CONFIG: { SERVER_URL: 'wss://signal.example' }, DroplyWebStore: {
      profile: async () => ({ id, name: 'Test', avatar: '' }),
      credential: async () => ({ token: 'A'.repeat(43), registered: false }),
      get: async () => ({})
    } },
    fetch: async () => ({ status: 403, ok: false }),
    URL, console, Math, setTimeout, clearTimeout, AbortSignal, crypto: { subtle: {} }
  };
  runInNewContext(source, sandbox);
  const net = sandbox.window.DroplyWebNetwork;
  try {
    await net.start();
    await new Promise(resolve => setImmediate(resolve));
    const status = await net.access();
    assert.equal(status.stage, 'registration');
    assert.equal(status.failure, 'registration-http-403');
    assert.doesNotMatch(JSON.stringify(status), /A{43}|a23af3d2/);
  } finally { net.close(); }
});
