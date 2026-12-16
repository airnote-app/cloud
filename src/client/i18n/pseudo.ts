const ACCENT_MAP: Record<string, string> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ğ',
  h: 'ĥ',
  i: 'í',
  j: 'ĵ',
  k: 'ķ',
  l: 'ĺ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ó',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ť',
  u: 'ú',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ğ',
  H: 'Ĥ',
  I: 'Í',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ĺ',
  M: 'Ɱ',
  N: 'Ñ',
  O: 'Ó',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ť',
  U: 'Ú',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẋ',
  Y: 'Ý',
  Z: 'Ž',
};

const PAD_CHARS = '·~';

/**
 * Transform an English string into pseudo-locale (en-XA):
 * - Replaces ASCII letters with accented lookalikes
 * - Preserves {{interpolations}}, HTML tags, and HTML entities
 * - Expands length by ~35% and wraps in ⟦...⟧ to spot missing translations and truncation
 */
export function pseudoLocalizeString(input: string): string {
  if (!input) return input;
  const tokens = input.split(/(\{\{[^}]+\}\}|<[^>]+>|&[a-zA-Z#0-9]+;)/g);
  let textChars = 0;

  const transformed = tokens
    .map((token) => {
      if (
        !token ||
        (token.startsWith('{{') && token.endsWith('}}')) ||
        (token.startsWith('<') && token.endsWith('>')) ||
        (token.startsWith('&') && token.endsWith(';'))
      ) {
        return token;
      }
      let out = '';
      for (const ch of token) {
        const mapped = ACCENT_MAP[ch];
        if (mapped) {
          out += mapped;
          textChars += 1;
        } else {
          out += ch;
        }
      }
      return out;
    })
    .join('');

  const padLen = Math.max(1, Math.round(textChars * 0.35));
  let pad = '';
  for (let i = 0; i < padLen; i += 1) {
    pad += PAD_CHARS[i % PAD_CHARS.length];
  }
  return `⟦${transformed} ${pad}⟧`;
}

export function pseudoLocalizeObject<T>(value: T): T {
  if (typeof value === 'string') {
    return pseudoLocalizeString(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => pseudoLocalizeObject(item)) as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = pseudoLocalizeObject(v);
    }
    return out as T;
  }
  return value;
}
