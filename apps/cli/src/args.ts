import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { isIP } from "node:net";
import { join, resolve } from "node:path";

export const commands = ["login", "logout", "run", "ui", "status", "project", "service", "update"] as const;
const actions = ["install", "uninstall", "start", "stop", "restart", "logs"] as const;
type Command = (typeof commands)[number];
export type ServiceAction = (typeof actions)[number];
type Channel = "stable" | "nightly" | "dev";

const definitions = {
  "data-dir": { type: "string" },
  "relay-url": { type: "string" },
  name: { type: "string" },
  "no-browser": { type: "boolean" },
  ui: { type: "boolean" },
  port: { type: "string" },
  host: { type: "string" },
  "allow-host": { type: "string", multiple: true },
  channel: { type: "string" },
  version: { type: "string" },
  json: { type: "boolean" },
  check: { type: "boolean" },
  follow: { type: "boolean", short: "f" },
} as const;

const hostOptions = [
  "data-dir",
  "relay-url",
  "name",
  "channel",
  "port",
  "host",
  "allow-host",
  "no-browser",
] as const;
const options: Record<Command, readonly (keyof typeof definitions)[]> = {
  login: ["name", "no-browser", "data-dir", "relay-url"],
  logout: ["data-dir", "relay-url"],
  run: [...hostOptions, "ui"],
  ui: hostOptions,
  status: ["data-dir", "relay-url", "json"],
  project: ["data-dir"],
  service: ["data-dir", "relay-url", "name", "channel", "follow"],
  update: ["channel", "version", "check"],
};

export const help = `Usage: cerium-host <command> [options]

  login    [--name <label>] [--no-browser] [--data-dir <dir>] [--relay-url <url>]
  logout   [--data-dir <dir>] [--relay-url <url>]
  run      [--ui [--port <n>] [--host <addr>] [--allow-host <name|origin>]... [--no-browser]] [--name <label>] [--channel stable|nightly|dev] [--data-dir <dir>] [--relay-url <url>]
  ui       [--port <n>] [--host <addr>] [--allow-host <name|origin>]... [--no-browser] [--data-dir <dir>] [--relay-url <url>] [--name <label>] [--channel stable|nightly|dev]
  status   [--json] [--data-dir <dir>] [--relay-url <url>]
  project  add <folder> [--data-dir <dir>]
  project  clone <repository-url> <parent-folder> [--data-dir <dir>]
  service  install|uninstall|start|stop|restart|logs [-f|--follow] [--data-dir <dir>] [--relay-url <url>] [--name <label>]
  update   [--channel stable|nightly] [--version <v>] [--check]

  -h, --help      Show this help
  -v, --version   Print the installed version`;

const oneOf = <T extends string>(list: readonly T[], text: string | undefined): text is T =>
  list.some((item) => item === text);

export function parse(argv: string[]) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h") || argv[0] === "help")
    return { command: "help" } as const;
  if (argv.length === 1 && (argv[0] === "--version" || argv[0] === "-v" || argv[0] === "version"))
    return { command: "version" } as const;
  const [command, ...rest] = argv;
  if (!oneOf(commands, command)) throw new Error(`Unknown command "${command}". See cerium-host --help.`);
  const action = command === "service" || command === "project" ? rest.shift() : undefined;
  if (command === "project" && action !== "add" && action !== "clone")
    throw new Error("Choose a project action: add or clone.");
  if (command === "service" && !oneOf(actions, action))
    throw new Error(`Choose a service action: ${actions.join(", ")}.`);
  const allowed = Object.fromEntries(options[command].map((key) => [key, definitions[key]]));
  const { values, positionals } = parseArgs({
    args: rest,
    options: allowed,
    allowPositionals: command === "project",
    strict: true,
  });
  const ui = command === "ui" || values["ui"] === true;
  if (command === "run" && !ui && ["port", "host", "allow-host", "no-browser"].some((key) => key in values))
    throw new Error("--port, --host, --allow-host and --no-browser require cerium-host run --ui.");
  if (values["follow"] === true && action !== "logs")
    throw new Error("--follow is only supported with cerium-host service logs.");
  const string = (key: keyof typeof definitions) => {
    const value = values[key];
    if (typeof value !== "string") return undefined;
    if (!value.trim() || /\p{Cc}/u.test(value)) throw new Error(`Invalid value for --${key}.`);
    return value;
  };
  const dataDirectory = resolve(string("data-dir") ?? join(homedir(), ".cerium"));
  if (command === "project") {
    if (positionals.length !== (action === "add" ? 1 : 2) || positionals.some((arg) => !arg.trim()))
      throw new Error(
        action === "add"
          ? "Usage: cerium-host project add <folder>"
          : "Usage: cerium-host project clone <repository-url> <parent-folder>",
      );
    return {
      command,
      dataDirectory,
      folder: resolve(positionals.at(-1)!),
      url: action === "clone" ? positionals[0] : undefined,
    } as const;
  }
  const channel = string("channel");
  const port = string("port");
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) > 65535))
    throw new Error("--port must be an integer between 0 and 65535.");
  const address = (value: string, flag: string) => {
    let host = value;
    if (host.startsWith("[") && host.endsWith("]") && isIP(host.slice(1, -1)) === 6) host = host.slice(1, -1);
    if (
      host.includes("%") ||
      (!isIP(host) &&
        (host.length > 253 ||
          !host.split(".").every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label))))
    )
      throw new Error(`${flag} must be an IP address or hostname.`);
    return host;
  };
  const host = address(string("host") ?? "127.0.0.1", "--host");
  const allowHosts = ((values["allow-host"] as string[] | undefined) ?? [])
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .map((value) => {
      // A reverse proxy's own origin, which the browser sees, as `https://box.example`.
      if (!/^https?:\/\//i.test(value)) return address(value, "--allow-host");
      const url = URL.parse(value);
      if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
        throw new Error("--allow-host takes a name or an origin such as https://box.example.");
      address(url.hostname, "--allow-host");
      return url.origin;
    })
    .map((value) => (isIP(value) === 6 ? `[${value}]` : value));
  if (
    channel &&
    !oneOf<Channel>(command === "update" ? ["stable", "nightly"] : ["stable", "nightly", "dev"], channel)
  )
    throw new Error(`Unsupported channel "${channel}".`);
  const name = string("name")?.trim();
  if (name && name.length > 64) throw new Error("Device names can contain up to 64 characters.");
  const relay = string("relay-url");
  let relayUrl: string | undefined;
  if (relay !== undefined) {
    const url = new URL(relay);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new Error("--relay-url must be an HTTP or HTTPS URL without credentials, a query or a fragment.");
    relayUrl = url.href.replace(/\/+$/, "");
  }
  return {
    command,
    ui,
    host,
    allowHosts,
    port: port === undefined ? undefined : Number(port),
    action: oneOf(actions, action) ? action : undefined,
    dataDirectory,
    relayUrl,
    name,
    channel: channel as Channel | undefined,
    version: string("version"),
    json: values["json"] === true,
    check: values["check"] === true,
    noBrowser: values["no-browser"] === true,
    follow: values["follow"] === true,
  } as const;
}
