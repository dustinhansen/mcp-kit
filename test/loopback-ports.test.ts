import { test } from "node:test";
import assert from "node:assert/strict";
import { loopbackPortHits, publishedPorts, sweepLoopbackPorts } from "#dist/loopback-ports.js";
import { tree } from "./tree.ts";

test("the check returns a port published beyond loopback from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "docs/docker.md": "```sh\ndocker run --rm -p 8628:8628 server:dev\n```\n",
    "compose.yaml": 'services:\n  server:\n    ports:\n      - "8628:8628"\n',
  });
  assert.deepEqual(sweepLoopbackPorts({ root: broken }), [
    'compose.yaml:4 publishes "8628:8628", not 127.0.0.1:<port>',
    "docs/docker.md:2 publishes 8628:8628, not 127.0.0.1:<port>",
  ]);

  const clean = tree(t, {
    "docs/docker.md": "```sh\ndocker run --rm -p 127.0.0.1:8628:8628 server:dev\n```\n",
    "compose.yaml": 'services:\n  server:\n    ports:\n      - "127.0.0.1:8628:8628"\n',
  });
  assert.deepEqual(sweepLoopbackPorts({ root: clean, mustRead: ["docs/docker.md", "compose.yaml"] }), []);
  // The examples are found, so a parser that stopped matching would not pass.
  assert.equal(publishedPorts('ports: ["127.0.0.1:8628:8628"]\n').length, 1);
});

test("a port published beyond loopback is caught in each form", () => {
  for (const [source, line, value] of [
    ["docker run --rm -p 8628:8628 server:dev", 1, "8628:8628"],
    ["docker run --rm --publish 0.0.0.0:8628:8628 server:dev", 1, "0.0.0.0:8628:8628"],
    ["docker run --rm --publish=8628:8628 server:dev", 1, "8628:8628"],
    // A continued command is reported at the line the command starts on.
    ["docker run --rm \\\n  -p 8628:8628 \\\n  server:dev", 1, "8628:8628"],
    ["docker container run -p 8628 server:dev", 1, "8628"],
    ["docker run -dp 8628:8628 server:dev", 1, "8628:8628"],
    ["docker run -p8628:8628 server:dev", 1, "8628:8628"],
    ["docker run -dp0.0.0.0:8628:8628 server:dev", 1, "0.0.0.0:8628:8628"],
    ["docker run -P server:dev", 1, "-P"],
    ["docker run -dP server:dev", 1, "-dP"],
    ["docker run --publish-all server:dev", 1, "--publish-all"],
    ["docker run --publish-all=true server:dev", 1, "--publish-all=true"],
    ["docker run -p=8628:8628 server:dev", 1, "8628:8628"],
    ["docker compose run -p 8628:8628 server", 1, "8628:8628"],
    ['    ports: [\n      "8628:8628",\n    ]\n', 1, '"8628:8628"'],
    ['services:\n  server:\n    ports:\n      - "8628:8628"\n', 4, '"8628:8628"'],
    ["services:\n  server:\n    ports:\n      # the MCP port\n      - 8628:8628 # open\n", 5, "8628:8628"],
    ['    ports: ["8628:8628"]\n', 1, '"8628:8628"'],
    ["    ports:\n      - target: 8628\n        published: 8628\n", 2, "target: 8628"],
  ] satisfies Array<[string, number, string]>) {
    assert.deepEqual(loopbackPortHits("x.md", source), [`x.md:${line} publishes ${value}, not 127.0.0.1:<port>`], source);
  }
});

test("loopback ports, and lines that only look like ports, pass", () => {
  for (const source of [
    "docker run --rm -p 127.0.0.1:8628:8628 server:dev",
    "docker run --rm --publish=127.0.0.1::8628 server:dev",
    'services:\n  server:\n    ports:\n      - "127.0.0.1:8628:8628"\n    environment:\n      PORT: 8628\n',
    "    ports: ['127.0.0.1:8628:8628']\n",
    "docker run -dp 127.0.0.1:8628:8628 server:dev",
    "docker run -p=127.0.0.1:8628:8628 server:dev",
    "docker run -p 127.0.0.1:8628:8628 server:dev # not -p 8628:8628",
    "docker run -p127.0.0.1:8628:8628 --platform linux/arm64 --env-file .env server:dev",
    '    ports: [\n      "127.0.0.1:8628:8628",\n    ]\n',
    "docker run -p [::1]:8628:8628 server:dev",
    "docker build -t server:dev .",
    "Set -p in the run command.",
  ]) {
    assert.deepEqual(loopbackPortHits("x.md", source), [], source);
  }
});
