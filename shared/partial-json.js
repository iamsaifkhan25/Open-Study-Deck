/* ==========================================================================
   PARTIAL JSON
   Reads the JSON text a model has streamed so far and returns the best
   complete value it can, so a deck can be drawn while it is still arriving.

   It closes any open string, array or object and drops a dangling key or a
   half-written literal at the end. It is only for previews: the finished
   text is always checked with JSON.parse and the deck validators.
   ========================================================================== */

/**
 * @param {string} text JSON text, possibly cut off at any point.
 * @returns {*} The parsed value, or undefined when nothing usable has arrived.
 */
export function parsePartialJson(text) {
  if (typeof text !== 'string') return undefined;
  const source = text.trim();
  if (!source) return undefined;

  try {
    return JSON.parse(source);
  } catch {
    // Fall through to repair.
  }

  const repaired = repairJson(source);
  if (repaired === null) return undefined;
  try {
    return JSON.parse(repaired);
  } catch {
    return undefined;
  }
}

// Walks the text once, tracking open containers, whether the next string in
// an object is a key, and the last point where the text can be cut cleanly.
function repairJson(source) {
  const stack = []; // { closer: '}' | ']', expectKey: boolean }
  let inString = false;
  let stringIsKey = false;
  let stringStart = -1;
  let escaped = false;
  let unicodeStart = -1; // start of a \uXXXX escape still being read
  let unicodeLeft = 0;
  let safeEnd = 0;
  let safeClosers = [];

  const top = () => stack[stack.length - 1];
  const markSafe = (end) => {
    safeEnd = end;
    safeClosers = stack.map((entry) => entry.closer);
  };

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];

    if (inString) {
      if (unicodeLeft > 0) unicodeLeft -= 1;
      else if (escaped) {
        escaped = false;
        if (ch === 'u') { unicodeStart = i - 1; unicodeLeft = 4; }
      } else if (ch === '\\') escaped = true;
      else if (ch === '"') {
        inString = false;
        if (stringIsKey) top().expectKey = false;
        else markSafe(i + 1);
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stringStart = i;
      stringIsKey = !!top() && top().closer === '}' && top().expectKey;
    } else if (ch === '{') {
      stack.push({ closer: '}', expectKey: true });
      markSafe(i + 1);
    } else if (ch === '[') {
      stack.push({ closer: ']', expectKey: false });
      markSafe(i + 1);
    } else if (ch === '}' || ch === ']') {
      stack.pop();
      markSafe(i + 1);
    } else if (ch === ',') {
      if (top() && top().closer === '}') top().expectKey = true;
      markSafe(i);
    } else if (/[-\dtfn]/.test(ch)) {
      const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
      if (!literal || i + literal[0].length >= source.length) break; // still arriving
      i += literal[0].length - 1;
      markSafe(i + 1);
    }
  }

  let body;
  let closers;
  if (inString && !stringIsKey) {
    // Keep a partly streamed string value; drop a cut escape sequence.
    let end = source.length;
    if (unicodeLeft > 0) end = unicodeStart;
    else if (escaped) end -= 1;
    body = source.slice(0, end) + '"';
    closers = stack.map((entry) => entry.closer);
  } else {
    body = source.slice(0, safeEnd).trimEnd();
    closers = safeClosers;
  }
  if (!body) return null;
  return body + closers.reverse().join('');
}
