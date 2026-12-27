/**
 * HarnessKit — Zero-Dependency String-Aware JSONC Parser.
 *
 * Strips single-line (//) comments, block (/* *\/) comments, and trailing commas
 * WITHOUT mutating comment-like sequences inside quoted strings (e.g. "https://...").
 */

/**
 * Strip JSONC comments (// and /* *\/) and trailing commas while preserving
 * string literals (including escaped quotes and URLs like "https://...").
 */
export function stripJsonComments(raw) {
  const src = String(raw ?? '');
  let noComments = '';
  let i = 0;
  const len = src.length;
  let inString = false;

  while (i < len) {
    const ch = src[i];
    const next = i + 1 < len ? src[i + 1] : '';

    if (inString) {
      if (ch === '\\' && i + 1 < len) {
        noComments += ch + next;
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      noComments += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      noComments += ch;
      i += 1;
      continue;
    }

    // Line comment: // ...
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && src[i] !== '\n' && src[i] !== '\r') {
        i += 1;
      }
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      let closed = false;
      while (i < len) {
        if (src[i] === '*' && i + 1 < len && src[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        if (src[i] === '\n') {
          noComments += '\n';
        }
        i += 1;
      }
      if (!closed) {
        // Leave unterminated comment marker so JSON.parse surfaces an explicit error
        noComments += src.slice(start);
        break;
      }
      continue;
    }

    noComments += ch;
    i += 1;
  }

  // Second string-aware pass: strip trailing commas before } or ]
  let result = '';
  inString = false;
  for (let j = 0; j < noComments.length; j++) {
    const ch = noComments[j];
    if (inString) {
      if (ch === '\\' && j + 1 < noComments.length) {
        result += ch + noComments[j + 1];
        j += 1;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      result += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      result += ch;
      continue;
    }

    if (ch === ',') {
      let k = j + 1;
      while (k < noComments.length && /\s/.test(noComments[k])) {
        k += 1;
      }
      if (k < noComments.length && (noComments[k] === '}' || noComments[k] === ']')) {
        continue;
      }
    }

    result += ch;
  }

  return result;
}

/**
 * Parse JSON or JSONC text strictly. Throws SyntaxError if unparseable after
 * comment & trailing-comma stripping.
 */
export function parseJsonc(raw) {
  const cleaned = stripJsonComments(raw).replace(/^\uFEFF/, '');
  return JSON.parse(cleaned);
}
