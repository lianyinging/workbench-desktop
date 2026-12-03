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
  /** Illustration avatar: URL or data:image/...;base64,... */
  avatar?: string;
  groupKey?: string;
  categoryId?: number;
  categoryName?: string;
  version?: string;
  packageSha256?: string;
  packageSize?: number;
  hasPackage?: boolean;
  visibility?: string;
  accessible?: boolean;
  sortOrder?: number;
  tools?: CoworkerToolItem[];
  /** solo | lead | worker */
  teamRole?: string;
  /** Admin-configured sample tasks for empty-session / detail prompts (max 5). */
  sampleTasks?: string[];
};

/** DTO from GET /opc/desktop/coworker-categories */
export type CoworkerCategoryDto = {
  categoryId: number;
  categoryName: string;
  sortOrder?: number;
  status?: string;
};

/** DTO from GET /opc/desktop/coworker-carousels */
export type CoworkerCarouselItemDto = {
  itemId?: number;
  carouselId?: number;
  coworkerId?: number;
  personaKey: string;
  displayName?: string;
  sortOrder?: number;
  accessible?: boolean;
};

export type CoworkerCarouselDto = {
  carouselId: number;
  title: string;
  coverUrl?: string;
  themeColor?: string;
  sortOrder?: number;
  status?: string;
  items?: CoworkerCarouselItemDto[];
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