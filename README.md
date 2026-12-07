# CPI Deployer Package for CPI AI Compiler

Deploy SAP Integration Suite (CPI) iFlow artifacts via the Integration Runtime
(`it-rt`) OData API, from **any** Node.js application. No dependency on CAP,
Cloud Foundry, or any particular framework - just Node + the SAP Cloud SDK.

Source: [github.com/SahasranamanAdesso/cpi-ai-deployer](https://github.com/SahasranamanAdesso/cpi-ai-deployer).
Published to **GitHub Packages** as `@david10ten/deployer`.

- [Install](#install)
- [Quickstart](#quickstart)
- [Configuring the CPI destination](#configuring-the-cpi-destination)
- [Credential resolution](#credential-resolution)
- [API reference](#api-reference)
- [Error handling](#error-handling)
- [Using it from a CAP service](#using-it-from-a-cap-service)
- [Using it from a plain Express/Node app](#using-it-from-a-plain-expressnode-app)
- [Using it from a CLI script](#using-it-from-a-cli-script)
- [Sample app](#sample-app)
- [Troubleshooting](#troubleshooting)
- [Publishing (maintainers)](#publishing-maintainers)

## Install

This package is published to GitHub's npm registry, not npmjs.com. Any
project that wants to `npm install` it needs to (1) tell npm to resolve the
`@david10ten` scope from `npm.pkg.github.com`, and (2) authenticate with a
GitHub token that has at least `read:packages`.

1. Create a GitHub Personal Access Token (classic) with the `read:packages`
   scope (Settings -> Developer settings -> Personal access tokens).

2. Add to the consuming project's `.npmrc` (project root, or `~/.npmrc` for a
   machine-wide setting):

   ```
   @david10ten:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
   ```

3. Export the token in your shell (never commit it):

   ```bash
   export GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxx
   ```

4. Install:

   ```bash
   npm install @david10ten/deployer
   ```

## Quickstart

```js
const { CpiDeployer } = require('@david10ten/deployer');
const fs = require('fs');

const deployer = new CpiDeployer({ destinationName: 'bpa-integration' });

async function main() {
  const result = await deployer.deployZip({
    id: 'MyFlow',
    name: 'My Flow',
    packageId: 'MyPackage',
    zipBase64: fs.readFileSync('./MyFlow.zip').toString('base64')
  });

  console.log(result.status); // 'STARTED' | 'ERROR' | 'TIMEOUT'
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
```

That's it - one class, one call, no CAP/CF/UI5 required.

## Configuring the CPI destination

All CPI requests go through an **SAP BTP destination**. The destination holds
the tenant URL and the OAuth2 client credentials; this package never receives
a client ID, client secret or token URL. The SAP Cloud SDK
(`@sap-cloud-sdk/http-client`) resolves the destination and attaches the token.

- **Destination name:** `new CpiDeployer({ destinationName })`. If omitted, the
  `CPI_DESTINATION_NAME` environment variable is used, then the default
  `bpa-integration`.
- **Destination:** create it in the BTP cockpit (Connectivity > Destinations) with
  type `HTTP`, the CPI tenant URL as `URL`, and authentication
  `OAuth2ClientCredentials` using the client ID, client secret and token URL of a
  *Process Integration Runtime* service key (plan `api`).
- **Cloud Foundry:** bind a Destination service instance to the app. The SDK
  reads it from `VCAP_SERVICES`.
- **Local development:** bind a Destination service instance to the local
  process and start the app with that binding, for example with CAP:

  ```bash
  cds bind destinations -2 cpi-dest-service --kind destination
  cds bind --exec -- cds watch
  ```

  Without a binding, the SDK can also read destinations from the `destinations`
  environment variable (JSON array). That path does not perform OAuth2 token
  exchange for `OAuth2ClientCredentials` destinations, so use a binding for
  real tenant calls.

Request paths are relative to the destination URL (for example
`/api/v1/IntegrationPackages`), so the tenant URL only lives in the destination.

## API reference

### `new CpiDeployer(options?)`

| Option | Type | Default | Description |
|---|---|---|---|
| `destinationName` | `string` | `CPI_DESTINATION_NAME` or `'bpa-integration'` | Name of the SAP BTP destination for the CPI tenant. |

### `deployer.getDestinationName()`

Returns the destination name the deployer uses for every CPI call.

### `deployer.createOrUpdateArtifact({ id, name, packageId, zipBase64 })`

Creates a new Integration Designtime Artifact, or updates it in place if an
artifact with that `id` already exists (handles both the 409 and the
500-with-"already exists" shapes some tenants return).

```js
const result = await deployer.createOrUpdateArtifact({
  id: 'MyFlow',
  name: 'My Flow',
  packageId: 'MyPackage',
  zipBase64: fs.readFileSync('./MyFlow.zip').toString('base64')
});
// => { created: true }  or  { created: false, updated: true }
```

### `deployer.deployArtifact(id, version = 'active')`

Triggers deployment of an artifact that already exists as a designtime
artifact (i.e. call `createOrUpdateArtifact` first, or use `deployZip` to do
both).

```js
const taskId = await deployer.deployArtifact('MyFlow');
```

### `deployer.pollDeploymentStatus(id, options?)`

Polls the runtime status of a deployed artifact until it's `STARTED`,
`ERROR`, or the timeout elapses.

| Option | Type | Default |
|---|---|---|
| `timeoutMs` | `number` | `60000` |
| `intervalMs` | `number` | `3000` |

```js
const { status, raw } = await deployer.pollDeploymentStatus('MyFlow', {
  timeoutMs: 120_000,
  intervalMs: 5000
});
// status: 'STARTED' | 'ERROR' | 'TIMEOUT'
```

### `deployer.listArtifacts(options?)`

Lists runtime artifacts, optionally filtered by status. Answers "which flows
are broken right now?" when called with `status: 'ERROR'`.

| Option | Type | Default | Description |
|---|---|---|---|
| `status` | `string` | - | e.g. `'ERROR'`, `'STARTED'`. Omit to list every artifact. |

```js
const errored = await deployer.listArtifacts({ status: 'ERROR' });
// => [{ Id: 'MyFlow', Name: 'MyFlow', Status: 'ERROR', DeployedBy: '...', DeployedOn: '...' }, ...]
```

### `deployer.getArtifactError(id)`

Gets the structured deployment-error detail for one artifact. Answers "why is
*this* flow broken?"

```js
const detail = await deployer.getArtifactError('MyFlow');
// => { message: { subsystemName, subsytemPartName, messageId, messageText }, parameter: [...] }
```

Some tenants return an empty body here even when the artifact is genuinely in
`ERROR` status - in that case this resolves `null`. Fall back to the
tenant's `MessageProcessingLogs` API for message-level errors instead:

```js
if ((await deployer.getArtifactError(id)) === null) {
  // GET <destination URL>/api/v1/MessageProcessingLogs?$filter=Status eq 'FAILED' and IntegrationFlowName eq '{name}'&$orderby=LogEnd desc&$top=1
  // then GET <destination URL>/api/v1/MessageProcessingLogs('{MessageGuid}')/ErrorInformation/$value
}
```

Typical usage: call `listArtifacts({ status: 'ERROR' })` first, then loop
over the results calling `getArtifactError(artifact.Id)` for each one - this
reproduces what the Integration Suite Monitor UI shows when filtered to
`status=ERROR` and you click into one artifact, but programmatically.

### `deployer.deployZip({ id, name, packageId, zipBase64 }, pollOptions?)`

The convenience method most callers want: runs `createOrUpdateArtifact` ->
`deployArtifact` -> `pollDeploymentStatus` in sequence and returns the final
status.

```js
const result = await deployer.deployZip(
  { id: 'MyFlow', name: 'My Flow', packageId: 'MyPackage', zipBase64 },
  { timeoutMs: 90_000 }
);
```

TypeScript types for all of the above are included (`src/index.d.ts`), so
autocomplete works out of the box in TS or JS-with-JSDoc setups.

## Error handling

- Destination missing or not usable (not found, OAuth token not fetched) ->
  the call rejects with a message that names the destination.
- A failed HTTP call (bad token, artifact not found, tenant error, etc.)
  rejects with the SAP Cloud SDK error - inspect `err.response.status`
  and `err.response.data` for the CPI tenant's error body.
- `pollDeploymentStatus` / `deployZip` never throw on a bad *deployment*
  outcome - they resolve with `{ status: 'ERROR' }` or `{ status: 'TIMEOUT' }`
  instead, so check `result.status` after every call:

```js
const result = await deployer.deployZip({ id, name, packageId, zipBase64 });

if (result.status === 'ERROR') {
  // deployment reached the tenant but failed at runtime - inspect result.raw
} else if (result.status === 'TIMEOUT') {
  // deployment was triggered but didn't reach a terminal state in time -
  // check Integration Suite monitoring manually
} else {
  // result.status === 'STARTED'
}
```

## Using it from a CAP service

```js
const cds = require('@sap/cds');
const { CpiDeployer } = require('@david10ten/deployer');

const deployer = new CpiDeployer();

module.exports = cds.service.impl(async function () {
  this.on('deployIflow', async (req) => {
    const { id, name, packageId, zipBase64 } = req.data;
    const result = await deployer.deployZip({ id, name, packageId, zipBase64 });
    if (result.status === 'ERROR') return req.error(500, `Deployment failed for '${id}'.`);
    if (result.status === 'TIMEOUT') return req.error(504, `Status check timed out for '${id}'.`);
    return { status: result.status };
  });
});
```

## Using it from a plain Express/Node app

```js
const express = require('express');
const { CpiDeployer } = require('@david10ten/deployer');

const app = express();
app.use(express.json({ limit: '20mb' })); // iFlow ZIPs base64-encode into large strings

const deployer = new CpiDeployer({ destinationName: 'bpa-integration' });

app.post('/deploy', async (req, res) => {
  const { id, name, packageId, zipBase64 } = req.body;
  try {
    const result = await deployer.deployZip({ id, name, packageId, zipBase64 });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(3000);
```

## Using it from a CLI script

```js
#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { CpiDeployer } = require('@david10ten/deployer');

const [zipPath, id, name, packageId] = process.argv.slice(2);

const deployer = new CpiDeployer();

deployer
  .deployZip({
    id,
    name,
    packageId,
    zipBase64: fs.readFileSync(path.resolve(zipPath)).toString('base64')
  })
  .then((result) => {
    console.log(`Deployment status: ${result.status}`);
    process.exit(result.status === 'STARTED' ? 0 : 1);
  })
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
```

```bash
node deploy-cli.js ./MyFlow.zip MyFlow "My Flow" MyPackage
```

## Sample app

[`sample_app/`](sample_app) is a full, runnable example: a standalone CAP
(`cds watch`-able) project with a small Fiori UI - pick an iFlow ZIP, deploy
it, watch a status indicator update from `RUNNING` to `STARTED`/`ERROR`, then
check for and inspect any flows currently in `ERROR` status using
`listArtifacts`/`getArtifactError`. It installs `@david10ten/deployer` from
GitHub Packages like any real consumer would, not from local source. See
[sample_app/readme.md](sample_app/readme.md) for setup.

## Troubleshooting

- **`CPI destination "..." could not be used`** - the destination named by
  `destinationName` (default `bpa-integration`) was not found, or the app has
  no Destination service binding. Check the destination name in the BTP cockpit,
  and for local runs check that `cds bind destinations ...` was done.
- **401 from CPI** - the destination's OAuth2 client credentials were rejected
  by the token service. Check the client ID, secret and token URL in the
  destination.
- **403/CSRF errors on create/update/deploy** - the CSRF token fetch
  (`GET /api/v1/IntegrationPackages` with `X-CSRF-Token: Fetch`) failed or its
  cookie was not reused. Check that the destination URL is the tenant API host.
- **`status: 'TIMEOUT'` from `deployZip`** - deployment was triggered but
  didn't reach `STARTED`/`ERROR` within `timeoutMs`. Increase `timeoutMs`,
  or check Integration Suite's monitoring UI for the artifact directly -
  large iFlows can take longer than the 60s default.
- **npm install fails with 404/403** - GitHub Packages install failures are
  almost always either a missing `@david10ten:registry=...` line in
  `.npmrc`, or a token without `read:packages`.

## Publishing (maintainers)

Requires a GitHub PAT with `write:packages` scope, and write/admin access to
the package's registry namespace under the `david10ten` account.

```bash
npm publish --registry=https://npm.pkg.github.com
```

Bump `version` in `package.json` first - GitHub Packages rejects republishing
an existing version.
