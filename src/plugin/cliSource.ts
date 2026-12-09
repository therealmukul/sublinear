// The CLI bundle is embedded as text so the plugin can install `taskline`
// on machines that only got main.js from the community plugin store.
import CLI from "../../dist/taskline.cjs";

export const CLI_SOURCE: string = CLI;
