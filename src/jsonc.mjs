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

/**
 * Parse JSON or JSONC into a Concrete Syntax Tree (CST) with exact source
 * character spans so edits can be spliced in-place without losing comments.
 */
export function parseJsoncAst(raw) {
  const src = String(raw ?? '');
  const len = src.length;
  let pos = src.startsWith('\uFEFF') ? 1 : 0;

  function skipWsAndComments() {
    while (pos < len) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        pos += 1;
        continue;
      }
      if (ch === '/' && pos + 1 < len && src[pos + 1] === '/') {
        pos += 2;
        while (pos < len && src[pos] !== '\n' && src[pos] !== '\r') {
          pos += 1;
        }
        continue;
      }
      if (ch === '/' && pos + 1 < len && src[pos + 1] === '*') {
        pos += 2;
        let closed = false;
        while (pos < len) {
          if (src[pos] === '*' && pos + 1 < len && src[pos + 1] === '/') {
            pos += 2;
            closed = true;
            break;
          }
          pos += 1;
        }
        if (!closed) {
          throw new SyntaxError('Unterminated block comment in JSONC');
        }
        continue;
      }
      break;
    }
  }

  function parseString() {
    const start = pos;
    if (src[pos] !== '"') {
      throw new SyntaxError(`Expected '"' at offset ${pos}`);
    }
    pos += 1;
    while (pos < len) {
      const ch = src[pos];
      if (ch === '\\') {
        pos += 2;
        continue;
      }
      if (ch === '"') {
        pos += 1;
        const slice = src.slice(start, pos);
        return { type: 'string', start, end: pos, value: JSON.parse(slice) };
      }
      pos += 1;
    }
    throw new SyntaxError(`Unterminated string starting at offset ${start}`);
  }

  function parseNumber() {
    const start = pos;
    const match = src.slice(pos).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!match) {
      throw new SyntaxError(`Invalid number at offset ${pos}`);
    }
    pos += match[0].length;
    return { type: 'number', start, end: pos, value: Number(match[0]) };
  }

  function parseArray() {
    const start = pos;
    pos += 1; // consume '['
    const items = [];
    let hasTrailingComma = false;

    while (true) {
      skipWsAndComments();
      if (pos >= len) throw new SyntaxError(`Unterminated array starting at offset ${start}`);
      if (src[pos] === ']') {
        pos += 1;
        break;
      }
      const node = parseValue();
      skipWsAndComments();
      let commaPos = -1;
      if (src[pos] === ',') {
        commaPos = pos;
        pos += 1;
        hasTrailingComma = true;
      } else {
        hasTrailingComma = false;
      }
      items.push({ node, start: node.start, end: node.end, commaPos });
      skipWsAndComments();
      if (src[pos] === ']') {
        pos += 1;
        break;
      }
      if (commaPos === -1) {
        throw new SyntaxError(`Expected ',' or ']' at offset ${pos}`);
      }
    }

    return { type: 'array', start, end: pos, items, hasTrailingComma };
  }

  function parseObject() {
    const start = pos;
    pos += 1; // consume '{'
    const properties = [];
    let hasTrailingComma = false;

    while (true) {
      skipWsAndComments();
      if (pos >= len) throw new SyntaxError(`Unterminated object starting at offset ${start}`);
      if (src[pos] === '}') {
        pos += 1;
        break;
      }
      const keyNode = parseString();
      skipWsAndComments();
      if (src[pos] !== ':') {
        throw new SyntaxError(`Expected ':' after key "${keyNode.value}" at offset ${pos}`);
      }
      pos += 1;
      skipWsAndComments();
      const valueNode = parseValue();
      skipWsAndComments();
      let commaPos = -1;
      if (src[pos] === ',') {
        commaPos = pos;
        pos += 1;
        hasTrailingComma = true;
      } else {
        hasTrailingComma = false;
      }
      properties.push({
        key: keyNode.value,
        keyNode,
        valueNode,
        start: keyNode.start,
        end: valueNode.end,
        commaPos,
      });
      skipWsAndComments();
      if (src[pos] === '}') {
        pos += 1;
        break;
      }
      if (commaPos === -1) {
        throw new SyntaxError(`Expected ',' or '}' at offset ${pos}`);
      }
    }

    return { type: 'object', start, end: pos, properties, hasTrailingComma };
  }

  function parseValue() {
    skipWsAndComments();
    if (pos >= len) throw new SyntaxError('Unexpected end of JSONC input');
    const ch = src[pos];
    if (ch === '{') return parseObject();
    if (ch === '[') return parseArray();
    if (ch === '"') return parseString();
    if (ch === '-' || (ch >= '0' && ch <= '9')) return parseNumber();
    if (src.startsWith('true', pos)) {
      const start = pos;
      pos += 4;
      return { type: 'literal', start, end: pos, value: true };
    }
    if (src.startsWith('false', pos)) {
      const start = pos;
      pos += 5;
      return { type: 'literal', start, end: pos, value: false };
    }
    if (src.startsWith('null', pos)) {
      const start = pos;
      pos += 4;
      return { type: 'literal', start, end: pos, value: null };
    }
    throw new SyntaxError(`Unexpected token '${ch}' at offset ${pos}`);
  }

  const root = parseValue();
  skipWsAndComments();
  if (pos < len) {
    throw new SyntaxError(`Unexpected trailing token '${src[pos]}' at offset ${pos}`);
  }
  return root;
}

