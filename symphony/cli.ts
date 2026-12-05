import { resolve } from "node:path";
import { ConfigManager } from "./config.ts";
import { CodexAppServerRunner } from "./codex-runner.ts";
import { errorMessage } from "./errors.ts";
import { LinearTrackerClient } from "./linear.ts";
import { ConsoleLogger } from "./logger.ts";
import { Orchestrator } from "./orchestrator.ts";
import { StatusServer } from "./status-server.ts";
import { WorkspaceManager } from "./workspace.ts";

interface CliOptions {
  workflowPath: string;
  port: number | null;
}

function parseArgs(argv: string[]): CliOptions {
  let workflowPath = resolve(process.cwd(), "WORKFLOW.md");
  let port: number | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--workflow" && argv[index + 1]) {
      workflowPath = resolve(argv[index + 1]);
      index += 1;
      continue;
    }
    if (argument === "--port" && argv[index + 1]) {
      const parsed = Number.parseInt(argv[index + 1], 10);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) throw new Error(`Invalid --port value: ${argv[index + 1]}`);
      port = parsed;
      index += 1;
      continue;
    }
    if (argument === "--help" || argument === "-h") {
      process.stdout.write("Usage: npm run symphony -- [--workflow PATH] [--port PORT]\n");
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  return { workflowPath, port };
}

async function main(): Promise<void> {
  const logger = new ConsoleLogger();
  const options = parseArgs(process.argv.slice(2));
  const config = new ConfigManager(options.workflowPath, process.env, logger);
  const tracker = new LinearTrackerClient(() => config.get());
  const orchestrator = new Orchestrator({
    config,
    tracker,
    workspace: new WorkspaceManager(logger),
    agentRunner: new CodexAppServerRunner(logger),
    logger,
  });
  let statusServer: StatusServer | null = null;

  const shutdown = async (signal: string) => {
    logger.info("shutdown_requested", { signal });
    await statusServer?.close();
    await orchestrator.stop();
  };
  process.once("SIGINT", () => void shutdown("SIGINT").finally(() => process.exit(0)));
  process.once("SIGTERM", () => void shutdown("SIGTERM").finally(() => process.exit(0)));

  await orchestrator.start();
  const configuredPort = options.port ?? config.get().server.port;
  if (configuredPort !== null) {
    statusServer = new StatusServer(orchestrator, logger);
    await statusServer.listen(configuredPort);
  }
}

main().catch((error) => {
  process.stderr.write(`Symphony failed to start: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
