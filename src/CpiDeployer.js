'use strict';

const sdk = require('@sap-cloud-sdk/http-client');
const { resolveDestinationName } = require('./credentials');

/**
 * CpiDeployer
 *
 * Framework-agnostic client for creating/updating and deploying SAP
 * Integration Suite (CPI) Integration Designtime Artifacts via the
 * Integration Runtime (`it-rt`) OData API, and polling deployment status.
 *
 * Every request goes through a SAP BTP destination (default name
 * 'bpa-integration'). The SAP Cloud SDK resolves the destination and performs
 * the OAuth2 authentication, so this class never sees a client secret or token.
 *
 * Usable from any Node.js application - CAP, Express, a CLI, a script, etc.
 *
 * @example
 *   const { CpiDeployer } = require('@david10ten/deployer');
 *
 *   const deployer = new CpiDeployer({ destinationName: 'bpa-integration' });
 *
 *   const result = await deployer.deployZip({
 *     id: 'MyFlow',
 *     name: 'My Flow',
 *     packageId: 'MyPackage',
 *     zipBase64: fs.readFileSync('./MyFlow.zip').toString('base64')
 *   });
 */

// Only name=value pairs are sent back as a Cookie header; Set-Cookie attributes
// (Path, HttpOnly, ...) are dropped.
function cookieHeader(setCookie) {
  return [].concat(setCookie || [])
    .map((line) => String(line).split(';')[0].trim())
    .filter(Boolean)
    .join('; ') || undefined;
}

class CpiDeployer {
  /**
   * @param {object} [options]
   * @param {string} [options.destinationName='bpa-integration'] Name of the BTP destination for the CPI tenant.
   *   Falls back to the CPI_DESTINATION_NAME environment variable, then to 'bpa-integration'.
   */
  constructor(options = {}) {
    this._options = options;
  }

  /** Name of the BTP destination used for every CPI request. */
  getDestinationName() {
    return resolveDestinationName(this._options);
  }

  /**
   * Send one request to the CPI tenant through the destination. `config.url`
   * is relative to the destination URL (e.g. '/api/v1/IntegrationPackages').
   */
  async _request(config) {
    const destinationName = this.getDestinationName();
    try {
      return await sdk.executeHttpRequest({ destinationName }, config);
    } catch (err) {
      // HTTP errors keep their `response` (status, data) for callers to inspect.
      // Anything else (destination not found, token could not be fetched,
      // network failure) is re-raised with the destination name in the message.
      if (err.response) throw err;
      throw Object.assign(
        new Error(`CPI destination "${destinationName}" could not be used: ${err.message}`),
        { cause: err }
      );
    }
  }

  async _getCsrfTokenAndCookie() {
    const response = await this._request({
      method: 'GET',
      url: '/api/v1/IntegrationPackages',
      headers: {
        'X-CSRF-Token': 'Fetch'
      }
    });

    return {
      csrfToken: response.headers['x-csrf-token'],
      cookie: cookieHeader(response.headers['set-cookie'])
    };
  }

  /**
   * Create a new Integration Designtime Artifact, or update it if one with the
   * same id already exists.
   *
   * @param {object} params
   * @param {string} params.id Artifact (technical) ID.
   * @param {string} params.name Artifact display name.
   * @param {string} params.packageId Integration package ID the artifact belongs to.
   * @param {string} params.zipBase64 Base64-encoded iFlow ZIP content.
   */
  async createOrUpdateArtifact({ id, name, packageId, zipBase64 }) {
    if (!id || !name || !packageId || !zipBase64) {
      throw new Error('createOrUpdateArtifact requires id, name, packageId and zipBase64.');
    }

    const { csrfToken, cookie } = await this._getCsrfTokenAndCookie();

    const headers = {
      'X-CSRF-Token': csrfToken,
      Cookie: cookie,
      'Content-Type': 'application/json'
    };

    const body = { Name: name, Id: id, PackageId: packageId, ArtifactContent: zipBase64 };

    try {
      await this._request({
        method: 'POST',
        url: '/api/v1/IntegrationDesigntimeArtifacts',
        data: body,
        headers
      });
      return { created: true };
    } catch (err) {
      const status = err.response && err.response.status;
      const message =
        err.response && err.response.data && err.response.data.error && err.response.data.error.message;
      const messageText = typeof message === 'string' ? message : message && message.value;
      // Some tenants report a duplicate artifact ID as 409, others as 500 with an
      // "already exists" message instead - treat both as "needs update, not create".
      const alreadyExists =
        status === 409 || (typeof messageText === 'string' && /already exists/i.test(messageText));

      if (alreadyExists) {
        await this._request({
          method: 'PUT',
          url: `/api/v1/IntegrationDesigntimeArtifacts(Id='${id}',Version='active')`,
          data: body,
          headers
        });
        return { created: false, updated: true };
      }
      throw err;
    }
  }

