import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../../dsh-acp');
const hostRouting = require(path.join(root, 'dsh-host-routing.js'));
const isWin = process.platform === 'win32';

const PROXY_URL = 'http://127.0.0.1:43210/v1';
const PROXY_TOKEN = 'ephemeral-secret';

function routedEnv(extra = {}) {
  return {
    CINDY_HOST_MODEL_PROXY_URL: PROXY_URL,
    CINDY_HOST_MODEL_PROXY_TOKEN: PROXY_TOKEN,
    CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
    CINDY_HOST_MODEL_ID: 'group/deepseek-v4.1-flash',
    ...extra,
  };
}

test('resolveHostModelRoute is inactive without any CINDY_HOST_MODEL_* variable', () => {
  assert.deepEqual(hostRouting.resolveHostModelRoute({ PATH: '/usr/bin' }), { active: false });
  assert.deepEqual(hostRouting.resolveHostModelRoute({}), { active: false });
});

test('resolveHostModelRoute maps OpenAI protocols to dsh api ids and keeps confirmed limits', () => {
  const chat = hostRouting.resolveHostModelRoute(routedEnv({
    CINDY_HOST_MODEL_CONTEXT_WINDOW: '272000',
    CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '64000',
  }));
  assert.deepEqual(chat, {
    active: true,
    ok: true,
    route: {
      protocol: 'openai-chat',
      api: 'openai-completions',
      baseUrl: PROXY_URL,
      modelId: 'group/deepseek-v4.1-flash',
      contextWindow: 272000,
      maxOutputTokens: 64000,
    },
  });

  const responses = hostRouting.resolveHostModelRoute(routedEnv({
    CINDY_HOST_MODEL_PROTOCOL: 'openai-responses',
    CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:43210/v1/',
  }));
  assert.equal(responses.ok, true);
  assert.equal(responses.route.api, 'openai-responses');
  assert.equal(responses.route.baseUrl, PROXY_URL);
  assert.equal(responses.route.contextWindow, undefined);
  assert.equal(responses.route.maxOutputTokens, undefined);
});

test('resolveHostModelRoute fails closed on partial, unsupported or unsafe host proxy settings', () => {
  const bad = [
    [{ CINDY_HOST_MODEL_PROXY_URL: PROXY_URL }, /Incomplete host model proxy configuration/],
    [routedEnv({ CINDY_HOST_MODEL_PROXY_TOKEN: '' }), /Incomplete host model proxy configuration/],
    [routedEnv({ CINDY_HOST_MODEL_PROTOCOL: 'anthropic-messages' }), /Unsupported host model protocol/],
    [routedEnv({ CINDY_HOST_MODEL_PROXY_URL: 'http://example.test:43210/v1' }), /loopback/],
    [routedEnv({ CINDY_HOST_MODEL_PROXY_URL: 'file:///tmp/proxy' }), /HTTP\(S\)/],
    [routedEnv({ CINDY_HOST_MODEL_PROXY_URL: PROXY_URL + '?x=1' }), /must not carry/],
    [routedEnv({ CINDY_HOST_MODEL_PROXY_TOKEN: 'bad\ntoken' }), /Invalid host model proxy token/],
    [routedEnv({ CINDY_HOST_MODEL_CONTEXT_WINDOW: '0' }), /Invalid host model context window/],
    [routedEnv({ CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '12x' }), /Invalid host model max output tokens/],
    [routedEnv({ CINDY_HOST_MODEL_ID: 'bad\nid' }), /Invalid host model id/],
  ];
  for (const [env, pattern] of bad) {
    const result = hostRouting.resolveHostModelRoute(env);
    assert.equal(result.active, true, JSON.stringify(env));
    assert.equal(result.ok, false, JSON.stringify(env));
    assert.match(result.error, pattern);
  }
});

test('launchEnv keeps only the provider token from Cindy host-routing variables', () => {
  const env = routedEnv({
    CINDY_HOST_MODEL_CONTEXT_WINDOW: '272000',
    CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '64000',
    KEEP_THIS: 'yes',
  });
  const sanitized = hostRouting.launchEnv(env);
  assert.equal(sanitized.DSH_CINDY_HOST_MODEL_PROXY_TOKEN, PROXY_TOKEN);
  assert.equal(sanitized.CINDY_HOST_MODEL_PROXY_TOKEN, undefined);
  assert.equal(sanitized.CINDY_HOST_MODEL_PROXY_URL, undefined);
  assert.equal(sanitized.CINDY_HOST_MODEL_PROTOCOL, undefined);
  assert.equal(sanitized.CINDY_HOST_MODEL_ID, undefined);
  assert.equal(sanitized.CINDY_HOST_MODEL_CONTEXT_WINDOW, undefined);
  assert.equal(sanitized.CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS, undefined);
  assert.equal(sanitized.KEEP_THIS, 'yes');
});

