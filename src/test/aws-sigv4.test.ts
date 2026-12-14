import test from "node:test";
import assert from "node:assert";
import http from "node:http";
import { signRequest } from "../utils/aws.js";
import { fetchParametersByPath, fetchSingleParameter, putParameter, deleteParameter } from "../aws/ssm.js";

test("signRequest matches the AWS SigV4 documented example", () => {
  const headers = signRequest({
    method: "GET",
    url: new URL("https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08"),
    region: "us-east-1",
    service: "iam",
    credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" },
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: "",
    now: new Date("2015-08-30T12:36:00Z"),
    includeContentSha256: false,
  });
  assert.ok(headers.authorization.includes("SignedHeaders=content-type;host;x-amz-date"), headers.authorization);
  assert.ok(
    headers.authorization.endsWith("Signature=33f5dad2191de0cb4b7ab912f876876c2c4f72e2991a458f9499233c7b992438"),
    headers.authorization
  );
});

test("SSM client speaks JSON protocol with SigV4 against a stub endpoint", async () => {
  const seen: Array<{ target: string; authorization: string; body: any }> = [];
  let listCalls = 0;
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = JSON.parse(data || "{}");
      seen.push({ target: String(req.headers["x-amz-target"] || ""), authorization: String(req.headers.authorization || ""), body });
      res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
      const target = String(req.headers["x-amz-target"] || "");
      if (target.endsWith("GetParametersByPath")) {
        listCalls++;
        if (listCalls === 1) {
          res.end(JSON.stringify({
            Parameters: [
              { Name: "/app/prod/API_KEY", Value: "k1", Type: "SecureString", Version: 3 },
              { Name: "/app/prod/DB_URL", Value: "postgres://x", Type: "String", Version: 1 },
            ],
            NextToken: "tok1",
          }));
        } else {
          assert.strictEqual(body.NextToken, "tok1");
          res.end(JSON.stringify({
            Parameters: [{ Name: "/app/prod/nested/TOKEN", Value: "t9", Type: "SecureString", Version: 7 }],
          }));
        }
      } else if (target.endsWith("GetParameter")) {
        res.end(JSON.stringify({ Parameter: { Name: "/app/prod/API_KEY", Value: "k1", Type: "SecureString", Version: 3 } }));
      } else if (target.endsWith("PutParameter")) {
        res.end(JSON.stringify({ Version: 4 }));
      } else if (target.endsWith("DeleteParameter")) {
        res.end(JSON.stringify({}));
      } else {
        res.writeHead(400); res.end("{}");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  const prev = { id: process.env.AWS_ACCESS_KEY_ID, key: process.env.AWS_SECRET_ACCESS_KEY, tok: process.env.AWS_SESSION_TOKEN };
  process.env.AWS_ACCESS_KEY_ID = "AKIDEXAMPLE";
  process.env.AWS_SECRET_ACCESS_KEY = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  delete process.env.AWS_SESSION_TOKEN;
  try {
    const endpoint = `http://127.0.0.1:${port}`;
    const items = await fetchParametersByPath("/app/prod", { endpoint, region: "us-east-1" });
    assert.strictEqual(items.length, 3);
    assert.deepStrictEqual(items.map((i) => i.key), ["API_KEY", "DB_URL", "nested/TOKEN"]);
    assert.strictEqual(items[0].version, 3);

    const single = await fetchSingleParameter("/app/prod/API_KEY", { endpoint, region: "us-east-1" });
    assert.strictEqual(single.key, "API_KEY");
    assert.strictEqual(single.value, "k1");

    const version = await putParameter("/app/prod/API_KEY", "k2", "SecureString", { endpoint, region: "us-east-1" });
    assert.strictEqual(version, 4);

    await deleteParameter("/app/prod/API_KEY", { endpoint, region: "us-east-1" });

    assert.ok(seen.every((s) => s.authorization.startsWith("AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/")), JSON.stringify(seen.map((s) => s.authorization)));
    assert.ok(seen.some((s) => s.target === "AmazonSSM.GetParametersByPath"));
  } finally {
    if (prev.id === undefined) delete process.env.AWS_ACCESS_KEY_ID; else process.env.AWS_ACCESS_KEY_ID = prev.id;
    if (prev.key === undefined) delete process.env.AWS_SECRET_ACCESS_KEY; else process.env.AWS_SECRET_ACCESS_KEY = prev.key;
    if (prev.tok === undefined) delete process.env.AWS_SESSION_TOKEN; else process.env.AWS_SESSION_TOKEN = prev.tok;
    server.close();
  }
});
