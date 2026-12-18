/* ==========================================================================
   SERVER-SENT EVENTS
   A small incremental parser for text/event-stream bodies, plus a formatter.
   The guest function uses it to read Gemini's streamed reply and to write
   its own stream; the browser uses it to read the guest stream.
   ========================================================================== */

/**
 * Creates a parser. Feed it decoded text chunks in order; it calls
 * onEvent({ event, data }) once per complete event. `event` defaults to
 * "message". Comment lines (":") and ids/retry fields are ignored.
 */
export function createSseParser(onEvent) {
  let buffer = '';
  let eventName = '';
  let dataLines = [];

  function dispatch() {
    if (dataLines.length) {
      onEvent({ event: eventName || 'message', data: dataLines.join('\n') });
    }
    eventName = '';
    dataLines = [];
  }

  function processLine(line) {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') eventName = value;
    else if (field === 'data') dataLines.push(value);
  }

  return {
    feed(chunk) {
      buffer += chunk;
      let match;
      // Lines end in \n, \r\n or \r.
      while ((match = /\r\n|\n|\r/.exec(buffer))) {
        // A lone \r at the very end may be the first half of \r\n.
        if (match[0] === '\r' && match.index === buffer.length - 1) break;
        processLine(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
    },
    /** Flushes a final event that wasn't followed by a blank line. */
    end() {
      if (buffer) {
        processLine(buffer);
        buffer = '';
      }
      dispatch();
    }
  };
}

/** Formats one event. `data` is JSON-encoded, so it never spans lines. */
export function formatSseEvent(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Reads a fetch Response body as SSE, calling onEvent for each event.
 * Resolves when the stream ends.
 */
export async function readSseStream(body, onEvent) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onEvent);
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parser.feed(decoder.decode(value, { stream: true }));
  }
  parser.feed(decoder.decode());
  parser.end();
}