test('buildHostModelPatch adds a provider row and points the acp profile at it without embedding the token', () => {
  const patch = hostRouting.buildHostModelPatch({
    protocol: 'openai-chat',
    api: 'openai-completions',
    baseUrl: PROXY_URL,
    contextWindow: 272000,
    maxOutputTokens: 64000,
  });
  assert.match(patch, /^- insert:\n    - id: llm-pi-ai-cindy-host\n      name: "@deepseek-ai\/dsh-llm-pi-ai\/provider"/m);
  assert.match(patch, /^        provider: "cindy-host"$/m);
  assert.match(patch, /^        apiKeyEnv: "DSH_CINDY_HOST_MODEL_PROXY_TOKEN"$/m);
  assert.match(patch, /^        api: "openai-completions"$/m);
  assert.match(patch, /^        baseURL: "http:\/\/127\.0\.0\.1:43210\/v1"$/m);
  assert.match(patch, /^          - id: "cindy-host-model"$/m);
  assert.match(patch, /^            contextWindow: 272000$/m);
  assert.match(patch, /^            maxTokens: 64000$/m);
  for (const level of hostRouting.REASONING_LEVELS) {
    assert.match(patch, new RegExp(`^              ${level}: "${level}"$`, 'm'));
  }
  assert.match(patch, /^- id: acp\n  config:\n    provider: "cindy-host"\n    model: "cindy-host-model"\n$/m);
  assert.ok(!patch.includes(PROXY_TOKEN), 'the per-session token must only travel in the environment');

  const minimal = hostRouting.buildHostModelPatch({
    protocol: 'openai-responses',
    api: 'openai-responses',
    baseUrl: PROXY_URL,
  });
  assert.match(minimal, /^        api: "openai-responses"$/m);
  assert.doesNotMatch(minimal, /contextWindow|maxTokens:/);
});

test('prepareLaunchDir writes only the overlay and removeLaunchDir cleans it up', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-routing-test-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));
  const dir = hostRouting.prepareLaunchDir({
    protocol: 'openai-chat',
    api: 'openai-completions',
    baseUrl: PROXY_URL,
  }, tmpRoot);
  assert.deepEqual(fs.readdirSync(dir), [hostRouting.PATCH_FILE]);
  assert.match(fs.readFileSync(path.join(dir, hostRouting.PATCH_FILE), 'utf8'), /baseURL: "http:\/\/127\.0\.0\.1:43210\/v1"/);
  hostRouting.removeLaunchDir(dir);
  assert.equal(fs.existsSync(dir), false);
});