  /**
   * Trigger deployment of a previously created/updated designtime artifact.
   *
   * @param {string} id Artifact ID.
   * @param {string} [version='active'] Artifact version.
   * @returns {Promise<string>} The deployment task ID reported by the tenant.
   */
  async deployArtifact(id, version = 'active') {
    if (!id) throw new Error('deployArtifact requires an artifact id.');

    const { csrfToken, cookie } = await this._getCsrfTokenAndCookie();

    const url = `/api/v1/DeployIntegrationDesigntimeArtifact?Id='${id}'&Version='${version}'`;

    const response = await this._request({
      method: 'POST',
      url,
      data: {},
      headers: {
        'X-CSRF-Token': csrfToken,
        Cookie: cookie
      }
    });

    return response.data;
  }

  /**
   * Poll the runtime status of a deployed artifact until it reaches a
   * terminal state (STARTED / ERROR) or the timeout elapses.
   *
   * @param {string} id Artifact ID.
   * @param {object} [options]
   * @param {number} [options.timeoutMs=60000]
   * @param {number} [options.intervalMs=3000]
   */
  async pollDeploymentStatus(id, { timeoutMs = 60_000, intervalMs = 3000 } = {}) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const response = await this._request({
        method: 'GET',
        url: `/api/v1/IntegrationRuntimeArtifacts('${id}')`
      });

      const status = response.data.d ? response.data.d.Status : response.data.Status;
      if (status === 'STARTED' || status === 'ERROR') {
        return { status, raw: response.data };
      }

      await new Promise((r) => setTimeout(r, intervalMs));
    }

    return { status: 'TIMEOUT' };
  }

  /**
   * List runtime artifacts, optionally filtered by status.
   *
   * @param {object} [params]
   * @param {string} [params.status] e.g. 'ERROR', 'STARTED'. Omit to list every artifact.
   * @returns {Promise<Array<object>>} Artifact objects (`Id`, `Name`, `Status`, `DeployedBy`, `DeployedOn`, ...).
   */
  async listArtifacts({ status } = {}) {
    let url = '/api/v1/IntegrationRuntimeArtifacts';
    if (status) {
      url += `?$filter=${encodeURIComponent(`Status eq '${status}'`)}`;
    }

    const response = await this._request({
      method: 'GET',
      url,
      headers: { Accept: 'application/json' }
    });

    const body = response.data;
    if (Array.isArray(body.value)) return body.value; // OData v4 shape
    if (body.d && Array.isArray(body.d.results)) return body.d.results; // OData v2 shape
    return [];
  }

  /**
   * Get the structured deployment-error detail for one artifact.
   *
   * Some tenants return an empty body here even when the artifact is
   * genuinely in ERROR status - in that case this resolves `null`, and
   * callers should fall back to `MessageProcessingLogs` instead.
   *
   * @param {string} id Artifact ID.
   * @returns {Promise<object|null>} Parsed error detail, or `null` if the tenant returned an empty response.
   */
  async getArtifactError(id) {
    if (!id) throw new Error('getArtifactError requires an artifact id.');

    const response = await this._request({
      method: 'GET',
      url: `/api/v1/IntegrationRuntimeArtifacts('${encodeURIComponent(id)}')/ErrorInformation/$value`,
      headers: { Accept: 'application/json' }
    });

    const body = response.data;
    if (!body || (typeof body === 'string' && body.trim() === '')) return null;
    return body;
  }

  /**
   * Convenience end-to-end flow: create/update the artifact from a ZIP,
   * deploy it, then poll until it reaches a terminal runtime status.
   *
   * @param {object} params
   * @param {string} params.id
   * @param {string} params.name
   * @param {string} params.packageId
   * @param {string} params.zipBase64
   * @param {object} [pollOptions] Forwarded to `pollDeploymentStatus`.
   */
  async deployZip({ id, name, packageId, zipBase64 }, pollOptions) {
    await this.createOrUpdateArtifact({ id, name, packageId, zipBase64 });
    await this.deployArtifact(id);
    return this.pollDeploymentStatus(id, pollOptions);
  }
}

module.exports = { CpiDeployer };
