'use strict';

/**
 * Resolve the SAP BTP destination that points at the SAP Integration Suite
 * (CPI) tenant.
 *
 * The destination (in the SAP BTP Destination Service) holds the tenant URL and
 * the OAuth2 client-credentials configuration. This module only picks the
 * destination *name*; the SAP Cloud SDK resolves the destination and handles
 * the authentication, so no CPI client ID, secret or token URL is needed here.
 *
 * Resolution order:
 *   1. `destinationName` option.
 *   2. CPI_DESTINATION_NAME environment variable.
 *   3. DEFAULT_DESTINATION_NAME ('bpa-integration').
 */

const DEFAULT_DESTINATION_NAME = 'bpa-integration';

/**
 * @param {object} [options]
 * @param {string} [options.destinationName] Destination name to use.
 * @returns {string} The destination name.
 */
function resolveDestinationName(options = {}) {
  const fromOption = typeof options.destinationName === 'string' ? options.destinationName.trim() : '';
  const fromEnv = (process.env.CPI_DESTINATION_NAME || '').trim();
  return fromOption || fromEnv || DEFAULT_DESTINATION_NAME;
}

module.exports = { resolveDestinationName, DEFAULT_DESTINATION_NAME };