function detectIndentUnit(text) {
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^(\t+| {2,8})\S/);
    if (m) return m[1];
  }
  return '  ';
}

function getLineIndentAt(text, offset) {
  let lineStart = offset;
  while (lineStart > 0 && text[lineStart - 1] !== '\n' && text[lineStart - 1] !== '\r') {
    lineStart -= 1;
  }
  const prefix = text.slice(lineStart, offset);
  const m = prefix.match(/^[ \t]*/);
  return m ? m[0] : '';
}

function isOnOwnLine(text, offset) {
  let i = offset - 1;
  while (i >= 0 && (text[i] === ' ' || text[i] === '\t')) i -= 1;
  return i < 0 || text[i] === '\n' || text[i] === '\r';
}

function formatJsonValue(value, baseIndent, indentUnit, eol) {
  const raw = JSON.stringify(value, null, indentUnit);
  const lines = raw.split('\n');
  if (lines.length === 1) return lines[0];
  return lines.map((line, idx) => (idx === 0 ? line : baseIndent + line)).join(eol);
}

function findAstNode(root, pathKeys) {
  let node = root;
  for (const key of pathKeys) {
    if (!node || node.type !== 'object') return null;
    const prop = node.properties.find((p) => p.key === key);
    if (!prop) return null;
    node = prop.valueNode;
  }
  return node;
}

function findClosingInsertionPoint(text, closeBracketIdx) {
  let idx = closeBracketIdx;
  while (idx > 0 && (text[idx - 1] === ' ' || text[idx - 1] === '\t')) {
    idx -= 1;
  }
  return idx;
}

/**
 * Append missing items to an existing JSONC array at `pathKeys` while preserving
 * all surrounding and inline comments verbatim.
 */
export function appendJsoncArrayItems(raw, pathKeys, newItems) {
  if (!Array.isArray(newItems) || newItems.length === 0) return raw;
  const ast = parseJsoncAst(raw);
  const arr = findAstNode(ast, pathKeys);
  if (!arr || arr.type !== 'array') {
    throw new Error(`JSONC array not found at path: ${pathKeys.join('.')}`);
  }

  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const indentUnit = detectIndentUnit(raw);
  const containerIndent = getLineIndentAt(raw, arr.start);
  const closeIdx = arr.end - 1;
  const isMultiline = raw.slice(arr.start, arr.end).includes('\n');

  if (arr.items.length === 0) {
    const inner = raw.slice(arr.start + 1, closeIdx);
    const hasInnerContent = inner.trim().length > 0;
    const itemIndent = containerIndent + indentUnit;
    const formatted = newItems
      .map((item) => itemIndent + formatJsonValue(item, itemIndent, indentUnit, eol))
      .join(',' + eol);
    if (hasInnerContent) {
      const insertAt = findClosingInsertionPoint(raw, closeIdx);
      const needsLeadingEol = insertAt > 0 && raw[insertAt - 1] !== '\n' && raw[insertAt - 1] !== '\r';
      const prefix = needsLeadingEol ? eol : '';
      const closeIndent = isOnOwnLine(raw, closeIdx) ? '' : containerIndent;
      return raw.slice(0, insertAt) + prefix + formatted + eol + closeIndent + raw.slice(insertAt);
    }
    return raw.slice(0, arr.start + 1) + eol + formatted + eol + containerIndent + raw.slice(closeIdx);
  }

  const last = arr.items[arr.items.length - 1];
  const itemIndent = isOnOwnLine(raw, last.start)
    ? getLineIndentAt(raw, last.start)
    : containerIndent + indentUnit;

  let text = raw;
  let adjustedCloseIdx = closeIdx;
  if (last.commaPos === -1) {
    text = text.slice(0, last.end) + ',' + text.slice(last.end);
    adjustedCloseIdx += 1;
  }

  if (isMultiline) {
    const insertAt = findClosingInsertionPoint(text, adjustedCloseIdx);
    const needsLeadingEol = insertAt > 0 && text[insertAt - 1] !== '\n' && text[insertAt - 1] !== '\r';
    const suffixComma = arr.hasTrailingComma ? ',' : '';
    const formatted = newItems
      .map((item) => itemIndent + formatJsonValue(item, itemIndent, indentUnit, eol))
      .join(',' + eol);
    const prefix = needsLeadingEol ? eol : '';
    const closeIndent = isOnOwnLine(text, adjustedCloseIdx) ? '' : containerIndent;
    return text.slice(0, insertAt) + prefix + formatted + suffixComma + eol + closeIndent + text.slice(insertAt);
  }

  // Single-line array
  const formattedInline = newItems.map((item) => JSON.stringify(item)).join(', ');
  const sep = text.slice(last.end + 1, adjustedCloseIdx).trim().length > 0 ? ' ' : ' ';
  return text.slice(0, adjustedCloseIdx) + sep + formattedInline + text.slice(adjustedCloseIdx);
}

