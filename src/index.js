'use strict';

const { CpiDeployer } = require('./CpiDeployer');
const { resolveDestinationName, DEFAULT_DESTINATION_NAME } = require('./credentials');

module.exports = { CpiDeployer, resolveDestinationName, DEFAULT_DESTINATION_NAME };
