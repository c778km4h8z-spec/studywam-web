import type { Logger } from "./types.ts";

function stringifyField(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  try {
    return JSON.stringify(value);
  } catch {
    return JSON.stringify(String(value));
  }
}

export class ConsoleLogger implements Logger {
  private readonly output: NodeJS.WritableStream;

  constructor(output: NodeJS.WritableStream = process.stderr) {
    this.output = output;
  }

  info(message: string, fields: Record<string, unknown> = {}): void {
    this.write("info", message, fields);
  }

  warn(message: string, fields: Record<string, unknown> = {}): void {
    this.write("warn", message, fields);
  }

  error(message: string, fields: Record<string, unknown> = {}): void {
    this.write("error", message, fields);
  }

  private write(level: string, message: string, fields: Record<string, unknown>): void {
    const context = Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${stringifyField(value)}`)
      .join(" ");
    const line = [`timestamp=${JSON.stringify(new Date().toISOString())}`, `level=${level}`, `message=${JSON.stringify(message)}`, context]
      .filter(Boolean)
      .join(" ");
    this.output.write(`${line}\n`);
  }
}

export class MemoryLogger implements Logger {
  readonly entries: Array<{ level: string; message: string; fields: Record<string, unknown> }> = [];

  info(message: string, fields: Record<string, unknown> = {}): void {
    this.entries.push({ level: "info", message, fields });
  }

  warn(message: string, fields: Record<string, unknown> = {}): void {
    this.entries.push({ level: "warn", message, fields });
  }

  error(message: string, fields: Record<string, unknown> = {}): void {
    this.entries.push({ level: "error", message, fields });
  }
}

export const noopLogger: Logger = new MemoryLogger();
