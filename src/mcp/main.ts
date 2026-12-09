import { serveMcp } from "./server";

const args = process.argv.slice(2);
const get = (f: string) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
serveMcp({ dir: get("--dir"), actor: get("--as"), project: get("--project") });
