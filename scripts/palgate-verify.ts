import { checkLiveMappings } from "./lib/live-check.ts";
import { run } from "./lib/private-files.ts";

run(async () => {
  await checkLiveMappings();
  console.log("Both mappings are correct. No gate received a command.");
});
