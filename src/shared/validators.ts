import { z } from 'zod';
import { SUPPORTED_LOCALES } from './locales.js';

export const localeSchema = z.enum(SUPPORTED_LOCALES);

export const updateMeSchema = z.object({
  locale: localeSchema.nullable(),
});

export const usernameSchema = z
  .string()
  .trim()
  .min(2, 'validation.usernameMin')
  .max(100, 'validation.usernameMax')
  .regex(/^[a-zA-Z0-9._@+-]+$/, 'validation.usernameFormat');

export const passwordSchema = z
  .string()
  .min(8, 'validation.passwordMin')
  .max(128, 'validation.passwordMax');

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'validation.usernameRequired'),
  password: z.string().min(1, 'validation.passwordRequired'),
});

export const setupAdminSchema = z.object({
  username: usernameSchema,
  displayName: z
    .string()
    .trim()
    .min(1, 'validation.adminDisplayNameRequired')
    .max(60, 'validation.displayNameMax'),
  password: passwordSchema,
  locale: localeSchema.nullable().optional(),
  welcomeLocale: localeSchema.optional(),
});

export const verify2faSchema = z.object({
  challengeToken: z.string().min(10, 'validation.challengeTokenInvalid'),
  code: z.string().trim().min(6, 'validation.codeRequired').max(20, 'validation.codeFormat'),
  isRecoveryCode: z.boolean().optional().default(false),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'validation.currentPasswordRequired'),
  newPassword: passwordSchema,
});

export const totpConfirmSchema = z.object({
  setupToken: z.string().min(10, 'validation.setupTokenInvalid'),
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'validation.totpCodeSixDigits'),
});

export const totpDisableSchema = z
  .object({
    currentPassword: z.string().min(1).optional(),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'validation.totpCodeSixDigits')
      .optional(),
  })
  .refine((v) => Boolean(v.currentPassword || v.totpCode), {
    message: 'validation.disable2faRequirement',
  });

export const adminCreateUserSchema = z.object({
  username: usernameSchema,
  displayName: z
    .string()
    .trim()
    .min(1, 'validation.displayNameRequired')
    .max(60, 'validation.displayNameMax'),
  role: z.enum(['admin', 'user']).default('user'),
  locale: localeSchema.nullable().optional(),
});

export const adminUpdateStatusSchema = z.object({
  status: z.enum(['active', 'disabled']),
});

export const adminImportOverwriteFieldsSchema = z.object({
  totpCode: z
    .string()
    .trim()
    .min(6, 'validation.totpOrRecoveryRequired')
    .max(24, 'validation.codeFormat'),
  isRecoveryCode: z.boolean().optional().default(false),
  newAdminUsername: usernameSchema,
  newAdminDisplayName: z
    .string()
    .trim()
    .min(1, 'validation.newAdminDisplayNameRequired')
    .max(60, 'validation.displayNameMax'),
  newAdminPassword: passwordSchema,
});

export const auditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  action: z.string().trim().optional(),
});

// Phase 2: Notebooks, Sections & Pages
const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'validation.colorHex');

export const createNotebookSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'validation.notebookNameRequired')
    .max(80, 'validation.notebookNameMax'),
  icon: z.string().trim().min(1).max(16).optional(),
  color: hexColorSchema.optional(),
  createDefaultSection: z.boolean().optional().default(true),
  defaultSectionName: z.string().trim().min(1).max(80).optional(),
});

export const updateNotebookSchema = z.object({
  name: z.string().trim().min(1, 'validation.notebookNameEmpty').max(80, 'validation.notebookNameMax').optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  color: hexColorSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
});

export const reorderIdsSchema = z.object({
  orderedIds: z.array(z.string().min(1)).min(1),
});

export const createSectionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'validation.sectionNameRequired')
    .max(80, 'validation.sectionNameMax'),
  color: hexColorSchema.optional(),
});

export const updateSectionSchema = z.object({
  name: z.string().trim().min(1, 'validation.sectionNameEmpty').max(80, 'validation.sectionNameMax').optional(),
  color: hexColorSchema.optional(),
  sortOrder: z.number().int().min(0).optional(),
  notebookId: z.string().min(1).optional(),
});

/**
 * 页面正文上限（按 UTF-8 字节，contentJson + contentText 合计）。
 * Cloudflare DO SQLite 单行上限 8 MB，预留 2 MB 给标题与其余列；Node 与 DO 两端保持一致。
 */
export const MAX_PAGE_CONTENT_BYTES = 6 * 1024 * 1024;
/** 搜索词最大长度（字符），超出部分截断。 */
export const MAX_SEARCH_QUERY_LENGTH = 200;

export function utf8ByteLength(value: string): number {
  // 不分配缓冲区地计算 UTF-8 字节数（前端每次保存可能校验数 MB 文本）
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

function checkPageContentSize(
  value: { contentJson?: string; contentText?: string },
  ctx: z.RefinementCtx,
): void {
  const total = utf8ByteLength(value.contentJson ?? '') + utf8ByteLength(value.contentText ?? '');
  if (total > MAX_PAGE_CONTENT_BYTES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contentJson'],
      message: 'validation.pageTooLarge',
      params: {
        actualMb: (total / 1024 / 1024).toFixed(1),
        maxMb: 6,
      },
    });
  }
}

export interface ValidationIssueDetail {
  path: string;
  key: string;
  params?: Record<string, string | number>;
}