/**
 * Insert a new property into an existing JSONC object at `pathKeys` if missing,
 * preserving all comments and formatting verbatim.
 */
export function setJsoncObjectProperty(raw, pathKeys, key, value) {
  const ast = parseJsoncAst(raw);
  const obj = findAstNode(ast, pathKeys);
  if (!obj || obj.type !== 'object') {
    throw new Error(`JSONC object not found at path: ${pathKeys.join('.') || '<root>'}`);
  }
  if (obj.properties.some((p) => p.key === key)) {
    return raw;
  }

  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const indentUnit = detectIndentUnit(raw);
  const containerIndent = pathKeys.length === 0 ? '' : getLineIndentAt(raw, obj.start);
  const closeIdx = obj.end - 1;
  const isMultiline = raw.slice(obj.start, obj.end).includes('\n');

  if (obj.properties.length === 0) {
    const inner = raw.slice(obj.start + 1, closeIdx);
    const hasInnerContent = inner.trim().length > 0;
    const propIndent = containerIndent + indentUnit;
    const formatted = `${propIndent}${JSON.stringify(key)}: ${formatJsonValue(value, propIndent, indentUnit, eol)}`;
    if (hasInnerContent) {
      const insertAt = findClosingInsertionPoint(raw, closeIdx);
      const needsLeadingEol = insertAt > 0 && raw[insertAt - 1] !== '\n' && raw[insertAt - 1] !== '\r';
      const prefix = needsLeadingEol ? eol : '';
      const closeIndent = isOnOwnLine(raw, closeIdx) ? '' : containerIndent;
      return raw.slice(0, insertAt) + prefix + formatted + eol + closeIndent + raw.slice(insertAt);
    }
    return raw.slice(0, obj.start + 1) + eol + formatted + eol + containerIndent + raw.slice(closeIdx);
  }

  const last = obj.properties[obj.properties.length - 1];
  const propIndent = isOnOwnLine(raw, last.start)
    ? getLineIndentAt(raw, last.start)
    : containerIndent + indentUnit;

  let text = raw;
  let adjustedCloseIdx = closeIdx;
  if (last.commaPos === -1) {
    text = text.slice(0, last.end) + ',' + text.slice(last.end);
    adjustedCloseIdx += 1;
  }

  if (isMultiline) {
    const insertAt = findClosingInsertionPoint(text, adjustedCloseIdx);
    const needsLeadingEol = insertAt > 0 && text[insertAt - 1] !== '\n' && text[insertAt - 1] !== '\r';
    const suffixComma = obj.hasTrailingComma ? ',' : '';
    const formatted = `${propIndent}${JSON.stringify(key)}: ${formatJsonValue(value, propIndent, indentUnit, eol)}`;
    const prefix = needsLeadingEol ? eol : '';
    const closeIndent = isOnOwnLine(text, adjustedCloseIdx) ? '' : containerIndent;
    return text.slice(0, insertAt) + prefix + formatted + suffixComma + eol + closeIndent + text.slice(insertAt);
  }

  // Single-line object
  const formattedInline = `${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  return text.slice(0, adjustedCloseIdx) + ' ' + formattedInline + text.slice(adjustedCloseIdx);
}

