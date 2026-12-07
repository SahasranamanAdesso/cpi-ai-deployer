'use strict';

// Exercises CpiDeployer through the real SAP Cloud SDK against a local mock
// tenant. The destination uses NoAuthentication because the OAuth2 token
// exchange is performed by the SAP BTP Destination Service and cannot run
// offline. Everything else - destination lookup, URLs, CSRF token and cookie
// handling, status codes and polling - goes through the SDK unchanged.

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { CpiDeployer, resolveDestinationName, DEFAULT_DESTINATION_NAME } = require('../src');

let server;
let base;
let requests;
let nextPostStatus;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      const url = req.url;

      if (req.method === 'GET' && url.startsWith('/api/v1/IntegrationPackages')) {
        res.writeHead(200, {
          'content-type': 'application/json',
          'x-csrf-token': 'CSRF-1',
          'set-cookie': ['JSESSIONID=sess1; Path=/; HttpOnly', 'sap-XSRF=x9; Path=/']
        });
        return res.end('{"d":{"results":[]}}');
      }
      if (req.method === 'POST' && url.startsWith('/api/v1/IntegrationDesigntimeArtifacts')) {
        if (nextPostStatus) {
          const status = nextPostStatus;
          nextPostStatus = null;
          res.writeHead(status, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: { value: 'Artifact already exists' } } }));
        }
        res.writeHead(201, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      if (req.method === 'PUT' && url.startsWith('/api/v1/IntegrationDesigntimeArtifacts')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('{}');
      }
      if (req.method === 'POST' && url.startsWith('/api/v1/DeployIntegrationDesigntimeArtifact')) {
        res.writeHead(202, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ d: { DeployedTask: 'task-1' } }));
      }
      if (req.method === 'GET' && url.startsWith('/api/v1/IntegrationRuntimeArtifacts(') && url.endsWith("/ErrorInformation/$value")) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end('');
      }
      if (req.method === 'GET' && url.startsWith('/api/v1/IntegrationRuntimeArtifacts')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ d: { Status: 'STARTED' } }));
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

beforeEach(() => {
  requests = [];
  nextPostStatus = null;
  process.env.destinations = JSON.stringify([
    { name: 'bpa-integration', url: base, type: 'HTTP', authentication: 'NoAuthentication' }
  ]);
  delete process.env.CPI_DESTINATION_NAME;
});

test('destination name: option, then CPI_DESTINATION_NAME, then default bpa-integration', () => {
  assert.equal(DEFAULT_DESTINATION_NAME, 'bpa-integration');
  assert.equal(resolveDestinationName(), 'bpa-integration');
  assert.equal(new CpiDeployer().getDestinationName(), 'bpa-integration');

  process.env.CPI_DESTINATION_NAME = 'from-env';
  assert.equal(new CpiDeployer().getDestinationName(), 'from-env');
  assert.equal(new CpiDeployer({ destinationName: 'from-option' }).getDestinationName(), 'from-option');
  delete process.env.CPI_DESTINATION_NAME;
});

test('a missing destination fails with an error that names it', async () => {
  const deployer = new CpiDeployer({ destinationName: 'does-not-exist' });
  await assert.rejects(deployer.listArtifacts(), /does-not-exist/);
});

test('package retrieval goes through the destination with a relative URL', async () => {
  const deployer = new CpiDeployer();
  const { csrfToken } = await deployer._getCsrfTokenAndCookie();
  assert.equal(csrfToken, 'CSRF-1');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'GET');
  assert.equal(requests[0].url, '/api/v1/IntegrationPackages');
  assert.equal(requests[0].headers['x-csrf-token'], 'Fetch');
});

test('CSRF cookies are sent back as name=value pairs on write requests', async () => {
  const deployer = new CpiDeployer();
  await deployer.createOrUpdateArtifact({ id: 'Flow1', name: 'Flow 1', packageId: 'pkg', zipBase64: 'UEs=' });

  const post = requests.find((r) => r.method === 'POST');
  assert.equal(post.url, '/api/v1/IntegrationDesigntimeArtifacts');
  assert.equal(post.headers['x-csrf-token'], 'CSRF-1');
  assert.equal(post.headers.cookie, 'JSESSIONID=sess1; sap-XSRF=x9');
  assert.equal(post.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(post.body), {
    Name: 'Flow 1', Id: 'Flow1', PackageId: 'pkg', ArtifactContent: 'UEs='
  });
});

test('upload falls back to PUT when the artifact already exists (409)', async () => {
  nextPostStatus = 409;
  const deployer = new CpiDeployer();
  const result = await deployer.createOrUpdateArtifact({ id: 'Flow1', name: 'Flow 1', packageId: 'pkg', zipBase64: 'UEs=' });

  assert.deepEqual(result, { created: false, updated: true });
  const put = requests.find((r) => r.method === 'PUT');
  assert.equal(put.url, "/api/v1/IntegrationDesigntimeArtifacts(Id='Flow1',Version='active')");
  assert.equal(put.headers['x-csrf-token'], 'CSRF-1');
});

test('deploy request is a POST with the artifact id and version, and returns the tenant response', async () => {
  const deployer = new CpiDeployer();
  const data = await deployer.deployArtifact('Flow1');

  assert.deepEqual(data, { d: { DeployedTask: 'task-1' } });
  const post = requests.find((r) => r.url.startsWith('/api/v1/DeployIntegrationDesigntimeArtifact'));
  assert.equal(post.method, 'POST');
  assert.equal(post.headers['x-csrf-token'], 'CSRF-1');
  const query = new URL(post.url, base).searchParams;
  assert.equal(query.get('Id'), "'Flow1'");
  assert.equal(query.get('Version'), "'active'");
});

test('status polling returns STARTED from the runtime artifact endpoint', async () => {
  const deployer = new CpiDeployer();
  const result = await deployer.pollDeploymentStatus('Flow1', { timeoutMs: 5000, intervalMs: 10 });

  assert.equal(result.status, 'STARTED');
  const get = requests.find((r) => r.url.startsWith('/api/v1/IntegrationRuntimeArtifacts'));
  assert.equal(get.url, "/api/v1/IntegrationRuntimeArtifacts('Flow1')");
});

test('no Authorization header is set by the deployer itself; the SDK owns authentication', async () => {
  const deployer = new CpiDeployer();
  await deployer.listArtifacts();
  assert.equal(requests.at(-1).headers.authorization, undefined);
});

test('error detail resolves null for an empty tenant response', async () => {
  const deployer = new CpiDeployer();
  assert.equal(await deployer.getArtifactError('Flow1'), null);
});