export function extractZodValidationIssues(error: z.ZodError): ValidationIssueDetail[] {
  return error.issues.map((issue) => {
    const key = issue.message.startsWith('validation.') ? issue.message : 'validation.generic';
    const rawParams = (issue as { params?: Record<string, unknown> }).params;
    const params: Record<string, string | number> = {};
    if (rawParams && typeof rawParams === 'object') {
      for (const [k, v] of Object.entries(rawParams)) {
        if (typeof v === 'string' || typeof v === 'number') {
          params[k] = v;
        }
      }
    }
    return {
      path: issue.path.join('.'),
      key,
      ...(Object.keys(params).length > 0 ? { params } : {}),
    };
  });
}

export function validationErrorDetails(error: z.ZodError): { issues: ValidationIssueDetail[] } {
  return { issues: extractZodValidationIssues(error) };
}

export function validationErrorMessage(error: z.ZodError, fallback: string): string {
  const first = error.issues[0];
  if (first?.message === 'validation.pageTooLarge') {
    const rawParams = (first as { params?: { actualMb?: string; maxMb?: number } }).params;
    const maxMb = rawParams?.maxMb ?? 6;
    const actualMb = rawParams?.actualMb;
    return actualMb
      ? `Page content (~${actualMb} MB) exceeds the ${maxMb} MB limit`
      : `Page content exceeds the ${maxMb} MB limit`;
  }
  return fallback;
}

export const createPageSchema = z.object({
  title: z.string().max(200).optional().default(''),
  parentPageId: z.string().min(1).nullable().optional().default(null),
  contentJson: z.string().optional(),
  contentText: z.string().optional(),
}).superRefine(checkPageContentSize);

export const updatePageSchema = z.object({
  title: z.string().max(200).optional(),
  contentJson: z.string().optional(),
  contentText: z.string().optional(),
  isPinned: z.boolean().optional(),
  isDeleted: z.boolean().optional(),
  sectionId: z.string().min(1).optional(),
  parentPageId: z.string().min(1).nullable().optional(),
  sortOrder: z.number().int().min(0).optional(),
  expectedUpdatedAt: z.number().int().positive().optional(),
}).superRefine(checkPageContentSize);

export const movePageSchema = z.object({
  sectionId: z.string().min(1).optional(),
  parentPageId: z.string().min(1).nullable(),
  beforeId: z.string().min(1).optional(),
  afterId: z.string().min(1).optional(),
});

export const MAX_SHARE_EXPIRY_MS = 10 * 365 * 24 * 60 * 60 * 1000;

function validateShareSettings(
  value: {
    passwordMode?: 'keep' | 'set' | 'clear';
    password?: string;
    expiresAt?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.password !== undefined && value.passwordMode !== 'set') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['passwordMode'],
      message: 'validation.sharePasswordModeMismatch',
    });
  }
  if (value.passwordMode === 'set' && (!value.password || value.password.length < 4)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['password'],
      message: 'validation.sharePasswordMin',
    });
  }
  if (value.expiresAt !== undefined && value.expiresAt !== null) {
    const now = Date.now();
    if (value.expiresAt <= now) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'validation.shareExpiresInPast',
      });
    } else if (value.expiresAt > now + MAX_SHARE_EXPIRY_MS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'validation.shareExpiresTooFar',
      });
    }
  }
}

export const upsertPageShareSchema = z
  .object({
    passwordMode: z.enum(['keep', 'set', 'clear']).optional().default('keep'),
    password: z
      .string()
      .min(4, 'validation.sharePasswordMin')
      .max(64, 'validation.sharePasswordMax')
      .optional(),
    allowAttachments: z.boolean().optional().default(false),
    expiresAt: z.number().int().positive().nullable().optional(),
    expectedShareId: z.string().min(1).nullable(),
    expectedUpdatedAt: z.number().int().positive().nullable(),
  })
  .superRefine((value, ctx) => {
    if ((value.expectedShareId === null) !== (value.expectedUpdatedAt === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expectedShareId'],
        message: 'validation.sharePreconditionMismatch',
      });
    }
    validateShareSettings(value, ctx);
  });

export const regeneratePageShareSchema = z
  .object({
    passwordMode: z.enum(['keep', 'set', 'clear']).optional(),
    password: z
      .string()
      .min(4, 'validation.sharePasswordMin')
      .max(64, 'validation.sharePasswordMax')
      .optional(),
    allowAttachments: z.boolean().optional(),
    expiresAt: z.number().int().positive().nullable().optional(),
    expectedShareId: z.string().min(1),
    expectedUpdatedAt: z.number().int().positive(),
  })
  .superRefine((value, ctx) => {
    validateShareSettings(value, ctx);
  });

export const revokePageShareSchema = z.object({
  expectedShareId: z.string().min(1),
  expectedUpdatedAt: z.number().int().positive(),
});

export const openPublicShareSchema = z.object({
  token: z.string().min(1, 'validation.shareTokenInvalid').max(256, 'validation.shareTokenInvalid'),
});

export const unlockPublicShareSchema = z.object({
  token: z.string().min(1, 'validation.shareTokenInvalid').max(256, 'validation.shareTokenInvalid'),
  password: z
    .string()
    .min(1, 'validation.sharePasswordRequired')
    .max(64, 'validation.sharePasswordMax'),
});
