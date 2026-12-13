import { runHostServerCli } from "./cli-runner.ts";

async function main(): Promise<void> {
  const result = await runHostServerCli(process.argv.slice(2), {
    exit: (code) => process.exit(code),
  });
  if (!result.finished && result.exitCode !== 0) {
    process.exit(result.exitCode);
  }
  if (!result.finished) {
    process.exit(0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
