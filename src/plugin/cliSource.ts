// The CLI bundle is embedded as text so the plugin can install `sublinear`
// on machines that only got main.js from the community plugin store.
import CLI from "../../dist/sublinear.cjs";

export const CLI_SOURCE: string = CLI;
