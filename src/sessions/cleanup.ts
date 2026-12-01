import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execute = promisify(execFile);

/** Only a single saved provider UUID can be retired. No age or global filters. */
export function cleanupArgs(id: string): string[] | undefined {
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(id))
    return undefined;
  return ["conversations", "clean", "--yes", id];
}
export async function cleanConversation(command: string, id: string) {
  const args = cleanupArgs(id);
  if (args)
    await execute(command, args, { timeout: 10_000, maxBuffer: 128_000 });
}
