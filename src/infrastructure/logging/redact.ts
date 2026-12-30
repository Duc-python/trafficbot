const URL_PATTERN = /\b([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^\s"'<>`\\]+)/g;
const TRAILING_PUNCTUATION = /[),.;\]}]+$/;

/** Strip userinfo, query string and fragment from a single URL while keeping origin + path. */
export function redactUrl(value: string): string {
  try {
    const parsed = new URL(value);
    if (!parsed.protocol || !parsed.host) return value;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return value.replace(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^/@\s]*@)?([^?#\s]*).*$/, '$1$2');
  }
}

/**
 * Redact URLs embedded in arbitrary log text without disturbing surrounding
 * JSON quoting or other fields. Query strings, fragments and userinfo are removed.
 */
export function redactUrls(text: string): string {
  if (!text) return text;
  return text.replace(URL_PATTERN, (match, scheme: string, rest: string) => {
    let candidate = rest;
    let trailing = '';
    const trailingMatch = candidate.match(TRAILING_PUNCTUATION);
    if (trailingMatch) {
      trailing = trailingMatch[0];
      candidate = candidate.slice(0, -trailing.length);
    }
    try {
      const parsed = new URL(`${scheme}://${candidate}`);
      if (!parsed.host) return match;
      return `${parsed.protocol}//${parsed.host}${parsed.pathname}${trailing}`;
    } catch {
      const clean = candidate.replace(/^[^/@]*@/, '').replace(/[?#].*$/, '');
      return clean ? `${scheme}://${clean}${trailing}` : match;
    }
  });
}
