/** DTO tool row from GET /opc/desktop/coworkers */
export type CoworkerToolItem = {
  logicalMcp?: string;
  toolId?: string;
  toolName?: string;
};

/** DTO from GET /opc/desktop/coworkers */
export type CoworkerRemoteDto = {
  coworkerId?: number;
  personaKey: string;
  name: string;
  tagline?: string;
  description?: string;
  icon?: string;
  groupKey?: string;
  version?: string;
  packageSha256?: string;
  packageSize?: number;
  hasPackage?: boolean;
  visibility?: string;
  accessible?: boolean;
  sortOrder?: number;
  tools?: CoworkerToolItem[];
};

/** Package payload from GET /opc/desktop/coworkers/{personaKey}/package */
export type CoworkerPackageDto = {
  personaKey?: string;
  packageSha256?: string;
  packageZipBase64?: string;
};

/** DTO from GET /opc/desktop/mcp-access (login required) */
export type OpcMcpAllowTool = {
  coworkerId?: number;
  coworkerKey?: string;
  mcpName?: string;
  toolName?: string;
};

export type OpcMcpAccessDto = {
  proxyUrl?: string;
  virtualServerId?: string;
  allowTools?: OpcMcpAllowTool[];
};