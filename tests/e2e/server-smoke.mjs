const base = process.argv[2];
if (!base) {
  throw new Error("Usage: node scripts/server-smoke.mjs http://127.0.0.1:<port>");
}

const session = await fetch(`${base}/api/session`).then((response) => response.json());
const headers = {
  Authorization: `Bearer ${session.token}`,
  "Content-Type": "application/json",
};
const relative = `smoke-${crypto.randomUUID()}.txt`;
const controller = new AbortController();
const stream = await fetch(`${base}/api/events?token=${encodeURIComponent(session.token)}`, {
  signal: controller.signal,
});

const eventPromise = new Promise((resolve, reject) => {
  const reader = stream.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  const deadline = setTimeout(() => reject(new Error("Timed out waiting for the file event")), 8_000);
  const read = async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          throw new Error("SSE stream closed before a file event arrived");
        }
        buffered += decoder.decode(value, { stream: true });
        if (buffered.includes(`"path":"${relative}"`)) {
          clearTimeout(deadline);
          resolve(buffered);
          return;
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        reject(error);
      }
    }
  };
  void read();
});

try {
  const created = await fetch(`${base}/api/files`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ path: relative, content: "smoke needle\n", revision: "" }),
  });
  if (!created.ok) {
    throw new Error(`Create failed: ${created.status} ${await created.text()}`);
  }
  await eventPromise;
  const quickOpen = await fetch(`${base}/api/files/index?q=${encodeURIComponent(relative)}&limit=10`, { headers }).then(
    (response) => response.json(),
  );
  if (!quickOpen.files.some((file) => file.path === relative)) {
    throw new Error("Created file is missing from the Go file index");
  }
  const searchResponse = await fetch(`${base}/api/search`, {
    method: "POST",
    headers,
    body: JSON.stringify({ query: "needle", regex: false, caseSensitive: true }),
  });
  const searchBody = await searchResponse.text();
  if (!searchResponse.ok || !searchBody.includes(`"path":"${relative}"`)) {
    throw new Error(`Streaming search did not return the created file: ${searchResponse.status} ${searchBody}`);
  }
  console.log(`SSE_INDEX_SEARCH_OK path=${relative}`);
} finally {
  controller.abort();
  await fetch(`${base}/api/files?path=${encodeURIComponent(relative)}`, {
    method: "DELETE",
    headers,
  });
}
