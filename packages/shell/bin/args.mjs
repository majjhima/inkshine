export const USAGE = `Usage: inkshine [options] [--] [file|dir ...]
       is [options] [--] [file|dir ...]

Open files or folders in Inkshine (reuses a running instance if any).

Options:
  -h, --help     Show this help and exit
  -v, --version  Print version and exit
  --             Treat all following arguments as paths`;

/** Pure CLI arg parser: returns {help} | {version} | {error} | {targets}. */
export function parseArgs(argv) {
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      targets.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h" || arg === "--help") return { help: true };
    if (arg === "-v" || arg === "--version") return { version: true };
    // A lone "-" is not an option; let it through as a target like most CLIs.
    if (arg.startsWith("-") && arg !== "-") return { error: `unknown option '${arg}'` };
    targets.push(arg);
  }
  return { targets };
}
