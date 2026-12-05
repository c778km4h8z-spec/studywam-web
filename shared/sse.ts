export type SseEvent = {
  event: string;
  data: string;
  id?: string;
};

function parseEventBlock(block: string): SseEvent | null {
  const dataLines: string[] = [];
  let event = "message";
  let id: string | undefined;

  for (const line of block.split(/\r\n|\n|\r/)) {
    if (!line || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    let value = separator === -1 ? "" : line.slice(separator + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") event = value || "message";
    else if (field === "data") dataLines.push(value);
    else if (field === "id") id = value;
  }

  if (!dataLines.length && event === "message" && id === undefined) return null;
  return {
    event,
    data: dataLines.join("\n"),
    ...(id === undefined ? {} : { id }),
  };
}

/**
 * SSE framing is independent from network ReadableStream chunking. Keep the
 * incomplete event in this buffer until a blank line arrives.
 */
export class SseParser {
  private buffer = "";

  push(chunk: string): SseEvent[] {
    if (chunk) this.buffer += chunk;
    return this.drain(false);
  }

  end(): SseEvent[] {
    const events = this.drain(false);
    const remainder = this.buffer;
    this.buffer = "";
    if (remainder.trim()) {
      const event = parseEventBlock(remainder);
      if (event) events.push(event);
    }
    return events;
  }

  private drain(flush: boolean): SseEvent[] {
    const events: SseEvent[] = [];
    while (this.buffer) {
      const match = this.buffer.match(/\r\n\r\n|\n\n|\r\r/);
      if (!match || match.index === undefined) {
        if (flush) {
          const event = parseEventBlock(this.buffer);
          this.buffer = "";
          if (event) events.push(event);
        }
        break;
      }
      const block = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const event = parseEventBlock(block);
      if (event) events.push(event);
    }
    return events;
  }
}

export function encodeSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
