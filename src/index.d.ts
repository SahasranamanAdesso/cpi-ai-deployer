export interface CpiDeployerOptions {
  /** Name of the SAP BTP destination for the CPI tenant. Default: 'bpa-integration' (or CPI_DESTINATION_NAME). */
  destinationName?: string;
}

export interface ArtifactParams {
  id: string;
  name: string;
  packageId: string;
  /** Base64-encoded iFlow ZIP content. */
  zipBase64: string;
}

export interface CreateOrUpdateResult {
  created?: boolean;
  updated?: boolean;
}

export interface PollOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export interface DeploymentStatusResult {
  status: 'STARTED' | 'ERROR' | 'TIMEOUT';
  raw?: unknown;
}

export interface RuntimeArtifact {
  Id: string;
  Version?: string;
  Name: string;
  Type?: string;
  DeployedBy?: string;
  DeployedOn?: string;
  Status: string;
  [key: string]: unknown;
}

export interface ListArtifactsOptions {
  /** e.g. 'ERROR', 'STARTED'. Omit to list every artifact. */
  status?: string;
}

export class CpiDeployer {
  constructor(options?: CpiDeployerOptions);
  getDestinationName(): string;
  createOrUpdateArtifact(params: ArtifactParams): Promise<CreateOrUpdateResult>;
  deployArtifact(id: string, version?: string): Promise<unknown>;
  pollDeploymentStatus(id: string, options?: PollOptions): Promise<DeploymentStatusResult>;
  listArtifacts(options?: ListArtifactsOptions): Promise<RuntimeArtifact[]>;
  getArtifactError(id: string): Promise<unknown | null>;
  deployZip(params: ArtifactParams, pollOptions?: PollOptions): Promise<DeploymentStatusResult>;
}

export const DEFAULT_DESTINATION_NAME: string;

export function resolveDestinationName(options?: CpiDeployerOptions): string;