const FAKE_DSH_SOURCE = `'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('dsh 0.2.2\\n');
  process.exit(0);
}
if (process.env.FAKE_DSH_LAUNCHFILE) {
  fs.writeFileSync(process.env.FAKE_DSH_LAUNCHFILE, JSON.stringify({
    args,
    cwd: process.cwd(),
    files: fs.readdirSync(process.cwd()),
    patchContent: fs.existsSync(args[3]) ? fs.readFileSync(args[3], 'utf8') : null,
    tokenSeen: process.env.DSH_CINDY_HOST_MODEL_PROXY_TOKEN === ${JSON.stringify(PROXY_TOKEN)},
    originalToken: process.env.CINDY_HOST_MODEL_PROXY_TOKEN,
    proxyUrl: process.env.CINDY_HOST_MODEL_PROXY_URL,
    protocol: process.env.CINDY_HOST_MODEL_PROTOCOL,
    modelId: process.env.CINDY_HOST_MODEL_ID,
  }));
}
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

function makeFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-bridge-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  const script = path.join(dir, 'fake-dsh.js');
  fs.writeFileSync(script, FAKE_DSH_SOURCE, 'utf8');
  if (isWin) {
    fs.writeFileSync(path.join(bin, 'dsh.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
  } else {
    const dsh = path.join(bin, 'dsh');
    fs.writeFileSync(dsh, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    fs.chmodSync(dsh, 0o755);
  }
  const env = { ...extraEnv };
  if (isWin) {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    Object.assign(env, {
      SystemRoot: systemRoot,
      PATH: [bin, path.join(systemRoot, 'System32')].join(';'),
      USERPROFILE: home,
      APPDATA: path.join(home, 'AppData', 'Roaming'),
      LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      TEMP: os.tmpdir(),
      TMP: os.tmpdir(),
    });
  } else {
    Object.assign(env, { PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: home, TMPDIR: os.tmpdir() });
  }
  return { dir, env };
}

function startBridge(env, args = [], cwd = os.tmpdir()) {
  const child = spawn(process.execPath, [path.join(root, 'dsh-acp.js'), ...args], { env, cwd, stdio: 'pipe' });
  const stdout = [];
  const stderr = [];
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  return {
    child,
    closed,
    stdout: () => Buffer.concat(stdout).toString('utf8'),
    stderr: () => Buffer.concat(stderr).toString('utf8'),
  };
}

describe('dsh-acp host-model routing launch', { concurrency: true, timeout: 20_000 }, () => {
  test('starts dsh with the generated overlay in a private directory and removes it on exit', async (t) => {
    const launchFile = path.join(os.tmpdir(), `dsh-host-launch-${process.pid}-${Date.now()}.json`);
    t.after(() => fs.rmSync(launchFile, { force: true }));
    const fixture = makeFixture(t, routedEnv({
      CINDY_HOST_MODEL_CONTEXT_WINDOW: '272000',
      CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '64000',
      FAKE_DSH_LAUNCHFILE: launchFile,
    }));
    const bridge = startBridge(fixture.env, [], fixture.dir);
    bridge.child.stdin.end();
    const { code } = await bridge.closed;
    assert.equal(code, 0, bridge.stderr());

    const launch = JSON.parse(fs.readFileSync(launchFile, 'utf8'));
    assert.equal(launch.args[0], '--profile');
    assert.equal(launch.args[1], 'acp');
    assert.equal(launch.args[2], '--patch');
    assert.ok(path.isAbsolute(launch.args[3]), 'the generated patch path is absolute');
    assert.match(launch.args[3], /cindy-dsh-host-/);
    assert.equal(launch.cwd, fixture.dir, 'host routing preserves the task working directory');
    assert.ok(!launch.files.includes('host-model.patch.yml'), 'the overlay is not written into the task directory');
    assert.equal(launch.tokenSeen, true, 'the proxy token stays available to the apiKeyEnv reference');
    assert.equal(launch.originalToken, undefined, 'the original host token name is not passed to dsh');
    assert.equal(launch.proxyUrl, undefined, 'the proxy URL is not passed to dsh');
    assert.equal(launch.protocol, undefined, 'the host protocol is not passed to dsh');
    assert.equal(launch.modelId, undefined, 'the host model id is not passed to dsh');
    assert.match(launch.patchContent, /^        baseURL: "http:\/\/127\.0\.0\.1:43210\/v1"$/m);
    assert.match(launch.patchContent, /^        api: "openai-completions"$/m);
    assert.match(launch.patchContent, /^            contextWindow: 272000$/m);
    assert.match(launch.patchContent, /^            maxTokens: 64000$/m);
    assert.match(launch.patchContent, /^    provider: "cindy-host"\n    model: "cindy-host-model"$/m);
    assert.ok(!fs.existsSync(launch.args[3]), 'the private overlay is removed when the task ends');
  });

  test('fails closed on incomplete or unsupported host routing without starting dsh', async (t) => {
    const cases = [
      [{ CINDY_HOST_MODEL_PROXY_URL: PROXY_URL }, /Incomplete host model proxy configuration/],
      [routedEnv({ CINDY_HOST_MODEL_PROTOCOL: 'anthropic-messages' }), /Unsupported host model protocol/],
    ];
    for (const [env, pattern] of cases) {
      const launchFile = path.join(os.tmpdir(), `dsh-host-no-launch-${process.pid}-${Date.now()}.json`);
      t.after(() => fs.rmSync(launchFile, { force: true }));
      const fixture = makeFixture(t, { ...env, FAKE_DSH_LAUNCHFILE: launchFile });
      const bridge = startBridge(fixture.env);
      const { code } = await bridge.closed;
      assert.equal(code, 78);
      assert.equal(bridge.stdout(), '');
      assert.match(bridge.stderr(), pattern);
      assert.equal(fs.existsSync(launchFile), false, 'dsh was never launched');
    }
  });

  test('refuses to combine host-model routing with a remote workspace launch', async (t) => {
    const launchFile = path.join(os.tmpdir(), `dsh-host-remote-${process.pid}-${Date.now()}.json`);
    t.after(() => fs.rmSync(launchFile, { force: true }));
    const fixture = makeFixture(t, routedEnv({ FAKE_DSH_LAUNCHFILE: launchFile }));
    const bridge = startBridge(fixture.env, ['--cindy-remote-workspace']);
    const { code } = await bridge.closed;
    assert.equal(code, 78);
    assert.equal(bridge.stdout(), '');
    assert.match(bridge.stderr(), /Host model routing is only supported for local tasks/);
    assert.equal(fs.existsSync(launchFile), false);
  });
});
