import i18n from 'i18next';
import resourcesToBackend from 'i18next-resources-to-backend';
import { initReactI18next } from 'react-i18next';
import {
  DEFAULT_LOCALE,
  isLocale,
  type Locale,
  type LocalePreference,
  matchLocale,
} from '@shared/locales';
import adminZh from '@client/locales/zh-CN/admin.json';
import authZh from '@client/locales/zh-CN/auth.json';
import commonZh from '@client/locales/zh-CN/common.json';
import dataZh from '@client/locales/zh-CN/data.json';
import editorZh from '@client/locales/zh-CN/editor.json';
import errorsZh from '@client/locales/zh-CN/errors.json';
import notificationsZh from '@client/locales/zh-CN/notifications.json';
import searchZh from '@client/locales/zh-CN/search.json';
import securityZh from '@client/locales/zh-CN/security.json';
import settingsZh from '@client/locales/zh-CN/settings.json';
import workspaceZh from '@client/locales/zh-CN/workspace.json';
import { pseudoLocalizeObject } from './pseudo';

export const LOCALE_STORAGE_KEY = 'airnote-locale';
export const PSEUDO_LOCALE = 'en-XA';

export const I18N_NAMESPACES = [
  'common',
  'auth',
  'workspace',
  'editor',
  'search',
  'settings',
  'security',
  'admin',
  'data',
  'notifications',
  'errors',
] as const;

export type I18nNamespace = (typeof I18N_NAMESPACES)[number];

export const zhCNResources = {
  common: commonZh,
  auth: authZh,
  workspace: workspaceZh,
  editor: editorZh,
  search: searchZh,
  settings: settingsZh,
  security: securityZh,
  admin: adminZh,
  data: dataZh,
  notifications: notificationsZh,
  errors: errorsZh,
} as const;

export function getStoredLocale(): Locale | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isLocale(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function setStoredLocale(locale: LocalePreference): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (locale === null) {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // Ignore restricted storage environments
  }
}

export function getBrowserMatchedLocale(): Locale {
  if (typeof navigator === 'undefined') return DEFAULT_LOCALE;
  const langs =
    Array.isArray(navigator.languages) && navigator.languages.length > 0
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
  return matchLocale(langs);
}

/**
 * Resolve effective locale according to Cloud precedence:
 * 1. Authenticated user's saved locale (if non-null)
 * 2. Local device preference in localStorage['airnote-locale']
 * 3. Browser navigator.languages match
 * 4. Fallback to 'en' (handled by matchLocale)
 */
export function resolveEffectiveLocale(userLocale?: Locale | null): Locale {
  if (isLocale(userLocale)) return userLocale;
  const stored = getStoredLocale();
  if (stored) return stored;
  return getBrowserMatchedLocale();
}

export function getActiveLocale(): Locale {
  const current = i18n.resolvedLanguage || i18n.language;
  if (isLocale(current)) return current;
  return DEFAULT_LOCALE;
}

function syncDocumentLang(lng: string): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lng === PSEUDO_LOCALE ? 'en' : lng;
}

const isDev = Boolean(import.meta.env?.DEV);

const enModules = import.meta.glob<Record<string, unknown>>('../locales/en/*.json', {
  import: 'default',
});

async function loadNamespace(language: string, namespace: string): Promise<Record<string, unknown>> {
  if (language === 'zh-CN') {
    return zhCNResources[namespace as I18nNamespace] as unknown as Record<string, unknown>;
  }
  const loader = enModules[`../locales/en/${namespace}.json`];
  if (!loader) {
    throw new Error(`Missing locale bundle: ${language}/${namespace}`);
  }
  const mod = await loader();
  if (language === PSEUDO_LOCALE && isDev) {
    return pseudoLocalizeObject(mod);
  }
  return mod;
}

const initialLng = (() => {
  if (isDev && typeof window !== 'undefined') {
    const raw = window.localStorage?.getItem(LOCALE_STORAGE_KEY);
    if (raw === PSEUDO_LOCALE) return PSEUDO_LOCALE;
  }
  return resolveEffectiveLocale();
})();

export const i18nReady = i18n
  .use(resourcesToBackend((language: string, namespace: string) => loadNamespace(language, namespace)))
  .use(initReactI18next)
  .init({
    lng: initialLng,
    fallbackLng: DEFAULT_LOCALE,
    supportedLngs: isDev ? ['zh-CN', 'en', PSEUDO_LOCALE] : ['zh-CN', 'en'],
    ns: [...I18N_NAMESPACES],
    defaultNS: 'common',
    partialBundledLanguages: true,
    resources: {
      'zh-CN': zhCNResources,
    },
    interpolation: {
      escapeValue: false,
    },
    react: {
      useSuspense: false,
    },
  });

syncDocumentLang(initialLng);
i18n.on('languageChanged', syncDocumentLang);

let latestLocaleSeq = 0;
let latestTargetLocale: Locale = isLocale(initialLng) ? initialLng : DEFAULT_LOCALE;
let localeSyncChain: Promise<void> = Promise.resolve();

function queueLanguageChange(target: Locale): Promise<Locale> {
  latestLocaleSeq += 1;
  latestTargetLocale = target;
  const mySeq = latestLocaleSeq;

  const run = async (): Promise<Locale> => {
    if (mySeq !== latestLocaleSeq) {
      return latestTargetLocale;
    }
    if (i18n.language !== target) {
      await i18n.changeLanguage(target);
    }
    const finalTarget = latestTargetLocale;
    if (i18n.language !== finalTarget) {
      await i18n.changeLanguage(finalTarget);
    }
    syncDocumentLang(finalTarget);
    return finalTarget;
  };

  const next = localeSyncChain.then(run, run);
  localeSyncChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export async function applyLocalePreference(preference: LocalePreference): Promise<Locale> {
  setStoredLocale(preference);
  const effective = preference ?? getBrowserMatchedLocale();
  return queueLanguageChange(effective);
}

export async function syncAuthenticatedUserLocale(userLocale: Locale | null): Promise<Locale> {
  if (isLocale(userLocale)) {
    setStoredLocale(userLocale);
    return queueLanguageChange(userLocale);
  }
  const effective = resolveEffectiveLocale(null);
  return queueLanguageChange(effective);
}

export default i18n;
