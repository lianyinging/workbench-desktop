export type SkillRemoteDto = {
  skillId?: number;
  skillKey: string;
  name: string;
  tagline?: string;
  description?: string;
  icon?: string;
  avatar?: string;
  categoryId?: number | null;
  categoryName?: string;
  version?: string;
  packageSha256?: string | null;
  packageSize?: number | null;
  hasPackage?: boolean;
  visibility?: string;
  accessible?: boolean;
  sortOrder?: number;
  status?: string;
};

export type SkillCategoryDto = {
  categoryId: number;
  categoryName: string;
  sortOrder?: number;
  status?: string;
};

export type SkillPackageDto = {
  skillKey?: string;
  packageSha256?: string;
  packageZipBase64?: string;
};

/** DTO from GET /opc/desktop/skill-carousels */
export type SkillCarouselItemDto = {
  itemId?: number;
  carouselId?: number;
  skillId?: number;
  skillKey: string;
  displayName?: string;
  sortOrder?: number;
  accessible?: boolean;
};

export type SkillCarouselDto = {
  carouselId: number;
  title: string;
  coverUrl?: string;
  themeColor?: string;
  sortOrder?: number;
  status?: string;
  items?: SkillCarouselItemDto[];
};
