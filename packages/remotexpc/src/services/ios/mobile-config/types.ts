/**
 * Profile manifest information
 */
export interface ProfileManifest {
  Description: string;
  IsActive: boolean;
}

/**
 * Profile metadata information
 */
export interface ProfileMetadata {
  PayloadDescription: string;
  PayloadDisplayName: string;
  PayloadOrganization: string;
  PayloadRemovalDisallowed: boolean;
  PayloadUUID: string;
  PayloadVersion: number;
}

/**
 * Profile list
 */
export interface ProfileList {
  OrderedIdentifiers: string[];
  ProfileManifest: Record<string, ProfileManifest>;
  ProfileMetadata: Record<string, ProfileMetadata>;
  Status: 'Acknowledged';
}
