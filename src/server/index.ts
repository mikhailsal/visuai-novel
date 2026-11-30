import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";

const host = "127.0.0.1";
const port = readPort(process.env.PORT);
const pagePath = resolve(import.meta.dirname, "../../src/page/index.html");

function readPort(value: string | undefined): number {
  if (value === undefined) {
    return 3000;
  }

  const portNumber = Number(value);

  if (!Number.isInteger(portNumber) || portNumber < 0 || portNumber > 65535) {
    throw new Error("PORT must be an integer between 0 and 65535.");
  }

  return portNumber;
}

const page = await readFile(pagePath, "utf8");
const server = createServer((request, response) => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }

  if (request.url !== "/") {
    response.writeHead(404);
    response.end();
    return;
  }

  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(page),
  });

  if (request.method === "HEAD") {
    response.end();
    return;
  }

  response.end(page);
});

server.once("error", (error) => {
  console.error(error);
  process.exitCode = 1;
});

server.listen(port, host, () => {
  const address = server.address();
  const activePort =
    typeof address === "object" && address !== null ? address.port : port;

  console.log(`Server is running at http://${host}:${String(activePort)}/`);
});
